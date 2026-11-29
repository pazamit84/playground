import { setInterval } from 'node:timers/promises';
import type { Tx } from '../db/index.ts';
import type { Job, JobContext } from './types.ts';

/** The first advisory-lock key of every job, which keeps job locks apart from one-key locks. */
export const JOB_LOCK_NAMESPACE = 7;

export type JobRunOutcome = 'ran' | 'skipped_locked' | 'skipped_not_due' | 'failed';

export interface SchedulerHandle {
  /** Aborts the jobs' signal and resolves once every running job has finished. */
  stop(): Promise<void>;
}

/**
 * Runs each job on its own fixed interval. Ticks of one job are sequential, so a slow run
 * delays the next tick instead of overlapping it, and the advisory lock keeps other worker
 * instances from running the same job at the same time.
 */
export function startScheduler(
  jobs: readonly Job[],
  ctx: Omit<JobContext, 'signal'>,
): SchedulerHandle {
  const controller = new AbortController();
  const jobContext: JobContext = { ...ctx, signal: controller.signal };
  const loops = jobs.map((job) => runJobLoop(job, jobContext));
  return {
    async stop() {
      controller.abort();
      await Promise.all(loops);
    },
  };
}

async function runJobLoop(job: Job, ctx: JobContext): Promise<void> {
  try {
    for await (const _tick of setInterval(job.intervalMs, undefined, { signal: ctx.signal })) {
      await runJobOnce(job, ctx);
    }
  } catch (error) {
    if (!ctx.signal.aborted) {
      throw error;
    }
  }
}

/**
 * Runs one tick of a job if this instance gets the job's lock and the job is due. Job errors
 * are logged and reported as `failed`, never thrown, so the next tick runs as usual.
 */
export async function runJobOnce(job: Job, ctx: JobContext): Promise<JobRunOutcome> {
  let client: Tx;
  try {
    client = await ctx.db.connect();
  } catch (error) {
    ctx.logger.error({ err: error, job: job.id }, 'job could not get a database connection');
    return 'failed';
  }
  let locked = false;
  try {
    locked = await tryLock(client, job.lockKey);
    if (!locked) {
      return 'skipped_locked';
    }
    if (job.isDue && !(await job.isDue(ctx))) {
      return 'skipped_not_due';
    }
    await job.run(ctx);
    return 'ran';
  } catch (error) {
    ctx.logger.error({ err: error, job: job.id }, 'job failed');
    return 'failed';
  } finally {
    await unlockAndRelease(client, job.lockKey, locked, ctx);
  }
}

async function tryLock(client: Tx, lockKey: number): Promise<boolean> {
  const result = await client.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_lock($1, $2) AS locked',
    [JOB_LOCK_NAMESPACE, lockKey],
  );
  return result.rows[0]?.locked === true;
}

async function unlockAndRelease(
  client: Tx,
  lockKey: number,
  locked: boolean,
  ctx: JobContext,
): Promise<void> {
  if (!locked) {
    client.release();
    return;
  }
  try {
    await client.query('SELECT pg_advisory_unlock($1, $2)', [JOB_LOCK_NAMESPACE, lockKey]);
    client.release();
  } catch (error) {
    // Destroying the connection ends its session, which releases the session-level lock.
    ctx.logger.error({ err: error, lockKey }, 'job lock could not be released');
    client.release(error instanceof Error ? error : true);
  }
}
