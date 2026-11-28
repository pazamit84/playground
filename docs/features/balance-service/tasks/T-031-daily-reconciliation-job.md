---
id: T-031
title: Implement the daily checkpointed reconciliation job and migration 0004
milestone: M4
status: todo
depends_on: [T-017, T-019, T-020, T-030]
size: L
---

# T-031: Implement the daily checkpointed reconciliation job and migration 0004

## Context
NFR-4 requires 0 discrepancies between balances and the sum of their transactions, and 0 duplicate
or lost events, checked by an automated daily reconciliation (FR-17, AC-23). The write path
already makes this true by construction (one transaction per event). This job **proves** it
every day, incrementally from per-account checkpoints, so it stays fast as the ledger grows to
billions of rows. A full recompute without checkpoints runs monthly.

## Objective
`reconciliationJob` runs once a day after 02:00 UTC (and the full mode on the first Sunday of the
month), writes a `reconciliation_run` row, and detects any injected corruption.

## Scope
**In scope**
- `migrations/0004_reconciliation.sql` (tables plus grants to `balance_app`).
- `src/jobs/reconciliation.ts` (replace the stub's `isDue`/`run`, keeping the export, ID, lock key
  and interval), and `src/jobs/reconciliation-checks.ts` (new, the SQL checks).
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- The `reconciliation_discrepancies` and `reconciliation_last_success_timestamp` gauges and
  alerts → T-034 (it reads `reconciliation_run`)
