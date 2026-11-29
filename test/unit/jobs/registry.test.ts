import { describe, expect, it } from 'vitest';
import { createJobs } from '../../../src/jobs/registry.ts';

describe('createJobs', () => {
  it('returns_the_four_worker_jobs_with_their_locks_and_intervals', () => {
    const jobs = createJobs().map(({ id, lockKey, intervalMs }) => ({ id, lockKey, intervalMs }));

    expect(jobs).toEqual([
      { id: 'pending-sweeper', lockKey: 1, intervalMs: 30_000 },
      { id: 'reconciliation', lockKey: 2, intervalMs: 300_000 },
      { id: 'partition-maintenance', lockKey: 3, intervalMs: 3_600_000 },
      { id: 'gauge-refresher', lockKey: 4, intervalMs: 15_000 },
    ]);
  });

  it('gives_every_job_its_own_lock_key', () => {
    const lockKeys = createJobs().map((job) => job.lockKey);

    expect(new Set(lockKeys).size).toBe(lockKeys.length);
  });
});
