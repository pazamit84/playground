---
id: T-022
title: Implement the PendingSweeper job (retry pending refunds whose payment exists, expire after 24 h)
milestone: M2
status: todo
depends_on: [T-017, T-019, T-021]
size: S
---

# T-022: Implement the PendingSweeper job (retry pending refunds whose payment exists, expire after 24 h)

## Context
A refund that arrives before its payment is parked as pending for up to 24 h (FR-14). Normally the
payment's own transaction applies it (T-019). The sweeper is the safety net: every 30 s it
retries pending refunds whose payment now exists, and it moves those older than 24 h to the
failed list with reason `unknown_payment` (AC-8). It runs inside the worker on at most one
instance (scheduler from T-017).

## Objective
`pendingSweeperJob.run` retries and then expires pending refunds as below. AC-8 passes, and the
pending branches of `reprocess` are covered.

## Scope
**In scope**
- `src/jobs/pending-sweeper.ts`: replace the stub's `run`, keeping its export name, ID, lock key and interval.
- Integration tests, including the `reprocess` pending branches left untested by T-021.

**Out of scope** (handled elsewhere: do not implement)
- The scheduler and registration (T-017). The `reprocess` logic (T-021). Pending-refund
  application in the payment transaction (T-019)

## Inputs from dependencies
- T-017: the stub `export const pendingSweeperJob: Job = { id: 'pending-sweeper', lockKey: 1, intervalMs: 30_000, run }`
  in `src/jobs/pending-sweeper.ts`; `JobContext { db, clock, logger, processor, signal }`;
  `runJobOnce(job, ctx)` for tests.
- T-021: `processor.reprocess(eventId, 'system')` → `applied | pending | failed | duplicate | not_found`.
- T-019: refunds park as pending (`event_issue` with `status 'pending'`, `payment_id`,
  `retry_until = first_received_at + 24 h`).
- T-008: `listPendingIssuesWithPayment(q, limit) → string[]`, `expirePendingIssues(q, now) → string[]`.
- T-009: `test/support/ledger.ts` helpers. T-001: `createTestClock`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/jobs/pending-sweeper.ts` | `run` only |
| create | `test/integration/jobs/pending-sweeper.test.ts` | |

**Follow the pattern in:** `src/jobs/scheduler.ts` (T-017).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
export const pendingSweeperJob: Job;   // unchanged: id 'pending-sweeper', lockKey 1, intervalMs 30_000
export const SWEEP_BATCH_SIZE = 500;
```

**Behavior and rules**
- `run(ctx)`:
  1. `ids = listPendingIssuesWithPayment(db, SWEEP_BATCH_SIZE)`. For each ID (stop early if
     `ctx.signal.aborted`): `processor.reprocess(id, 'system')`. Errors on one ID are logged and
     don't stop the batch.
  2. `expired = expirePendingIssues(db, clock.now())`. Log the count and the IDs at info level.
- Retry runs before expiry, so a payment that arrived just before the deadline is still applied.
- Log one summary line per run: `{ retried, applied, expired }`.

## Provides
- A working sweeper, run by the scheduler every 30 s.

## Acceptance criteria
- [ ] AC-8: a refund for PAY-10 (never received) → pending. After the clock passes `retry_until` (24 h + 1 s), a sweeper run marks it `failed` with reason `unknown_payment`, and no balance changes.
- [ ] A pending refund whose payment exists (seeded so step 8 didn't apply it) is applied by the sweeper, and its issue is `resolved` by `system`.
- [ ] A pending refund still within 24 h and without a payment is untouched.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-8 | process refund (pending) at t0, clock t0 + 24 h + 1 s, `runJobOnce` | issue failed `unknown_payment`, `detail 'payment not received within 24 h'`, no ledger rows |
| integration | not yet | clock t0 + 23 h | still pending |
| integration | safety net | process the payment first. Then insert a pending issue for a refund of it via `insertPendingIssue` (bypassing step 8). Run | refund applied, issue resolved by `system`, V1 balance reflects the refund |
| integration | reprocess pending branch | `processor.reprocess` on a pending refund with no payment | `pending`, attempts 2, still pending |
| integration | reprocess failed unknown_payment | an expired (failed) refund, still no payment | `failed unknown_payment`, attempts incremented |
| integration | late payment after expiry | expired refund, then the payment arrives, then operator `reprocess` | `applied` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
