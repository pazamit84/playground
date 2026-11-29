---
id: T-017
title: Implement the worker job scheduler with advisory-lock leadership and no-op stubs for the four jobs
milestone: M1
status: done
depends_on: [T-003, T-006]
size: M
---

# T-017: Implement the worker job scheduler with advisory-lock leadership and no-op stubs for the four jobs

## Context
The worker role runs four periodic jobs: the pending-refund sweeper (every 30 s), the daily
reconciliation, partition maintenance and the gauge refresher (every 15 s). Two or more worker
instances run for high availability, so each job takes a Postgres advisory lock and only one
instance runs it at a time. There is no cron library: fixed intervals with `node:timers/promises`.
This task builds the scheduler and the job registry with a no-op stub per job. Each job task
(T-022, T-031, T-032, T-034) then replaces exactly one stub file.

## Objective
`startScheduler(createJobs(), ctx)` ticks each job on its interval, runs it on at most one
instance at a time, survives job errors and stops cleanly.

## Scope
**In scope**
- `src/jobs/types.ts`, `src/jobs/scheduler.ts`, `src/jobs/registry.ts`, and the stub files
  `src/jobs/pending-sweeper.ts`, `src/jobs/reconciliation.ts`, `src/jobs/partition-maintenance.ts`,
  `src/jobs/gauge-refresher.ts`.
- Integration tests of the scheduler.

**Out of scope** (handled elsewhere: do not implement)
- Job bodies → T-022 (sweeper), T-031 (reconciliation), T-032 (partitions), T-034 (gauges)
- Starting the scheduler in `src/worker/main.ts` → T-018

## Inputs from dependencies
| From | Module path | Names used |
|------|-------------|------------|
| T-003 | `src/db/index.ts`, `test/support/db.ts` | `Db`; `createTestDatabase()` |
| T-006 | `src/ledger/processor-types.ts` | `EventProcessor` |
| T-001 | `src/shared/clock.ts`, `src/shared/logger.ts` | `Clock`, `createTestClock`, `Logger` |

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/jobs/types.ts` | |
| create | `src/jobs/scheduler.ts` | |
| create | `src/jobs/registry.ts` | |
| create | `src/jobs/pending-sweeper.ts` | **stub**, owned next by T-022 |
| create | `src/jobs/reconciliation.ts` | **stub**, owned next by T-031 |
| create | `src/jobs/partition-maintenance.ts` | **stub**, owned next by T-032 |
| create | `src/jobs/gauge-refresher.ts` | **stub**, owned next by T-034 |
| create | `test/integration/jobs/scheduler.test.ts` | |

**Follow the pattern in:** `src/db/transaction.ts` (T-003) for client acquire and release.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none (`node:timers/promises` `setInterval`). Cron libraries were rejected in the architecture | | no |

**Contracts to implement** (do not change)
```ts
// src/jobs/types.ts
export interface JobContext { db: Db; clock: Clock; logger: Logger; processor: EventProcessor; signal: AbortSignal }
export interface Job {
  id: 'pending-sweeper' | 'reconciliation' | 'partition-maintenance' | 'gauge-refresher';
  lockKey: number;                         // second key of pg_try_advisory_lock(7, lockKey)
  intervalMs: number;
  isDue?(ctx: JobContext): Promise<boolean>;  // optional; default always due
  run(ctx: JobContext): Promise<void>;
}

// src/jobs/scheduler.ts
export const JOB_LOCK_NAMESPACE = 7;       // first key: keeps job locks apart from the one-key payment locks
export interface SchedulerHandle { stop(): Promise<void> }   // aborts and waits for running jobs to finish
export function startScheduler(jobs: readonly Job[], ctx: Omit<JobContext, 'signal'>): SchedulerHandle;
export function runJobOnce(job: Job, ctx: JobContext): Promise<'ran' | 'skipped_locked' | 'skipped_not_due' | 'failed'>; // one tick, used by tests

// src/jobs/registry.ts
export function createJobs(): readonly Job[];  // the four jobs below

// the stubs: each exports one Job whose run() only logs at debug level "<id>: not implemented yet"
export const pendingSweeperJob: Job;       // id 'pending-sweeper',       lockKey 1, intervalMs 30_000
export const reconciliationJob: Job;       // id 'reconciliation',        lockKey 2, intervalMs 300_000 (isDue decides; T-031)
export const partitionMaintenanceJob: Job; // id 'partition-maintenance', lockKey 3, intervalMs 3_600_000
export const gaugeRefresherJob: Job;       // id 'gauge-refresher',       lockKey 4, intervalMs 15_000
```

**Behavior and rules**
- Each job runs in its own loop: `for await (const _ of setInterval(job.intervalMs, undefined, { signal }))`.
  Ticks are sequential per job, so a slow run delays the next tick rather than overlapping it.
- `runJobOnce`:
  1. Take a **dedicated** client from the pool.
  2. `SELECT pg_try_advisory_lock(7, $lockKey)` (a session-level lock). If `false` → `skipped_locked`.
  3. If `isDue` exists and returns `false` → unlock, `skipped_not_due`.
  4. `run(ctx)`. A throw is caught and logged with the job ID → `failed`.
  5. `finally`: `SELECT pg_advisory_unlock(7, $lockKey)`, then release the client.
- `stop()` aborts the signal, lets running jobs finish, and resolves when every loop has exited.
  An abort during the wait ends the loop immediately.
- Jobs receive `ctx.signal`, so long-running jobs can stop early.

## Provides
- `Job`, `JobContext` (`src/jobs/types.ts`); `startScheduler`, `runJobOnce`, `SchedulerHandle`,
  `JOB_LOCK_NAMESPACE` (`src/jobs/scheduler.ts`); `createJobs` (`src/jobs/registry.ts`).
- The four stub files, each with its fixed export name, ID, lock key and interval.

## Acceptance criteria
- [ ] A test job with `intervalMs 50` runs repeatedly until `stop()`, and `stop()` resolves.
- [ ] Two schedulers on the same database never run the same job concurrently (the lock), and both keep ticking.
- [ ] A job that throws is logged and runs again on the next tick.
- [ ] `createJobs()` returns the four stub jobs with the IDs, lock keys and intervals above.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | ticks | job with interval 50 ms counting runs, stop after 300 ms | ≥ 3 runs, `stop()` resolves |
| integration | leadership | two `startScheduler` on the same DB, a job that records start/end and sleeps 100 ms | no overlapping intervals |
| integration | locked | hold `pg_advisory_lock(7, 1)` from another connection, `runJobOnce` | `skipped_locked` |
| integration | not due | `isDue` → false | `skipped_not_due`, `run` not called |
| integration | failure | `run` throws | `failed`, the lock is released (a second `runJobOnce` acquires it) |
| unit | registry | `createJobs()` | 4 jobs, IDs and intervals as specified |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
