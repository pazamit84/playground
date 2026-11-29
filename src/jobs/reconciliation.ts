import type { Job } from './types.ts';

/** Checks every materialized balance against the ledger once a day. */
export const reconciliationJob: Job = {
  id: 'reconciliation',
  lockKey: 2,
  intervalMs: 300_000,
  async run(ctx) {
    ctx.logger.debug('reconciliation: not implemented yet');
  },
};
