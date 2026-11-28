---
id: T-030
title: Add migration 0003 with the application DB role, restricted grants and append-only triggers
milestone: M4
status: todo
depends_on: [T-019, T-020, T-021]
size: M
---

# T-030: Add migration 0003 with the application DB role, restricted grants and append-only triggers

## Context
Transactions and fee-rule versions are append-only and kept for 7 years (NFR-9). The database
enforces this in two ways. The application role `balance_app` has no `UPDATE`/`DELETE` on
append-only tables, except a column-level `UPDATE` on `payment.refunded_*`. As defence in depth,
triggers raise an exception on any update or delete, even for the table owner. Migrations run as
`balance_migrator`, which owns the tables.

## Objective
Migration `0003_roles-and-append-only.sql` creates the roles, grants and triggers, and the whole
event flow still works when connected as `balance_app`.

## Scope
**In scope**
- `migrations/0003_roles-and-append-only.sql`.
- `docs/runbooks/database-roles.md`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- Grants on the reconciliation tables → T-031 (migration 0004 adds them)
- Setting role passwords and Secrets Manager wiring: operations, outside the repository
- Partition retention (detach and drop): out of scope (archive export is not designed)

## Inputs from dependencies
- T-003 and T-004: the tables `platform`, `vendor`, `fee_rule_version`, `payment` (hash
  partitioned), `refund`, `payout`, `ledger_entry` (range partitioned, sequence `ledger_entry_id_seq`),
  `vendor_balance`, `platform_fee_balance`, `fee_daily`, `fee_monthly`, `processed_event` (hash
  partitioned), `event_issue`. Migration numbering: this task owns `0003`.
- T-009, T-019, T-020, T-021 (all dependencies, direct or via T-009): the processor applies payments, refunds and payouts, and
  reprocesses. The tests run all of them as `balance_app`. Helpers are in `test/support/ledger.ts`.
- T-003: `createTestDatabase()` (connects as the container superuser), `createPool`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `migrations/0003_roles-and-append-only.sql` | |
| create | `docs/runbooks/database-roles.md` | |
| create | `test/integration/db/append-only.test.ts` | |

**Follow the pattern in:** `migrations/0002_ledger-schema.sql` (T-004).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```sql
-- Up Migration
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'balance_app') THEN CREATE ROLE balance_app LOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'balance_migrator') THEN CREATE ROLE balance_migrator LOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO balance_app;

-- append-only: read + insert only
GRANT SELECT, INSERT ON ledger_entry, fee_rule_version, refund, payout, processed_event TO balance_app;
GRANT SELECT, INSERT ON payment TO balance_app;
GRANT UPDATE (refunded_minor, refunded_fee_minor) ON payment TO balance_app;
-- mutable tables
GRANT SELECT, INSERT, UPDATE ON vendor, vendor_balance, platform_fee_balance, fee_daily, fee_monthly, event_issue TO balance_app;
GRANT SELECT, INSERT ON platform TO balance_app;
GRANT USAGE ON SEQUENCE ledger_entry_id_seq TO balance_app;
-- (grants on partitions are not needed: access goes through the partitioned parent)

CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME USING ERRCODE = 'P0001'; END $$;

CREATE FUNCTION guard_payment_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.payment_id, NEW.platform_id, NEW.vendor_id, NEW.currency, NEW.gross_minor, NEW.fee_minor,
      NEW.fee_rule_version_id, NEW.event_id, NEW.occurred_at, NEW.recorded_at)
     IS DISTINCT FROM
     (OLD.payment_id, OLD.platform_id, OLD.vendor_id, OLD.currency, OLD.gross_minor, OLD.fee_minor,
      OLD.fee_rule_version_id, OLD.event_id, OLD.occurred_at, OLD.recorded_at)
  THEN RAISE EXCEPTION 'payment is append-only except refunded_* columns' USING ERRCODE = 'P0001'; END IF;
  RETURN NEW;
END $$;

-- BEFORE UPDATE OR DELETE ... FOR EACH ROW EXECUTE FUNCTION forbid_mutation()
--   on ledger_entry, fee_rule_version, refund, payout, processed_event
-- BEFORE DELETE ... forbid_mutation() and BEFORE UPDATE ... guard_payment_update() on payment
-- BEFORE TRUNCATE ... FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation() on the same six tables

-- Down Migration
-- drop the triggers and both functions, then REVOKE everything granted above from balance_app.
-- The roles are cluster-wide and are not dropped (other databases may use them).
```

**Behavior and rules**
- Row-level `BEFORE` triggers on the partitioned parents (`ledger_entry`, `payment`,
  `processed_event`) are supported in PostgreSQL 13+ and apply to every partition, including
  partitions created later by T-032.
- `balance_app` never gets `DELETE`, `TRUNCATE` or DDL rights.
- **Runbook** (`docs/runbooks/database-roles.md`): which role connects for what (the api and
  worker use `balance_app`, migrations use `balance_migrator` as the table owner), how passwords
  are set (`ALTER ROLE … PASSWORD` by an admin, stored in Secrets Manager), that
  `DATABASE_URL` for the app must use `balance_app`, and how append-only is enforced. Correcting a
  bad entry means a compensating event, never an edit.
- **Tests run as `balance_app`:** create a pool with `options: '-c role=balance_app'` on the test
  database (the superuser may assume any role).

## Provides
- The roles `balance_app` and `balance_migrator`, the grants, and the triggers. T-031 adds grants
  for its tables in 0004.

## Acceptance criteria
- [ ] As `balance_app`, the full flow works: register a platform and rule, payment, refund (pending, then applied), payout, failed event plus reprocess.
- [ ] As `balance_app`, `UPDATE ledger_entry …`, `DELETE FROM refund …` and `UPDATE payment SET gross_minor = …` are denied (`42501`).
- [ ] As the superuser (the owner), `UPDATE ledger_entry …`, `DELETE FROM fee_rule_version …` and `TRUNCATE payout` raise `table … is append-only`.
- [ ] As the owner, `UPDATE payment SET refunded_minor = refunded_minor` succeeds, and `UPDATE payment SET fee_minor = 0` raises.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | flow as app | processor on a `balance_app` pool: AC-1, AC-5, AC-7, AC-10, AC-12 + reprocess (with a rule created via `createRuleVersion` on the same pool) | all succeed, balances as expected |
| integration | grants | the denied statements above as `balance_app` | `42501` |
| integration | triggers | the owner statements above | `P0001` with the message |
| integration | payment guard | refunded update vs fee update as owner | ok / `P0001` |
| integration | new partition | create a new ledger partition, insert, then update as owner | `P0001` (the trigger applies) |
| integration | idempotent roles | run the up migration's DO block twice | no error |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
