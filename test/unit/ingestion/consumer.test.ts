import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ConsumerObserver,
  type EventSource,
  type InboundMessage,
  identityMapper,
  releaseDelaySeconds,
  runConsumer,
} from '../../../src/ingestion/index.ts';
import type { EventProcessor, ProcessOutcome } from '../../../src/ledger/processor-types.ts';
import { createTestClock } from '../../../src/shared/clock.ts';
import { createLogger } from '../../../src/shared/logger.ts';
import { OCCURRED_AT, paymentCandidate } from '../../support/events.ts';

const PUBLISHED_AT = new Date('2026-11-25T10:00:00Z');
const silentLogger = createLogger({ level: 'silent', name: 'test' });

afterEach(() => {
  vi.useRealTimers();
});

function message(body: string, receiveCount = 1): InboundMessage {
  return { body, sourceMessageId: `m-${body.length}`, receiveCount, publishedAt: PUBLISHED_AT };
}

const validBody = JSON.stringify(paymentCandidate());

/**
 * A source that hands out the queued batches once each, then aborts the consumer, so every test
 * run ends on its own.
 */
function scriptedSource(batches: (InboundMessage[] | Error)[], controller: AbortController) {
  const acked: InboundMessage[] = [];
  const released: { message: InboundMessage; delaySeconds: number }[] = [];
  let receiveCalls = 0;
  const source: EventSource = {
    receive: async () => {
      receiveCalls += 1;
      const next = batches.shift();
      if (next === undefined) {
        controller.abort();
        return [];
      }
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },
    ack: async (acknowledged) => {
      acked.push(acknowledged);
    },
    release: async (releasedMessage, delaySeconds) => {
      released.push({ message: releasedMessage, delaySeconds });
    },
  };
  return { source, acked, released, receiveCalls: () => receiveCalls };
}

function fakeProcessor(outcome: () => Promise<ProcessOutcome>) {
  const processor = {
    process: vi.fn(outcome),
    recordInvalid: vi.fn(
      async (): Promise<ProcessOutcome> => ({
        status: 'failed',
        reason: 'invalid_data',
        detail: 'x',
      }),
    ),
    reprocess: vi.fn(async () => ({ status: 'not_found' as const })),
  } satisfies EventProcessor;
  return processor;
}

function consume(options: {
  source: EventSource;
  processor: EventProcessor;
  controller: AbortController;
  concurrency?: number;
  observer?: ConsumerObserver;
}) {
  return runConsumer({
    source: options.source,
    mapper: identityMapper,
    processor: options.processor,
    concurrency: options.concurrency ?? 1,
    signal: options.controller.signal,
    clock: createTestClock(new Date(OCCURRED_AT)),
    logger: silentLogger,
    observer: options.observer,
  });
}

describe('releaseDelaySeconds', () => {
  it.each([
    [1, 2],
    [3, 8],
    [8, 256],
    [9, 300],
    [20, 300],
  ])('waits_%i_deliveries_out_for_%i_seconds', (receiveCount, delaySeconds) => {
    expect(releaseDelaySeconds(receiveCount)).toBe(delaySeconds);
  });
});

