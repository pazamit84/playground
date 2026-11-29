import type { RefundEvent } from '../ingestion/index.ts';
import { NotImplementedError } from '../shared/errors.ts';
import type { ApplyFn } from './apply-types.ts';

/** Applies a refund against its payment. */
export const applyRefund: ApplyFn<RefundEvent> = async () => {
  throw new NotImplementedError('refund events');
};
