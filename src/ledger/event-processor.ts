import { type Db, type Tx, withTransaction } from '../db/index.ts';
import type { CanonicalEvent, ParseResult } from '../ingestion/index.ts';
import type { Clock } from '../shared/clock.ts';
import { NotImplementedError } from '../shared/errors.ts';
import type { Logger } from '../shared/logger.ts';
import { applyPayment } from './apply-payment.ts';
import { applyPayout } from './apply-payout.ts';
import { applyRefund } from './apply-refund.ts';
import { type ApplyFn, type ApplyResult, PENDING_RETRY_WINDOW_MS } from './apply-types.ts';
import { insertFailedIssue, insertPendingIssue } from './issue-repository.ts';
import { insertProcessedEvent } from './processed-event-repository.ts';
import type { EventProcessor, ProcessOutcome } from './processor-types.ts';

export interface EventProcessorDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
}

type Rejection = Extract<ApplyResult, { kind: 'rejected' }>;
type InvalidParseResult = Extract<ParseResult, { ok: false }>;

/** Carries a business rejection out of the transaction callback, so the transaction rolls back. */
class RejectedSignal extends Error {
  readonly rejection: Rejection;

  constructor(rejection: Rejection) {
    super(rejection.detail);
    this.name = 'RejectedSignal';
    this.rejection = rejection;
  }
}

const APPLY_BY_EVENT_TYPE: {
  [T in CanonicalEvent['eventType']]: ApplyFn<Extract<CanonicalEvent, { eventType: T }>>;
} = {
  payment: applyPayment,
  refund: applyRefund,
  payout: applyPayout,
};

/** Returns the function that applies events of this event's type. */
export function applyFnFor(event: CanonicalEvent): ApplyFn<CanonicalEvent> {
  // Safe: the function is looked up by the event's own type, so it always receives that type.
  return APPLY_BY_EVENT_TYPE[event.eventType] as ApplyFn<CanonicalEvent>;
}

/**
 * Creates the processor that applies each event exactly once: the processed-event marker and
 * every write the event causes commit together, so a redelivery finds the marker and does
 * nothing. A rejected event changes no balance and is recorded as a failed event instead.
 */
export function createEventProcessor(deps: EventProcessorDeps): EventProcessor {
  return {
    process: (event) => processEvent(deps, event),
    recordInvalid: (result) => recordInvalidEvent(deps, result),
    reprocess: async () => {
      throw new NotImplementedError('reprocess');
    },
  };
}

async function processEvent(
  deps: EventProcessorDeps,
  event: CanonicalEvent,
): Promise<ProcessOutcome> {
  const now = deps.clock.now();
  try {
    return await withTransaction(deps.db, (tx) => applyOnce(tx, event, now));
  } catch (error) {
    if (!(error instanceof RejectedSignal)) {
      throw error;
    }
    return recordRejection(deps, { event, rejection: error.rejection, now });
  }
}

async function applyOnce(tx: Tx, event: CanonicalEvent, now: Date): Promise<ProcessOutcome> {
  const isFirstDelivery = await insertProcessedEvent(tx, {
    eventId: event.eventId,
    eventType: event.eventType,
    receivedAt: now,
  });
  if (!isFirstDelivery) {
    return { status: 'duplicate' };
  }
  const result = await applyFnFor(event)(tx, event, { now });
  switch (result.kind) {
    case 'applied':
      return { status: 'applied' };
    case 'pending':
      return parkUntilPaymentArrives(tx, { event, paymentId: result.paymentId, now });
    case 'rejected':
      throw new RejectedSignal(result);
  }
}

/** Parks the event in the same transaction, while the payment lock is still held. */
async function parkUntilPaymentArrives(
  tx: Tx,
  pending: { event: CanonicalEvent; paymentId: string; now: Date },
): Promise<ProcessOutcome> {
  const retryUntil = new Date(pending.now.getTime() + PENDING_RETRY_WINDOW_MS);
  await insertPendingIssue(tx, {
    eventId: pending.event.eventId,
    payload: pending.event.payload,
    paymentId: pending.paymentId,
    now: pending.now,
    retryUntil,
  });
  return { status: 'pending', reason: 'unknown_payment', retryUntil };
}

async function recordRejection(
  deps: EventProcessorDeps,
  failure: { event: CanonicalEvent; rejection: Rejection; now: Date },
): Promise<ProcessOutcome> {
  const { event, rejection, now } = failure;
  await withTransaction(deps.db, async (tx) => {
    await insertProcessedEvent(tx, {
      eventId: event.eventId,
      eventType: event.eventType,
      receivedAt: now,
    });
    await insertFailedIssue(tx, {
      eventId: event.eventId,
      eventType: event.eventType,
      reason: rejection.reason,
      detail: rejection.detail,
      payload: event.payload,
      platformId: event.eventType === 'refund' ? null : event.platformId,
      paymentId: event.eventType === 'payout' ? null : event.paymentId,
      now,
    });
  });
  deps.logger.warn({ eventId: event.eventId, reason: rejection.reason }, 'event failed');
  return { status: 'failed', reason: rejection.reason, detail: rejection.detail };
}

async function recordInvalidEvent(
  deps: EventProcessorDeps,
  result: InvalidParseResult,
): Promise<ProcessOutcome> {
  const now = deps.clock.now();
  const isFirstDelivery = await withTransaction(deps.db, (tx) =>
    recordInvalidOnce(tx, result, now),
  );
  if (!isFirstDelivery) {
    return { status: 'duplicate' };
  }
  deps.logger.warn({ eventId: result.eventId, reason: 'invalid_data' }, 'event failed');
  return { status: 'failed', reason: 'invalid_data', detail: result.detail };
}

async function recordInvalidOnce(tx: Tx, result: InvalidParseResult, now: Date): Promise<boolean> {
  const isNew = await insertProcessedEvent(tx, {
    eventId: result.eventId,
    eventType: result.eventType,
    receivedAt: now,
  });
  if (!isNew) {
    return false;
  }
  await insertFailedIssue(tx, {
    eventId: result.eventId,
    eventType: result.eventType,
    reason: 'invalid_data',
    detail: result.detail,
    payload: result.payload,
    platformId: null,
    paymentId: null,
    now,
  });
  return true;
}
