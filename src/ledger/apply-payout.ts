import type { PayoutEvent } from '../ingestion/index.ts';
import { NotImplementedError } from '../shared/errors.ts';
import type { ApplyFn } from './apply-types.ts';

/** Applies a payout as a debit of the vendor's balance. */
export const applyPayout: ApplyFn<PayoutEvent> = async () => {
  throw new NotImplementedError('payout events');
};
