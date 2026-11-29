import type { Job } from './types.ts';

/** Applies or expires refunds and payouts that are waiting for their payment. */
export const pendingSweeperJob: Job = {
  id: 'pending-sweeper',
  lockKey: 1,
  intervalMs: 30_000,
  async run(ctx) {
    ctx.logger.debug('pending-sweeper: not implemented yet');
  },
};
