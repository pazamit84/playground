import type { Db } from '../db/index.ts';
import type { EventProcessor } from '../ledger/processor-types.ts';
import type { Clock } from '../shared/clock.ts';
import type { Logger } from '../shared/logger.ts';

/** What a job gets on every run. `signal` aborts when the worker shuts down. */
export interface JobContext {
  db: Db;
  clock: Clock;
  logger: Logger;
  processor: EventProcessor;
  signal: AbortSignal;
}

/** A periodic worker job that runs on at most one worker instance at a time. */
export interface Job {
  id: 'pending-sweeper' | 'reconciliation' | 'partition-maintenance' | 'gauge-refresher';
  /** The second key of the job's advisory lock; unique per job. */
  lockKey: number;
  intervalMs: number;
  /** Decides on each tick whether the job has work to do; without it, the job is always due. */
  isDue?(ctx: JobContext): Promise<boolean>;
  run(ctx: JobContext): Promise<void>;
}
