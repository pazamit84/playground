import type { Job } from './types.ts';

/** Refreshes the metrics gauges that are computed from the database. */
export const gaugeRefresherJob: Job = {
  id: 'gauge-refresher',
  lockKey: 4,
  intervalMs: 15_000,
  async run(ctx) {
    ctx.logger.debug('gauge-refresher: not implemented yet');
  },
};
