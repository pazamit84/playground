import { gaugeRefresherJob } from './gauge-refresher.ts';
import { partitionMaintenanceJob } from './partition-maintenance.ts';
import { pendingSweeperJob } from './pending-sweeper.ts';
import { reconciliationJob } from './reconciliation.ts';
import type { Job } from './types.ts';

/** Every periodic job the worker runs. */
export function createJobs(): readonly Job[] {
  return [pendingSweeperJob, reconciliationJob, partitionMaintenanceJob, gaugeRefresherJob];
}
