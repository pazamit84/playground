---
id: T-032
title: Implement the PartitionMaintenance job (create ledger partitions 3 months ahead, report default-partition rows)
milestone: M4
status: todo
depends_on: [T-004, T-017]
size: S
---

# T-032: Implement the PartitionMaintenance job (create ledger partitions 3 months ahead, report default-partition rows)

## Context
`ledger_entry` is range-partitioned by month on `occurred_at`. Migration 0002 created partitions
up to 3 months after it ran. This job keeps creating them ahead, so new entries never land in
`ledger_entry_default`. Rows in the default partition mean a gap, and they also block creating
that month's partition later. The job reports them so an alert can fire.

## Objective
`partitionMaintenanceJob.run` makes sure partitions exist for the current month through 3 months
ahead, and records the default-partition row count.

## Scope
**In scope**
- `src/jobs/partition-maintenance.ts`: replace the stub's `run` (keeping the export, ID, lock key
  and interval), plus an exported helper for the count.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- The `ledger_default_partition_rows` gauge → T-034 (it calls `countDefaultPartitionRows`)
- Dropping partitions older than 7 years: out of scope (archive export is not designed)

## Inputs from dependencies
- T-017: the stub `partitionMaintenanceJob: Job = { id: 'partition-maintenance', lockKey: 3, intervalMs: 3_600_000, run }`; `JobContext`; `runJobOnce`.
- T-004: the partition naming `ledger_entry_yYYYYmMM` (e.g. `ledger_entry_y2027m02`), bounds
  `FROM ('YYYY-MM-01 00:00:00+00') TO (first of next month)`, and the default partition `ledger_entry_default`.
- T-003: `createTestDatabase()`. T-001: `createTestClock`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/jobs/partition-maintenance.ts` | `run`, plus `countDefaultPartitionRows` |
| create | `test/integration/jobs/partition-maintenance.test.ts` | |

**Follow the pattern in:** the partition DO block in `migrations/0002_ledger-schema.sql` (T-004).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
export const partitionMaintenanceJob: Job;   // unchanged id/lockKey/interval
export const PARTITION_MONTHS_AHEAD = 3;
export function partitionName(monthStartUtc: Date): string;     // 2027-02-01 → 'ledger_entry_y2027m02'
export function countDefaultPartitionRows(db: Queryable): Promise<number>;
```

**Behavior and rules**
- For each month from the current UTC month through +3:
  `CREATE TABLE IF NOT EXISTS <name> PARTITION OF ledger_entry FOR VALUES FROM ('<start>') TO ('<next>')`.
  Build identifiers with `format('%I')` in SQL, or with a strict regex check in TS. Never
  interpolate unchecked strings.
- If the creation fails because `ledger_entry_default` holds rows in that range (Postgres error
  `23514`), log an **error** naming the month and continue with the next month.
- After creating, `countDefaultPartitionRows` (`SELECT count(*) FROM ledger_entry_default`). If > 0, log a warning with the count.
- The job is idempotent: running it again changes nothing.

## Provides
- `partitionName`, `countDefaultPartitionRows`, `PARTITION_MONTHS_AHEAD`, and the working job.

## Acceptance criteria
- [ ] With the clock at 2027-06-15, a run creates (if missing) `ledger_entry_y2027m06` … `ledger_entry_y2027m09`.
- [ ] A second run is a no-op.
- [ ] Rows in the default partition for a future month → that month is skipped with an error log, the other months are created, and `countDefaultPartitionRows` returns the count.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | ahead | clock 2027-06-15 | 4 partitions exist with the correct bounds |
| integration | idempotent | run twice | no error, same partitions |
| integration | blocked month | insert a 2027-08 row while no 2027-08 partition exists (it lands in default), run | 2027-08 skipped (error logged), 06, 07, 09 created, count = 1 |
| unit | names | 2027-02-01, 2030-12-01 | `ledger_entry_y2027m02`, `ledger_entry_y2030m12` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
