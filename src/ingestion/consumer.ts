import type { EventProcessor, ProcessOutcome } from '../ledger/processor-types.ts';
import type { Clock } from '../shared/clock.ts';
import type { Logger } from '../shared/logger.ts';
import { type ParseResult, parseCanonicalEvent } from './canonical-event.ts';
import type { EventSource, InboundMessage } from './event-source.ts';
import type { EventMapper } from './mapper.ts';

/** Receives the result of every message, for metrics. */
export interface ConsumerObserver {
  onProcessed(info: {
    eventType: string;
    outcome: ProcessOutcome['status'] | 'error';
    reason: string | null;
    publishedAt: Date;
    committedAt: Date;
    durationMs: number;
  }): void;
}

export interface ConsumerDeps {
  source: EventSource;
  mapper: EventMapper;
  processor: EventProcessor;
  concurrency: number;
  signal: AbortSignal;
  clock: Clock;
  logger: Logger;
  observer?: ConsumerObserver;
}

const MESSAGES_PER_RECEIVE = 10;
const MAX_RELEASE_DELAY_SECONDS = 300;
const FIRST_RECEIVE_BACKOFF_MS = 1000;
const MAX_RECEIVE_BACKOFF_MS = 30_000;

/** The redelivery delay after a failed attempt: doubles per delivery, capped at 5 minutes. */
export function releaseDelaySeconds(receiveCount: number): number {
  return Math.min(2 ** receiveCount, MAX_RELEASE_DELAY_SECONDS);
}

/**
 * Runs `concurrency` independent receive loops until the signal aborts. A message is acked only
 * once its outcome is committed; a processing error releases it for a later redelivery. Resolves
 * when every loop has finished its message in hand.
 */
export async function runConsumer(deps: ConsumerDeps): Promise<void> {
  await Promise.all(Array.from({ length: deps.concurrency }, () => runReceiveLoop(deps)));
}

async function runReceiveLoop(deps: ConsumerDeps): Promise<void> {
  let failedReceives = 0;
  while (!deps.signal.aborted) {
    const messages = await receiveOrBackOff(deps, failedReceives);
    failedReceives = messages === null ? failedReceives + 1 : 0;
    for (const message of messages ?? []) {
      if (deps.signal.aborted) {
        // Unhandled messages become visible again after the queue's visibility timeout.
        return;
      }
      await handleMessage(deps, message);
    }
  }
}

/** Receives a batch, or returns null after logging the error and waiting out the backoff. */
async function receiveOrBackOff(
  deps: ConsumerDeps,
  failedReceives: number,
): Promise<InboundMessage[] | null> {
  try {
    return await deps.source.receive(MESSAGES_PER_RECEIVE, deps.signal);
  } catch (error) {
    deps.logger.error({ err: error }, 'receiving messages failed');
    const backoffMs = Math.min(
      FIRST_RECEIVE_BACKOFF_MS * 2 ** failedReceives,
      MAX_RECEIVE_BACKOFF_MS,
    );
    await waitUnlessAborted(backoffMs, deps.signal);
    return null;
  }
}

function waitUnlessAborted(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener('abort', finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
  });
}

async function handleMessage(deps: ConsumerDeps, message: InboundMessage): Promise<void> {
  const startedAt = deps.clock.now();
  let parsed: ParseResult | null = null;
  try {
    parsed = parseCanonicalEvent(deps.mapper.toCanonical(message.body), startedAt);
    const outcome = parsed.ok
      ? await deps.processor.process(parsed.event)
      : await deps.processor.recordInvalid(parsed);
    report(deps, { message, parsed, outcome, startedAt });
    await ackOrLog(deps, message);
  } catch (error) {
    report(deps, { message, parsed, outcome: null, startedAt, error });
    await releaseOrLog(deps, message);
  }
}

interface MessageReport {
  message: InboundMessage;
  parsed: ParseResult | null;
  /** Null when processing threw. */
  outcome: ProcessOutcome | null;
  startedAt: Date;
  error?: unknown;
}

function report(deps: ConsumerDeps, messageReport: MessageReport): void {
  const { message, parsed, outcome, startedAt } = messageReport;
  const committedAt = deps.clock.now();
  const { eventId, eventType } = identify(parsed);
  const outcomeStatus = outcome?.status ?? 'error';
  const reason = outcome !== null && 'reason' in outcome ? outcome.reason : null;
  deps.observer?.onProcessed({
    eventType,
    outcome: outcomeStatus,
    reason,
    publishedAt: message.publishedAt,
    committedAt,
    durationMs: committedAt.getTime() - startedAt.getTime(),
  });
  const logFields = {
    event_id: eventId,
    event_type: eventType,
    outcome: outcomeStatus,
    reason,
    source_message_id: message.sourceMessageId,
  };
  if (outcome === null) {
    deps.logger.error({ ...logFields, err: messageReport.error }, 'event processing failed');
    return;
  }
  deps.logger.info(logFields, 'event processed');
}

function identify(parsed: ParseResult | null): { eventId: string | null; eventType: string } {
  if (parsed === null) {
    return { eventId: null, eventType: 'unknown' };
  }
  return parsed.ok
    ? { eventId: parsed.event.eventId, eventType: parsed.event.eventType }
    : { eventId: parsed.eventId, eventType: parsed.eventType };
}

async function ackOrLog(deps: ConsumerDeps, message: InboundMessage): Promise<void> {
  try {
    await deps.source.ack(message);
  } catch (error) {
    // The outcome is committed, so the redelivery this causes is a harmless duplicate.
    deps.logger.error({ err: error, source_message_id: message.sourceMessageId }, 'ack failed');
  }
}

async function releaseOrLog(deps: ConsumerDeps, message: InboundMessage): Promise<void> {
  try {
    await deps.source.release(message, releaseDelaySeconds(message.receiveCount));
  } catch (error) {
    // The message still becomes visible again when its visibility timeout ends.
    deps.logger.error({ err: error, source_message_id: message.sourceMessageId }, 'release failed');
  }
}