describe('runConsumer', () => {
  it.each<ProcessOutcome>([
    { status: 'applied' },
    { status: 'duplicate' },
    { status: 'pending', reason: 'unknown_payment', retryUntil: new Date() },
    { status: 'failed', reason: 'no_fee_rule', detail: 'x' },
  ])('acks_once_on_a_$status_outcome', async (outcome) => {
    const controller = new AbortController();
    const inbound = message(validBody);
    const scripted = scriptedSource([[inbound]], controller);

    await consume({ ...scripted, processor: fakeProcessor(async () => outcome), controller });

    expect(scripted.acked).toEqual([inbound]);
    expect(scripted.released).toEqual([]);
  });

  it('releases_with_backoff_and_does_not_ack_when_processing_throws', async () => {
    const controller = new AbortController();
    const inbound = message(validBody, 3);
    const scripted = scriptedSource([[inbound]], controller);
    const processor = fakeProcessor(() => Promise.reject(new Error('database down')));

    await consume({ ...scripted, processor, controller });

    expect(scripted.released).toEqual([{ message: inbound, delaySeconds: 8 }]);
    expect(scripted.acked).toEqual([]);
  });

  it('records_a_body_that_is_not_json_as_invalid_and_acks_it', async () => {
    const controller = new AbortController();
    const scripted = scriptedSource([[message('{oops')]], controller);
    const processor = fakeProcessor(async () => ({ status: 'applied' }));

    await consume({ ...scripted, processor, controller });

    expect(processor.process).not.toHaveBeenCalled();
    expect(processor.recordInvalid).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: `invalid:${createHash('sha256').update('{oops').digest('hex')}`,
      }),
    );
    expect(scripted.acked).toHaveLength(1);
  });

  it('runs_one_receive_loop_per_unit_of_concurrency', async () => {
    const controller = new AbortController();
    let concurrentReceives = 0;
    let peakConcurrentReceives = 0;
    const source: EventSource = {
      receive: async () => {
        concurrentReceives += 1;
        peakConcurrentReceives = Math.max(peakConcurrentReceives, concurrentReceives);
        await new Promise<void>((resolve) => setImmediate(resolve));
        concurrentReceives -= 1;
        controller.abort();
        return [];
      },
      ack: async () => undefined,
      release: async () => undefined,
    };

    await consume({
      source,
      processor: fakeProcessor(async () => ({ status: 'applied' })),
      controller,
      concurrency: 3,
    });

    expect(peakConcurrentReceives).toBe(3);
  });

  it('backs_off_after_receive_errors_and_then_processes_messages', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const inbound = message(validBody);
    const scripted = scriptedSource(
      [new Error('throttled'), new Error('throttled'), [inbound]],
      controller,
    );

    const running = consume({
      ...scripted,
      processor: fakeProcessor(async () => ({ status: 'applied' })),
      controller,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(scripted.receiveCalls()).toBe(2);
    await vi.advanceTimersByTimeAsync(2000);
    await running;

    expect(scripted.acked).toEqual([inbound]);
  });

  it('finishes_the_message_in_hand_on_abort_and_stops_receiving', async () => {
    const controller = new AbortController();
    const first = message(validBody);
    const second = message(`${validBody} `);
    const scripted = scriptedSource([[first, second], [message(validBody)]], controller);
    const processor = fakeProcessor(async () => {
      controller.abort();
      return { status: 'applied' };
    });

    await consume({ ...scripted, processor, controller });

    expect(scripted.acked).toEqual([first]);
    expect(scripted.receiveCalls()).toBe(1);
  });

  it('reports_each_outcome_to_the_observer', async () => {
    const controller = new AbortController();
    const scripted = scriptedSource([[message(validBody)]], controller);
    const observer = { onProcessed: vi.fn() };

    await consume({
      ...scripted,
      processor: fakeProcessor(async () => ({ status: 'applied' })),
      controller,
      observer,
    });

    expect(observer.onProcessed).toHaveBeenCalledWith({
      eventType: 'payment',
      outcome: 'applied',
      reason: null,
      publishedAt: PUBLISHED_AT,
      committedAt: new Date(OCCURRED_AT),
      durationMs: 0,
    });
  });

  it('reports_a_thrown_error_to_the_observer', async () => {
    const controller = new AbortController();
    const scripted = scriptedSource([[message(validBody)]], controller);
    const observer = { onProcessed: vi.fn() };

    await consume({
      ...scripted,
      processor: fakeProcessor(() => Promise.reject(new Error('boom'))),
      controller,
      observer,
    });

    expect(observer.onProcessed).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'payment', outcome: 'error', reason: null }),
    );
  });
});
