---
id: T-004
title: Add migration 0002 with the ledger, balance, aggregate and event-bookkeeping tables
milestone: M1
status: todo
depends_on: [T-003]
size: M
---

# T-004: Add migration 0002 with the ledger, balance, aggregate and event-bookkeeping tables

## Context
Each event creates one domain record (payment, refund or payout) and 1–2 append-only ledger
entries. In the same transaction it also updates the materialized vendor and platform balances
and the daily and monthly fee aggregates. `processed_event` makes each event ID count once, and
`event_issue` holds pending and failed events. The big tables are partitioned from day one,
because retrofitting partitioning on billion-row tables is costly. This task is the schema
contract that the repositories in T-007, T-008 and the read queries build on.

## Objective
Migration `0002_ledger-schema.sql` creates the tables, partitions, constraints and indexes below
exactly, and applies and reverts cleanly.

## Scope
**In scope**
- `migrations/0002_ledger-schema.sql` with the DDL below.
- An integration test that checks the schema's behavior.

**Out of scope** (handled elsewhere: do not implement)
- Roles, grants and append-only triggers → T-030 (migration 0003)
- Reconciliation tables → T-031 (migration 0004)
- Creating future ledger partitions on a schedule → T-032
- Any TypeScript repository code → T-007, T-008 and later tasks

## Inputs from dependencies
| From | Module path | Names used |
|------|-------------|------------|
| T-003 | `migrations/0001_*.sql` | tables `platform`, `vendor`, `fee_rule_version`; the SQL migration format (`-- Up Migration` / `-- Down Migration`) |
| T-003 | `test/support/db.ts` | `createTestDatabase()` (applies every migration) |
| T-003 | `src/db/index.ts` | `createPool` (returns `bigint` for `int8`) |

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `migrations/0002_ledger-schema.sql` | |
| create | `test/integration/db/ledger-schema.test.ts` | |

**Follow the pattern in:** `migrations/0001_platform-and-fee-rules.sql` (T-003).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none beyond T-003's | | no |