- The 1M-event run in the performance environment (procedure in T-037's runbook)

## Inputs from dependencies
- T-017: the stub `reconciliationJob: Job = { id: 'reconciliation', lockKey: 2, intervalMs: 300_000, run }`
  in `src/jobs/reconciliation.ts`; `Job` (`isDue?(ctx)`, `run(ctx)`), `JobContext { db, clock, logger, processor, signal }`, `runJobOnce`.
- T-004 tables:
  - `ledger_entry(id, account_kind 'vendor'|'platform_fee', platform_id, vendor_id, currency, entry_type, amount_minor, balance_after_minor, event_id, occurred_at, recorded_at)` with `ix_ledger_recorded (recorded_at)` and `ix_ledger_event (event_id)`.
  - `vendor_balance` and `platform_fee_balance` (`balance_minor`).
  - `fee_daily`, `fee_monthly`, `processed_event(event_id, event_type, received_at)`, `event_issue(status, resolved_at)`.
  - IDs come from one sequence. Per account, entries are serialized by the balance row lock, so a
    higher `id` means later application.
- T-030: role `balance_app` exists. This migration grants it access to the new tables.
- T-003: `withReadOnlySnapshot(db, fn)` (REPEATABLE READ READ ONLY), `createTestDatabase()`.
- T-009, T-019, T-020: the processor and `test/support/ledger.ts`, to seed realistic data.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `migrations/0004_reconciliation.sql` | |
| create | `src/jobs/reconciliation-checks.ts` | |
| modify | `src/jobs/reconciliation.ts` | `isDue` and `run` |
| create | `test/integration/jobs/reconciliation.test.ts` | |

**Follow the pattern in:** `src/jobs/pending-sweeper.ts` (T-022) if merged, otherwise `src/jobs/scheduler.ts` (T-017).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```sql
-- Up Migration
CREATE TABLE reconciliation_run (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  mode             text NOT NULL CHECK (mode IN ('incremental', 'full')),   -- addition to the architecture
  cutoff           timestamptz NOT NULL,
  started_at       timestamptz NOT NULL,
  finished_at      timestamptz,
  accounts_checked integer NOT NULL DEFAULT 0,
  discrepancies    integer NOT NULL DEFAULT 0,
  details          jsonb NOT NULL DEFAULT '[]'    -- first 1,000 discrepancies
);
CREATE INDEX ix_recon_started ON reconciliation_run (started_at DESC);
CREATE TABLE reconciliation_checkpoint (
  account_kind       text NOT NULL,
  platform_id        text NOT NULL,
  vendor_id          text NOT NULL,             -- '' for platform_fee accounts
  currency           char(3) NOT NULL,
  verified_sum_minor bigint NOT NULL,
  verified_through   timestamptz NOT NULL,
  PRIMARY KEY (account_kind, platform_id, vendor_id, currency)
);
GRANT SELECT, INSERT, UPDATE ON reconciliation_run, reconciliation_checkpoint TO balance_app;
-- Down Migration
DROP TABLE reconciliation_checkpoint; DROP TABLE reconciliation_run;
```
```ts
// src/jobs/reconciliation-checks.ts
export interface Discrepancy { check: 'balance_sum' | 'balance_row' | 'exactly_once' | 'orphan_entry' | 'aggregate'; key: Record<string, string>; expected: string; actual: string }
export interface ReconciliationResult { accountsChecked: number; discrepancies: Discrepancy[] }
export function runReconciliation(db: Db, mode: 'incremental' | 'full', startedAt: Date): Promise<ReconciliationResult>;
// src/jobs/reconciliation.ts
export const reconciliationJob: Job;        // unchanged id/lockKey/interval; adds isDue and run
export const RECONCILIATION_CUTOFF_LAG_MS = 300_000;   // cutoff = start − 5 min
```

**Behavior and rules**
- **isDue / mode:** `now = clock.now()`.
  - **Incremental** is due when `now ≥ today 02:00 UTC` and no `incremental` run has
    `cutoff::date = today` (UTC) with `finished_at` set.
  - **Full** is due on the first Sunday of the month at or after 03:00 UTC, when no `full` run
    exists for that date.
  - `run` picks incremental first, then full, and runs at most one per tick.
- **Run:** insert a `reconciliation_run` row (`started_at = now`, `cutoff = now − 5 min`). Run the
  checks inside **one** `withReadOnlySnapshot`, so balances and entries are consistent. Then update
  the run row (`finished_at`, `accounts_checked`, `discrepancies`, `details` capped at 1,000) and
  advance the checkpoints in a separate write transaction.
- **Check 1, balance = sum of transactions:**
  - For each account with entries in the window `(verified_through, cutoff]` (by `recorded_at`;
    accounts without a checkpoint start from 0 and `-infinity`):
    `expected = verified_sum + SUM(amount_minor in window)`, which must equal the
    `balance_after_minor` of that account's entry with the highest `id` and `recorded_at ≤ cutoff`
    (`balance_sum`).
  - Also, every balance row's `balance_minor` must equal the `balance_after_minor` of its
    highest-`id` entry (`balance_row`).
  - Full mode: the same over all entries, with no checkpoints read or written.
- **Check 2, exactly-once.** Consider the events whose `processed_event.received_at` is in
  `(previous run's cutoff, cutoff]`, plus the events whose `event_issue.resolved_at` is in that
  window. Full mode considers all of them. Skip events with an open issue (`pending` or `failed`).
  Expected ledger entries per `event_type`:
  - payment: exactly 1 vendor and 1 platform_fee entry
  - refund: 1 + 1
  - payout: 1 vendor, 0 platform_fee
  - unknown: 0

  Any other count → `exactly_once`. Also, any ledger entry recorded in the window whose `event_id`
  has no `processed_event` row → `orphan_entry`.
- **Check 3, aggregates.** For the previous UTC day D:
  - `fee_daily` sums per `(platform_id, currency, vendor_id)` for D must equal the sum of
    `platform_fee` ledger `amount_minor` with `occurred_at` in D.
  - For D's month: `fee_monthly` must equal the sum of that month's `fee_daily` rows.
  - Any mismatch → `aggregate`.
- **Checkpoints** advance only for accounts that reconciled cleanly in check 1:
  `verified_sum = expected`, `verified_through = cutoff`.
- Log a summary. A run with discrepancies logs at error level with the first 10.

## Provides
- `reconciliation_run`, which T-034 reads for the `reconciliation_discrepancies` and
  `reconciliation_last_success_timestamp` gauges. `runReconciliation` for manual or ops use.

## Acceptance criteria
- [ ] AC-23 (scaled down): after a mixed set of ~300 events (payments, partial and full refunds, out-of-order refunds, payouts, duplicates, failures and reprocesses), a run reports 0 discrepancies.
- [ ] Corrupting a `vendor_balance.balance_minor` as the owner (triggers don't guard that table) → the next run reports a `balance_row` discrepancy, and that account's checkpoint doesn't advance.
- [ ] Corrupting a `fee_daily` row → an `aggregate` discrepancy.
- [ ] A second incremental run the same day is not due. The next day it is, and it only scans entries after the checkpoint.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | clean | seed ~300 mixed events via the processor (TestClock), run incremental | 0 discrepancies, checkpoints written |
| integration | incremental | 50 more events, the next day's run | 0, `accounts_checked` = accounts touched since the checkpoint |
| integration | balance corruption | `UPDATE vendor_balance SET balance_minor = balance_minor + 1` for V1 | `balance_row` for V1, the V1 checkpoint unchanged |
| integration | aggregate corruption | `UPDATE fee_daily SET fee_minor = fee_minor + 1` for yesterday | `aggregate` |
| integration | exactly-once | insert an extra `processed_event` of type payment with no entries | `exactly_once` |
| integration | full mode | the clock on the first Sunday 03:00 | `mode 'full'`, 0 discrepancies, checkpoints untouched |
| integration | due logic | 01:59 UTC / 02:00 UTC / after a finished run | not due / due / not due |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
