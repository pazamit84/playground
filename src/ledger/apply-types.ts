import type { Tx } from '../db/index.ts';
import type { CanonicalEvent } from '../ingestion/index.ts';
import type { FailureReason } from './processor-types.ts';

export interface ApplyContext {
  now: Date;
}

/** What applying one event inside the processor's transaction decided. */
export type ApplyResult =
  | { kind: 'applied' }
  /** A refund whose payment isn't known yet. */
  | { kind: 'pending'; paymentId: string }
  /** A business rejection. The processor rolls back whatever was written. */
  | { kind: 'rejected'; reason: FailureReason; detail: string };

/** Applies one type of event inside the processor's transaction. */
export type ApplyFn<E extends CanonicalEvent> = (
  tx: Tx,
  event: E,
  ctx: ApplyContext,
) => Promise<ApplyResult>;

/** How long a refund waits for its payment before it fails. */
export const PENDING_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
