---
id: T-007
title: Implement the ledger write repositories (postings with balance update, fee aggregates, idempotency marker, vendor upsert, payment lock)
milestone: M1
status: todo
depends_on: [T-004]
size: M
---

# T-007: Implement the ledger write repositories (postings with balance update, fee aggregates, idempotency marker, vendor upsert, payment lock)

## Context
Every balance change is one append-only `ledger_entry` row plus an additive update of the matching
materialized balance row, in the same transaction. Fees are also added to `fee_daily` and
`fee_monthly` for fast reports. These primitives are generic signed deltas, so payments (T-009),
refunds (T-019) and payouts (T-020) all use the same functions without editing this file.

## Objective
`postToLedger`, `applyFeeAggregates`, `insertProcessedEvent`, `ensureVendor` and `lockPayment`
work inside a transaction and keep `balance_after_minor` and the balance rows exactly consistent.

## Scope
**In scope**
- `src/ledger/ledger-repository.ts`, `src/ledger/aggregate-repository.ts`,
  `src/ledger/processed-event-repository.ts`, `src/ledger/vendor-repository.ts`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- `event_issue` access → T-008
- `payment`, `refund`, `payout` row access → T-009, T-019, T-020
- Deciding what to post for each event type → T-009, T-019, T-020
- `src/ledger/index.ts` → T-009

## Inputs from dependencies
- T-004 tables (exact columns in `migrations/0002_ledger-schema.sql`): `ledger_entry` (with
  sequence `ledger_entry_id_seq`), `vendor_balance` (PK `(platform_id, vendor_id, currency)`, FK to
  `vendor`, `balance_minor`, `last_entry_id`, `last_applied_at`, `last_occurred_at`,
  `negative_since`), `platform_fee_balance` (PK `(platform_id, currency)`, same `last_*` columns,
  no `negative_since`), `fee_daily (platform_id, currency, day, vendor_id, fee_minor)`,
  `fee_monthly (… month …)`, `processed_event (event_id, event_type, received_at)`, and `vendor`
  from 0001.
- T-003: `Tx` from `src/db/index.ts` (`int8` arrives as `bigint`), `createTestDatabase()`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/ledger-repository.ts` | `postToLedger`, `lockPayment` |
| create | `src/ledger/aggregate-repository.ts` | `applyFeeAggregates` |
| create | `src/ledger/processed-event-repository.ts` | `insertProcessedEvent` |
| create | `src/ledger/vendor-repository.ts` | `ensureVendor` |
| create | `test/integration/ledger/ledger-repository.test.ts` | |
| create | `test/integration/ledger/aggregate-repository.test.ts` | |

**Follow the pattern in:** `src/platforms/platform-repository.ts` (T-005) if merged, otherwise
`src/db/transaction.ts` (T-003): plain functions, `Tx` first, parameterized SQL.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `pg@^8.23.1` | queries | no (already present) |

**Contracts to implement** (do not change)
```ts
// src/ledger/ledger-repository.ts
export type AccountKind = 'vendor' | 'platform_fee';
export type EntryType = 'payment' | 'refund' | 'payout';
export interface LedgerPosting {
  accountKind: AccountKind;
  platformId: string; vendorId: string; currency: string;
  entryType: EntryType;
  amountMinor: bigint;                          // signed effect on THIS account's balance
  grossMinor: bigint; feeMinor: bigint; netMinor: bigint; // signed, vendor view
  eventId: string; paymentId: string | null; refundId: string | null; payoutId: string | null;
  occurredAt: Date;
}
export function postToLedger(tx: Tx, posting: LedgerPosting, appliedAt: Date):
  Promise<{ entryId: bigint; balanceAfterMinor: bigint }>;
export function lockPayment(tx: Tx, paymentId: string): Promise<void>;
// SELECT pg_advisory_xact_lock(hashtext('payment:' || $1))  (one-key lock space)

// src/ledger/aggregate-repository.ts
export function applyFeeAggregates(tx: Tx, a: {
  platformId: string; vendorId: string; currency: string; occurredAt: Date; deltaMinor: bigint;
}): Promise<void>;

// src/ledger/processed-event-repository.ts
export function insertProcessedEvent(tx: Tx, e: {
  eventId: string; eventType: 'payment' | 'refund' | 'payout' | 'unknown'; receivedAt: Date;
}): Promise<boolean>;                           // true = inserted; false = already seen (ON CONFLICT DO NOTHING)

