import type { Job } from './types.ts';

/** Keeps future monthly ledger partitions created ahead of time. */
export const partitionMaintenanceJob: Job = {
  id: 'partition-maintenance',
  lockKey: 3,
  intervalMs: 3_600_000,
  async run(ctx) {
    ctx.logger.debug('partition-maintenance: not implemented yet');
  },
};
