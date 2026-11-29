import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, type Db } from '../../../src/db/index.ts';
import { JOB_LOCK_NAMESPACE, runJobOnce, startScheduler } from '../../../src/jobs/scheduler.ts';
import type { Job, JobContext } from '../../../src/jobs/types.ts';
import type { EventProcessor } from '../../../src/ledger/processor-types.ts';
import { createTestClock } from '../../../src/shared/clock.ts';
import { createLogger } from '../../../src/shared/logger.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';

const TEST_LOCK_KEY = 1;

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

function contextFor(db: Db): Omit<JobContext, 'signal'> {
  return {
    db,
    clock: createTestClock(new Date('2026-11-25T00:00:00Z')),
    logger: createLogger({ level: 'silent', name: 'test-jobs' }),
    processor: {} as EventProcessor,
  };
}

function onceContext(): JobContext {
  return { ...contextFor(database.pool), signal: new AbortController().signal };
}

function testJob(overrides: Partial<Job>): Job {
  return {
    id: 'pending-sweeper',
    lockKey: TEST_LOCK_KEY,
    intervalMs: 50,
    run: async () => {},
    ...overrides,
  };
}

describe('startScheduler', () => {
  it('ticks_a_job_repeatedly_until_stopped', async () => {
    let runs = 0;
    const scheduler = startScheduler(
      [
        testJob({
          run: async () => {
            runs += 1;
          },
        }),
      ],
      contextFor(database.pool),
    );

    await sleep(300);
    await scheduler.stop();

    expect(runs).toBeGreaterThanOrEqual(3);
  });

  it('never_runs_a_job_on_two_schedulers_at_once', async () => {
    const otherPool = createPool({ databaseUrl: database.url, poolSize: 2 });
    const intervals: { scheduler: string; start: number; end: number }[] = [];
    const recordingJob = (scheduler: string) =>
      testJob({
        intervalMs: 20,
        run: async () => {
          const start = performance.now();
          await sleep(100);
          intervals.push({ scheduler, start, end: performance.now() });
        },
      });
    const first = startScheduler([recordingJob('first')], contextFor(database.pool));
    const second = startScheduler([recordingJob('second')], contextFor(otherPool));

    await sleep(1000);
    await Promise.all([first.stop(), second.stop()]);
    await otherPool.end();

    expect(intervals.length).toBeGreaterThanOrEqual(4);
    const sorted = intervals.toSorted((left, right) => left.start - right.start);
    for (let index = 1; index < sorted.length; index += 1) {
      expect(sorted[index]?.start).toBeGreaterThanOrEqual(sorted[index - 1]?.end ?? Infinity);
    }
  });

  it('keeps_ticking_after_a_job_throws', async () => {
    let attempts = 0;
    const scheduler = startScheduler(
      [
        testJob({
          run: async () => {
            attempts += 1;
            throw new Error('job broke');
          },
        }),
      ],
      contextFor(database.pool),
    );

    await sleep(300);
    await scheduler.stop();

    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it('waits_for_a_running_job_when_stopping', async () => {
    let finished = false;
    const scheduler = startScheduler(
      [
        testJob({
          intervalMs: 10,
          run: async () => {
            await sleep(150);
            finished = true;
          },
        }),
      ],
      contextFor(database.pool),
    );
    await sleep(50);

    await scheduler.stop();

    expect(finished).toBe(true);
  });
});

describe('runJobOnce', () => {
  it('skips_a_job_whose_lock_another_session_holds', async () => {
    const holder = await database.pool.connect();
    try {
      await holder.query('SELECT pg_advisory_lock($1, $2)', [JOB_LOCK_NAMESPACE, TEST_LOCK_KEY]);
      let ran = false;

      const outcome = await runJobOnce(
        testJob({
          run: async () => {
            ran = true;
          },
        }),
        onceContext(),
      );

      expect(outcome).toBe('skipped_locked');
      expect(ran).toBe(false);
    } finally {
      await holder.query('SELECT pg_advisory_unlock($1, $2)', [JOB_LOCK_NAMESPACE, TEST_LOCK_KEY]);
      holder.release();
    }
  });

  it('skips_a_job_that_is_not_due_without_running_it', async () => {
    let ran = false;

    const outcome = await runJobOnce(
      testJob({
        isDue: async () => false,
        run: async () => {
          ran = true;
        },
      }),
      onceContext(),
    );

    expect(outcome).toBe('skipped_not_due');
    expect(ran).toBe(false);
  });

  it('reports_a_failure_and_releases_the_lock', async () => {
    const failing = testJob({
      run: async () => {
        throw new Error('job broke');
      },
    });

    expect(await runJobOnce(failing, onceContext())).toBe('failed');
    expect(await runJobOnce(testJob({}), onceContext())).toBe('ran');
    const { rows } = await database.pool.query(
      `SELECT count(*)::int AS held FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND objsubid = 2 AND classid = $1 AND objid = $2
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      [JOB_LOCK_NAMESPACE, TEST_LOCK_KEY],
    );
    expect(rows[0].held).toBe(0);
  });
});