**Contracts to implement** (exact DDL; column names and types are relied on by later tasks)
```sql
-- Up Migration
-- Conventions: money is bigint minor units; currency is char(3) upper case; IDs are text 1–64
-- (event_id 1–128) matching ^[A-Za-z0-9._:-]+$ (validated in code); timestamps are timestamptz UTC.

CREATE TABLE payment (
  payment_id          text NOT NULL,
  platform_id         text NOT NULL,
  vendor_id           text NOT NULL,
  currency            char(3) NOT NULL,
  gross_minor         bigint NOT NULL CHECK (gross_minor > 0),
  fee_minor           bigint NOT NULL CHECK (fee_minor >= 0 AND fee_minor <= gross_minor),
  refunded_minor      bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND refunded_minor <= gross_minor),
  refunded_fee_minor  bigint NOT NULL DEFAULT 0 CHECK (refunded_fee_minor >= 0 AND refunded_fee_minor <= fee_minor),
  fee_rule_version_id uuid NOT NULL REFERENCES fee_rule_version (id),
  event_id            text NOT NULL,
  occurred_at         timestamptz NOT NULL,
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (payment_id)
) PARTITION BY HASH (payment_id);
-- 16 partitions: payment_p00 … payment_p15 (FOR VALUES WITH (MODULUS 16, REMAINDER n)), created in a DO block

CREATE TABLE refund (
  refund_id          text PRIMARY KEY,
  payment_id         text NOT NULL,
  platform_id        text NOT NULL,
  vendor_id          text NOT NULL,
  currency           char(3) NOT NULL,
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
  fee_reversal_minor bigint NOT NULL CHECK (fee_reversal_minor >= 0),
  event_id           text NOT NULL,
  occurred_at        timestamptz NOT NULL,
  recorded_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_refund_payment ON refund (payment_id);

CREATE TABLE payout (
  payout_id    text PRIMARY KEY,
  platform_id  text NOT NULL,
  vendor_id    text NOT NULL,
  currency     char(3) NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  event_id     text NOT NULL,
  occurred_at  timestamptz NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);

-- PostgreSQL 16 doesn't allow identity columns on partitioned tables (added in 17), so the id comes from a sequence.
CREATE SEQUENCE ledger_entry_id_seq AS bigint;
CREATE TABLE ledger_entry (
  id                  bigint NOT NULL DEFAULT nextval('ledger_entry_id_seq'),
  account_kind        text NOT NULL CHECK (account_kind IN ('vendor', 'platform_fee')),
  platform_id         text NOT NULL,
  vendor_id           text NOT NULL,   -- for platform_fee: the vendor whose transaction produced the fee
  currency            char(3) NOT NULL,
  entry_type          text NOT NULL CHECK (entry_type IN ('payment', 'refund', 'payout')),
  amount_minor        bigint NOT NULL, -- signed effect on THIS account's balance
  gross_minor         bigint NOT NULL, -- signed, vendor view: payment +gross, refund −refund, payout −amount
  fee_minor           bigint NOT NULL, -- signed: payment +fee, refund −reversal, payout 0
  net_minor           bigint NOT NULL, -- signed: gross − fee
  balance_after_minor bigint NOT NULL, -- this account's balance right after this entry, in application order
  event_id            text NOT NULL,
  payment_id          text,
  refund_id           text,
  payout_id           text,
  occurred_at         timestamptz NOT NULL,
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
ALTER SEQUENCE ledger_entry_id_seq OWNED BY ledger_entry.id;
-- Monthly partitions ledger_entry_yYYYYmMM, FOR VALUES FROM ('YYYY-MM-01 00:00+00') TO (first of next month),
-- for every month from 2024-01 through date_trunc('month', now() AT TIME ZONE 'UTC') + 3 months, created in a DO block.
CREATE TABLE ledger_entry_default PARTITION OF ledger_entry DEFAULT;

CREATE INDEX ix_ledger_vendor_hist ON ledger_entry (platform_id, vendor_id, occurred_at DESC, id DESC)
  INCLUDE (currency, entry_type, amount_minor) WHERE account_kind = 'vendor';
CREATE INDEX ix_ledger_platform_asof ON ledger_entry (platform_id, currency, occurred_at)
  INCLUDE (amount_minor) WHERE account_kind = 'platform_fee';
CREATE INDEX ix_ledger_recorded ON ledger_entry (recorded_at);
CREATE INDEX ix_ledger_event ON ledger_entry (event_id);

CREATE TABLE vendor_balance (
  platform_id      text NOT NULL,
  vendor_id        text NOT NULL,
  currency         char(3) NOT NULL,
  balance_minor    bigint NOT NULL DEFAULT 0,  -- may be negative (FR-11)
  last_entry_id    bigint NOT NULL,
  last_applied_at  timestamptz NOT NULL,
  last_occurred_at timestamptz NOT NULL,
  negative_since   timestamptz,                -- set when the balance goes below 0, cleared when ≥ 0
  PRIMARY KEY (platform_id, vendor_id, currency),
  FOREIGN KEY (platform_id, vendor_id) REFERENCES vendor (platform_id, vendor_id)
);
CREATE INDEX ix_vbal_platform_sorted ON vendor_balance (platform_id, currency, balance_minor DESC, vendor_id);
CREATE INDEX ix_vbal_negative ON vendor_balance (negative_since) WHERE balance_minor < 0;

CREATE TABLE platform_fee_balance (
  platform_id      text NOT NULL REFERENCES platform (platform_id),
  currency         char(3) NOT NULL,
  balance_minor    bigint NOT NULL DEFAULT 0,
  last_entry_id    bigint NOT NULL,
  last_applied_at  timestamptz NOT NULL,
  last_occurred_at timestamptz NOT NULL,
  PRIMARY KEY (platform_id, currency)
);

CREATE TABLE fee_daily (
  platform_id text NOT NULL,
  currency    char(3) NOT NULL,
  day         date NOT NULL,                 -- UTC day of the entry's occurred_at
  vendor_id   text NOT NULL,
  fee_minor   bigint NOT NULL DEFAULT 0,     -- net of refund reversals
  PRIMARY KEY (platform_id, currency, day, vendor_id) INCLUDE (fee_minor)
);
CREATE TABLE fee_monthly (
  platform_id text NOT NULL,
  currency    char(3) NOT NULL,
  month       date NOT NULL,                 -- first UTC day of the month
  vendor_id   text NOT NULL,
  fee_minor   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (platform_id, currency, month, vendor_id) INCLUDE (fee_minor)
);

CREATE TABLE processed_event (
  event_id    text NOT NULL,
  event_type  text NOT NULL CHECK (event_type IN ('payment', 'refund', 'payout', 'unknown')),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id)
) PARTITION BY HASH (event_id);
-- 16 partitions processed_event_p00 … processed_event_p15, created in a DO block

CREATE TABLE event_issue (
  event_id          text PRIMARY KEY,
  event_type        text NOT NULL CHECK (event_type IN ('payment', 'refund', 'payout', 'unknown')),
  status            text NOT NULL CHECK (status IN ('pending', 'failed', 'resolved')),
  reason            text NOT NULL CHECK (reason IN ('invalid_data', 'unknown_platform', 'no_fee_rule',
                      'unknown_payment', 'exceeds_refundable_amount', 'currency_mismatch',
                      'duplicate_payment_id', 'duplicate_refund_id', 'duplicate_payout_id')),
  detail            text CHECK (char_length(detail) <= 1000),
  payload           jsonb NOT NULL,            -- the canonical candidate object (or raw string) needed for reprocessing
  platform_id       text,
  payment_id        text,                      -- pending refunds wait on this
  first_received_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at   timestamptz NOT NULL DEFAULT now(),
  attempts          integer NOT NULL DEFAULT 1,
  retry_until       timestamptz,               -- pending only: first_received_at + 24 h
  resolved_at       timestamptz,
  resolved_by       text                       -- 'system' or the operator sub
);
CREATE INDEX ix_issue_status_age ON event_issue (status, first_received_at, event_id);
CREATE INDEX ix_issue_pending_payment ON event_issue (payment_id) WHERE status = 'pending';

-- Down Migration
DROP TABLE event_issue;
DROP TABLE processed_event;
DROP TABLE fee_monthly;
DROP TABLE fee_daily;
DROP TABLE platform_fee_balance;
DROP TABLE vendor_balance;
DROP TABLE ledger_entry;
DROP TABLE payout;
DROP TABLE refund;
DROP TABLE payment;
```