// src/ledger/vendor-repository.ts
export function ensureVendor(tx: Tx, platformId: string, vendorId: string, firstEventId: string | null): Promise<void>;
// INSERT INTO vendor … ON CONFLICT DO NOTHING (FR-27 auto-registration)
```

**Behavior and rules**
- **postToLedger** in exactly this order:
  1. `SELECT nextval('ledger_entry_id_seq')` → `entryId`.
  2. Upsert the account's balance row with an **additive** update, and return the new balance:
     - vendor:
       `INSERT INTO vendor_balance (platform_id, vendor_id, currency, balance_minor, last_entry_id, last_applied_at, last_occurred_at, negative_since)
        VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $4 < 0 THEN $6 END)
        ON CONFLICT (platform_id, vendor_id, currency) DO UPDATE SET
          balance_minor = vendor_balance.balance_minor + EXCLUDED.balance_minor,
          last_entry_id = EXCLUDED.last_entry_id,
          last_applied_at = EXCLUDED.last_applied_at,
          last_occurred_at = GREATEST(vendor_balance.last_occurred_at, EXCLUDED.last_occurred_at),
          negative_since = CASE WHEN vendor_balance.balance_minor + EXCLUDED.balance_minor < 0
                                THEN COALESCE(vendor_balance.negative_since, EXCLUDED.last_applied_at) END
        RETURNING balance_minor`
     - platform_fee: the same on `platform_fee_balance` (PK `(platform_id, currency)`), without
       `negative_since`.
  3. Insert the `ledger_entry` with `id = entryId`, every posting field, and
     `balance_after_minor` = the returned balance. `recorded_at` uses the DB default `now()`.
- The upsert takes the balance row lock, so concurrent postings to the same account serialize
  and `balance_after_minor` follows application order. **Callers post vendor entries before the
  platform_fee entry**, so the hottest row (a platform's fee balance) is locked last.
- `negative_since` is set the first time a vendor balance goes below 0 and cleared (NULL) when it
  is ≥ 0 again (FR-11 flag).
- **applyFeeAggregates:** add `deltaMinor` (which can be negative) to
  `fee_daily(platform_id, currency, (occurred_at AT TIME ZONE 'UTC')::date, vendor_id)` and to
  `fee_monthly(…, date_trunc('month', occurred_at AT TIME ZONE 'UTC')::date, …)`, each with
  `INSERT … ON CONFLICT DO UPDATE SET fee_minor = <table>.fee_minor + EXCLUDED.fee_minor`. Both
  statements run every time, even when `deltaMinor = 0n`, so the vendor appears in the report.
- **insertProcessedEvent:** `INSERT … ON CONFLICT (event_id) DO NOTHING`. Return
  `rowCount === 1`. A concurrent transaction inserting the same ID blocks until the first commits
  or rolls back. That is the intended idempotency behavior.
- No function opens its own transaction. They all run inside the caller's `Tx`.

## Provides
- The four modules above with exactly these exports. T-009, T-019 and T-020 import them by path
  (`src/ledger/ledger-repository.ts`, etc.).
- The ordering rule: vendor postings first, `applyFeeAggregates`, platform_fee posting last.

## Acceptance criteria
- [ ] Posting +8970 then −8000 then −8970 to V1/USD gives `balance_after_minor` 8970, 970, −8000, a `vendor_balance` of −8000 with `negative_since` set, and `last_entry_id` = the third entry's ID.
- [ ] A later +9000 posting clears `negative_since`.
- [ ] Fee aggregates for a payment on 2026-11-30T23:59Z and a reversal on 2026-12-01T00:01Z land in different `fee_daily` days and different `fee_monthly` months.
- [ ] 50 concurrent `postToLedger` calls of +1 on the same account give a final balance of 50, and the `balance_after_minor` values are exactly 1…50.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | first posting | vendor +8970 USD | balance row 8970, entry `balance_after 8970`, `last_entry_id = entryId` |
| integration | negative flag | +8970, −8000, −8970 | −8000, `negative_since` = appliedAt of the 3rd posting |
| integration | flag kept | another −100 while negative | `negative_since` unchanged |
| integration | flag cleared | +9000 | balance 900, `negative_since NULL` |
| integration | platform_fee | +1030 then −515 for P1/USD | `platform_fee_balance` 515, entries 1030 then 515 |
| integration | currencies apart | V1 USD +8970, V1 EUR +4475 | two balance rows |
| integration | concurrency | 50 parallel transactions each posting +1 | final 50, `balance_after` set {1..50} |
| integration | last_occurred_at | postings with occurred 10:00 then 09:00 | `last_occurred_at` stays 10:00 |
| integration | aggregates | +1030 at 2026-11-30T23:59Z, −515 at 2026-12-01T00:01Z | `fee_daily` 11-30: 1030, 12-01: −515. `fee_monthly` 2026-11: 1030, 2026-12: −515 |
| integration | idempotency marker | insert E1 twice | `true`, then `false` |
| integration | vendor upsert | `ensureVendor` twice | one row, the `first_event_id` of the first call |
| integration | payment lock | two transactions `lockPayment('PAY-1')` | the second waits until the first commits |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
