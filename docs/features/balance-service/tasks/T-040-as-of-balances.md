---
id: T-040
title: Support as_of on the vendor and platform balance routes (balances as of a past timestamp)
milestone: M5
status: todo
depends_on: [T-016, T-027]
size: M
---

# T-040: Support as_of on the vendor and platform balance routes (balances as of a past timestamp)

## Context
Vendor and platform admins can read balances as of a past timestamp, to reconcile at month end
(FR-25, US-9, Should priority, the "Next" release). The balance as of `t` is the sum of the
ledger entries with `occurred_at ≤ t`. This uses event time, not recording time (the
architecture's OQ-6 default), so a late event can change a past balance. The sums are index-only
scans of `ix_ledger_vendor_hist` and `ix_ledger_platform_asof`. Both routes currently reject
`as_of` with 400, and this task implements it.

## Objective
`?as_of=…` on both balance routes returns the ledger-derived balances at that time. AC-22 passes.

## Scope
**In scope**
- `src/ledger/read/as-of-queries.ts` (new).
- `src/api/routes/get-vendor-balances.ts` and `src/api/routes/get-platform-balances.ts`: replace
  the "as_of is not supported yet" branch.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- Monthly balance snapshots for very large vendors (R-A4: only if measured p95 > 300 ms, which
  would be a new task)

## Inputs from dependencies
- T-016: `src/api/routes/get-vendor-balances.ts` with the current-balance path and the 404 /
  empty rules, plus `getVendorBalances`, `vendorExists` (`src/ledger/read/vendor-balance-queries.ts`).
- T-027: `src/api/routes/get-platform-balances.ts` with the current-balance path and the 404 rule.
- T-011: both response shapes: `{ …, as_of: string|null, balances: [{ currency, amount, last_applied_at|null, last_occurred_at|null }] }`.
  The query is `{ as_of?: RFC 3339 }`.
- T-004: `ledger_entry` with `ix_ledger_vendor_hist (platform_id, vendor_id, occurred_at DESC, id DESC) INCLUDE (currency, entry_type, amount_minor) WHERE account_kind='vendor'`
  and `ix_ledger_platform_asof (platform_id, currency, occurred_at) INCLUDE (amount_minor) WHERE account_kind='platform_fee'`.
- T-002: `fromMinor`. T-012: `createTestApi`, `bearer`, `TestClock`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/read/as-of-queries.ts` | |
| modify | `src/api/routes/get-vendor-balances.ts` | the `as_of` branch only |
| modify | `src/api/routes/get-platform-balances.ts` | the `as_of` branch only |
| create | `test/integration/api/as-of-balances.test.ts` | |

**Follow the pattern in:** `src/ledger/read/vendor-balance-queries.ts` (T-016).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
export interface AsOfBalanceRow { currency: string; balanceMinor: bigint }
export function getVendorBalancesAsOf(db: Queryable, platformId: string, vendorId: string, asOf: Date): Promise<AsOfBalanceRow[]>;
// SELECT currency, SUM(amount_minor) FROM ledger_entry WHERE account_kind='vendor' AND platform_id=$1 AND vendor_id=$2 AND occurred_at <= $3 GROUP BY currency ORDER BY currency
export function getPlatformFeeBalancesAsOf(db: Queryable, platformId: string, asOf: Date): Promise<AsOfBalanceRow[]>;
// … account_kind='platform_fee' AND platform_id=$1 AND occurred_at <= $2 GROUP BY currency
```
```http
GET /v1/platforms/P1/vendors/V1/balances?as_of=2026-11-10T23:59:00Z
→ 200 { "platform_id": "P1", "vendor_id": "V1", "as_of": "2026-11-10T23:59:00.000Z",
        "balances": [ { "currency": "USD", "amount": "89.70", "last_applied_at": null, "last_occurred_at": null } ] }
```

**Behavior and rules**
- `as_of > now` → 400 `invalid_request` ("as_of must not be in the future").
- With `as_of`: amounts come from the ledger sum (the `numeric` result → `BigInt(value)`), the
  `last_*` fields are `null`, and `as_of` is echoed as ISO. Currencies with no entries up to then
  are omitted.
- The 404 and empty-result rules are exactly the same as without `as_of`, for both routes.
- Without `as_of`, behavior is unchanged.

## Provides
- `getVendorBalancesAsOf`, `getPlatformFeeBalancesAsOf`, and `as_of` support on both routes.

## Acceptance criteria
- [ ] AC-22: V1's balance was 89.70 at 2026-11-10 (payment on 11-05) and is 9.70 now (payout of 80.00 on 11-20). `as_of=2026-11-10T23:59Z` returns 89.70 USD.
- [ ] The platform fee balance as of a date before a refund equals the fee before that refund's reversal.
- [ ] A future `as_of` → 400. Without `as_of`, the results equal the materialized balances.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-22 | ledger entries seeded on 11-05 (+8970) and 11-20 (−8000) | `as_of` 11-10 → `"89.70"`, now → `"9.70"` |
| integration | platform as-of | fee +1030 on 11-05, −515 on 11-20 | `as_of` 11-10 → `"10.30"` |
| integration | boundary | an entry exactly at `as_of` | included (`≤`) |
| integration | future | `as_of` = now + 1 min | 400 |
| integration | empty | `as_of` before the first entry | `balances: []` |
| integration | consistency | a random set of entries, `as_of` = now | equals `vendor_balance` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
