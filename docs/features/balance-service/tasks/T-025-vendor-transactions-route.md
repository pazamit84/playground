---
id: T-025
title: Implement GET /v1/platforms/{platformId}/vendors/{vendorId}/transactions with filters and keyset pagination
milestone: M3
status: todo
depends_on: [T-004, T-012]
size: M
---

# T-025: Implement GET /v1/platforms/{platformId}/vendors/{vendorId}/transactions with filters and keyset pagination

## Context
Vendor admins (and platform admins for any vendor on their platform) read a paginated transaction
history. It can be filtered by date range, type and currency, and each entry shows gross, fee,
net, the running balance and its source IDs (FR-18, FR-19, US-2). The history is read from the
vendor-side `ledger_entry` rows through the index `ix_ledger_vendor_hist` with keyset pagination.
It must meet p95 ≤ 300 ms at 200 read requests/s (NFR-2).

## Objective
The route returns the vendor's ledger entries, newest first, filtered and paginated as below.

## Scope
**In scope**
- `src/ledger/read/transaction-queries.ts` (new).
- The handler body in `src/api/routes/list-vendor-transactions.ts`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- Platform fee entries (they are not part of a vendor's history)
- `as_of` balances → T-040

## Inputs from dependencies
- T-011: `src/api/contracts/list-vendor-transactions.ts`: params `{ platformId, vendorId }`, query
  `{ from?: RFC 3339, to?: RFC 3339, type?: 'payment'|'refund'|'payout', currency?: ISO, limit (1–100, default 50), cursor? }`.
  200 `{ data: [{ id, type, currency, gross, fee, net, balance_after, occurred_at, recorded_at, event_id, payment_id, refund_id, payout_id }], next_cursor }`.
  Roles: vendor_admin, platform_admin, operator. Tenant: platform_vendor.
- T-004: `ledger_entry` (columns `id, account_kind, platform_id, vendor_id, currency, entry_type, amount_minor, gross_minor, fee_minor, net_minor, balance_after_minor, event_id, payment_id, refund_id, payout_id, occurred_at, recorded_at`),
  partitioned monthly by `occurred_at`. Index
  `ix_ledger_vendor_hist (platform_id, vendor_id, occurred_at DESC, id DESC) INCLUDE (currency, entry_type, amount_minor) WHERE account_kind='vendor'`.
- T-016: `vendorExists(db, platformId, vendorId)` (`src/ledger/read/vendor-balance-queries.ts`), if
  merged. Otherwise write the same one-line existence query locally in your query file. **Don't
  edit T-016's file.**
- T-012: `encodeCursor`, `decodeCursor`, `createTestApi`, `bearer`. T-002: `fromMinor`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/read/transaction-queries.ts` | |
| modify | `src/api/routes/list-vendor-transactions.ts` | the handler body |
| create | `test/integration/api/vendor-transactions.test.ts` | |

**Follow the pattern in:** `src/ledger/read/vendor-balance-queries.ts` (T-016).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
export interface TransactionRow {
  id: bigint; entryType: 'payment' | 'refund' | 'payout'; currency: string;
  grossMinor: bigint; feeMinor: bigint; netMinor: bigint; balanceAfterMinor: bigint;
  occurredAt: Date; recordedAt: Date; eventId: string;
  paymentId: string | null; refundId: string | null; payoutId: string | null;
}
export interface TransactionKey { occurredAt: Date; id: bigint }
export function listVendorTransactions(db: Queryable, f: {
  platformId: string; vendorId: string; from: Date | null; to: Date | null;
  type: 'payment' | 'refund' | 'payout' | null; currency: string | null;
}, page: PageRequest<TransactionKey>): Promise<Page<TransactionRow, TransactionKey>>;
```
```http
GET /v1/platforms/P1/vendors/V1/transactions?type=refund&from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z&limit=100
→ 200 { "data": [ { "id": "123456", "type": "refund", "currency": "USD", "gross": "-50.00", "fee": "-5.15",
        "net": "-44.85", "balance_after": "44.85", "occurred_at": "2026-11-20T09:00:00.000Z",
        "recorded_at": "2026-11-20T09:00:01.000Z", "event_id": "evt_…", "payment_id": "PAY-1",
        "refund_id": "RF-1", "payout_id": null } ], "next_cursor": null }
```

**Behavior and rules**
- SQL: `WHERE account_kind='vendor' AND platform_id=$1 AND vendor_id=$2 [AND occurred_at >= $from] [AND occurred_at < $to] [AND entry_type=$t] [AND currency=$c] [AND (occurred_at, id) < ($k_t, $k_id)] ORDER BY occurred_at DESC, id DESC LIMIT limit+1`.
  The date range lets Postgres prune partitions.
- `from` is inclusive, `to` exclusive. `from > to` → 400 `invalid_request` ("from must be before to").
- The cursor key is `{ t: occurredAt ISO, id: id as string }`, bound to the filters
  `{ from, to, type, currency }`.
- `id` is serialized as a string. Amounts use `fromMinor`.
- Unknown vendor: platform_admin or operator → 404 `not_found`. vendor_admin → 200 with empty
  `data` (the same rule as the balances route).

## Provides
- `listVendorTransactions`, `TransactionRow`, `TransactionKey`, and a working route.

## Acceptance criteria
- [ ] AC-20: V1 has 250 transactions, including November refunds. `type=refund`, November range, `limit 100` → only November refunds, paginated, each with gross, fee, net and source IDs.
- [ ] Pages contain no duplicates or gaps when 250 entries share identical `occurred_at` values (ties broken by `id`).
- [ ] AC-19: a vendor with no entries → 200 `data: []`.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-20 | seed 250 ledger rows: payments, refunds, payouts across Oct–Dec (direct inserts) | only Nov refunds, pages of 100, `next_cursor` null on the last page |
| integration | ties | 150 rows with the same `occurred_at`, `limit 100` | 100 + 50, all distinct |
| integration | currency filter | USD and EUR rows | only the requested currency |
| integration | from > to | `from` after `to` | 400 |
| integration | cursor + filter change | page 1 with `type=refund`, page 2 with `type=payment` | 400 `invalid_cursor` |
| integration | AC-19 | an existing vendor without rows | `[]` |
| integration | 404 | platform_admin, unknown vendor | 404 |
| integration | values | the AC-5 refund entry | gross `-50.00`, fee `-5.15`, net `-44.85` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
