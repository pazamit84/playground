---
id: T-034
title: Implement the GaugeRefresher job that publishes failed, pending, negative, reconciliation and partition gauges
milestone: M4
status: todo
depends_on: [T-031, T-032, T-033]
size: S
---

# T-034: Implement the GaugeRefresher job that publishes failed, pending, negative, reconciliation and partition gauges

## Context
Some NFR-10 metrics come from database state rather than from events: open failed events and the
age of the oldest, pending refunds, negative balances, the last reconciliation result and stray
rows in the default ledger partition. A worker job refreshes them every 15 s on one instance, and
the alerts in T-033's reference fire from them.

## Objective
`gaugeRefresherJob.run` reads the state below and calls `setGauge` for all seven gauges.

## Scope
**In scope**
- `src/jobs/gauge-refresher.ts`: replace the stub's `run` (keeping the export, ID, lock key and interval).
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- Defining the instruments (T-033). Alert provisioning (infrastructure)

## Inputs from dependencies
- T-017: the stub `gaugeRefresherJob: Job = { id: 'gauge-refresher', lockKey: 4, intervalMs: 15_000, run }`; `runJobOnce`.
- T-033: `setGauge(name: GaugeName, value)` (`src/observability/metrics.ts`).
- T-008: `countOpenIssues(q) → { failedOpen, oldestFailedAt, pendingOpen }` (`src/ledger/issue-repository.ts`).
- T-031: table `reconciliation_run(mode, cutoff, started_at, finished_at, discrepancies)`.
- T-032: `countDefaultPartitionRows(q)` (`src/jobs/partition-maintenance.ts`).
- T-004: `vendor_balance` with the partial index `ix_vbal_negative … WHERE balance_minor < 0`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/jobs/gauge-refresher.ts` | `run` only |
| create | `test/integration/jobs/gauge-refresher.test.ts` | |

**Follow the pattern in:** `src/jobs/partition-maintenance.ts` (T-032).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
export const gaugeRefresherJob: Job;   // unchanged id/lockKey/interval
export function readGaugeValues(db: Queryable, now: Date): Promise<Record<GaugeName, number>>;
```

**Behavior and rules**
| Gauge | Value |
|-------|-------|
| `failed_events_open` | `countOpenIssues().failedOpen` |
| `failed_event_oldest_age_seconds` | `(now − oldestFailedAt) / 1000`, or 0 when none |
| `pending_refunds_open` | `pendingOpen` |
| `negative_balances` | `SELECT count(*) FROM vendor_balance WHERE balance_minor < 0` |
| `reconciliation_discrepancies` | `discrepancies` of the latest **finished** run, or 0 if none |
| `reconciliation_last_success_timestamp` | the Unix seconds of `finished_at` of the latest finished run with `discrepancies = 0`, or 0 if none |
| `ledger_default_partition_rows` | `countDefaultPartitionRows()` |
- `run` = `readGaugeValues` then `setGauge` for each. A failing query logs and leaves that gauge unchanged.

## Provides
- A working gauge refresher.

## Acceptance criteria
- [ ] With 2 failed issues (the oldest 2 h old), 1 pending, 3 negative balances, a finished clean reconciliation at T and 0 default rows, `readGaugeValues` returns 2, 7200, 1, 3, 0, T (seconds), 0.
- [ ] `run` publishes them (they are visible through T-033's test exporter).

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | values | the seeded state above | the exact values |
| integration | empty DB | fresh database | all 0 |
| integration | dirty reconciliation | the latest finished run has 2 discrepancies, an earlier clean run at T0 | discrepancies 2, last success T0 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