**Behavior and rules**
- Build the partition DDL with `format()` in `DO $$ … $$` blocks so partition names are exact
  (`payment_p00` … `payment_p15`, `processed_event_p00` …, `ledger_entry_y2024m01` …).
- Ledger partition bounds are UTC month starts (`'2026-11-01 00:00:00+00'`). Rows outside every
  monthly partition land in `ledger_entry_default`, which T-032 monitors.
- The upper bound "now + 3 months" is evaluated when the migration runs. T-032 keeps creating
  partitions ahead after that.

## Provides
- All tables, columns, constraints, sequences and indexes above, under these exact names.
- `ledger_entry_id_seq`, which T-007 uses to reserve an entry ID before updating a balance row.
- The partition naming scheme `ledger_entry_yYYYYmMM` and `ledger_entry_default` (T-032).

## Acceptance criteria
- [ ] `npm run migrate` then `npm run migrate:down` (twice, so 0002 and 0001 are reverted) leaves no tables.
- [ ] `payment` and `processed_event` each have 16 hash partitions.
- [ ] `ledger_entry` has a partition for every month from 2024-01 through the current month + 3, plus `ledger_entry_default`.
- [ ] A ledger row with `occurred_at = '2020-01-01Z'` lands in `ledger_entry_default`. One for the current month lands in that month's partition.
- [ ] The check constraints reject a `payment` with `fee_minor > gross_minor` and an `event_issue` with an unknown `reason`.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | partitions | query `pg_inherits` for `payment`, `processed_event`, `ledger_entry` | 16, 16, and (months 2024-01 → now+3) + 1 |
| integration | routing | insert ledger rows for 2020-01-01 and now | `tableoid::regclass` = `ledger_entry_default` and `ledger_entry_y<current>` |
| integration | identity | two ledger inserts without `id` | ids from `ledger_entry_id_seq`, increasing |
| integration | payment checks | `fee_minor > gross_minor`, `gross_minor = 0`, `refunded_minor > gross_minor` | `23514` each |
| integration | FK | `vendor_balance` for a vendor that doesn't exist | `23503` |
| integration | issue checks | `reason = 'other'`, `status = 'done'`, `detail` of 1,001 chars | `23514` each |
| integration | processed_event PK | the same `event_id` twice | `23505` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
