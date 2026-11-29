import type { CanonicalEvent, ParseResult } from '../ingestion/index.ts';

/** Why an event could not be applied. Stored in `event_issue.reason`. */
export type FailureReason =
  | 'invalid_data'
  | 'unknown_platform'
  | 'no_fee_rule'
  | 'unknown_payment'
  | 'exceeds_refundable_amount'
  | 'currency_mismatch'
  | 'duplicate_payment_id'
  | 'duplicate_refund_id'
  | 'duplicate_payout_id';

/** The longest failure detail that is stored; longer details are truncated. */
export const MAX_FAILURE_DETAIL_LENGTH = 1000;

/** Display text for each failure reason. */
export const FAILURE_REASON_TEXT: Readonly<Record<FailureReason, string>> = Object.freeze({
  invalid_data: 'invalid data',
  unknown_platform: 'unknown platform',
  no_fee_rule: 'no fee rule',
  unknown_payment: 'unknown payment',
  exceeds_refundable_amount: 'exceeds refundable amount',
  currency_mismatch: 'currency mismatch',
  duplicate_payment_id: 'duplicate payment ID',
  duplicate_refund_id: 'duplicate refund ID',
  duplicate_payout_id: 'duplicate payout ID',
});

export const FAILURE_REASONS: readonly FailureReason[] = Object.freeze(
  Object.keys(FAILURE_REASON_TEXT) as FailureReason[],
);

/** What processing one event did. */
export type ProcessOutcome =
  | { status: 'applied' }
  | { status: 'duplicate' }
  | { status: 'pending'; reason: 'unknown_payment'; retryUntil: Date }
  | { status: 'failed'; reason: FailureReason; detail: string };

/** Applies events to the ledger exactly once and records the ones it can't apply. */
export interface EventProcessor {
  /** Processes an event on its first delivery (or a redelivery of it). */
  process(event: CanonicalEvent): Promise<ProcessOutcome>;
  /** Records a message that failed validation as a failed event. */
  recordInvalid(result: Extract<ParseResult, { ok: false }>): Promise<ProcessOutcome>;
  /**
   * Retries a failed or pending event. An event that was already applied or resolved returns
   * `{ status: 'duplicate' }`.
   */
  reprocess(eventId: string, actor: string): Promise<ProcessOutcome | { status: 'not_found' }>;
}
