---
id: T-016
title: Implement GET /v1/platforms/{platformId}/vendors/{vendorId}/balances (current balances)
milestone: M1
status: todo
depends_on: [T-004, T-012]
size: S
---

# T-016: Implement GET /v1/platforms/{platformId}/vendors/{vendorId}/balances (current balances)

## Context
Vendor admins read their vendor's current balance in each currency, and platform admins and
operators can read any vendor on their platform (FR-18, US-1). Balances come from the materialized
`vendor_balance` rows, which are single-row index reads. Each balance includes the time of the last
applied event, so portals can show how fresh the data is. The `as_of` parameter (FR-25) is part
of the contract but is implemented in T-040. Until then it is rejected.

## Objective
The route returns the vendor's balances sorted by currency, with the empty and not-found rules below.

## Scope
**In scope**
- `src/ledger/read/vendor-balance-queries.ts` (new).
- The handler body in `src/api/routes/get-vendor-balances.ts`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- `as_of` → T-040 (it modifies this handler)
- Platform-wide lists → T-026

## Inputs from dependencies
- T-011: `schema` in `src/api/contracts/get-vendor-balances.ts`: params `{ platformId, vendorId }`,
  query `{ as_of?: RFC 3339 }`, response 200
  `{ platform_id, vendor_id, as_of: string|null, balances: { currency, amount, last_applied_at: string|null, last_occurred_at: string|null }[] }`.
  Roles: vendor_admin, platform_admin, operator. Tenant: platform_vendor (the server already
  enforced it). `ApiError`.
- T-004: `vendor_balance(platform_id, vendor_id, currency, balance_minor, last_entry_id, last_applied_at, last_occurred_at, negative_since)`
  with PK `(platform_id, vendor_id, currency)`. `vendor(platform_id, vendor_id)`.
- T-002: `fromMinor(minor, currency)` from `src/domain/index.ts` (already merged through T-012's chain).
- T-012: `createTestApi`, `bearer`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/read/vendor-balance-queries.ts` | |
| modify | `src/api/routes/get-vendor-balances.ts` | replace the stub body only |
| create | `test/integration/api/get-vendor-balances.test.ts` | |

**Follow the pattern in:** `src/api/routes/create-platform.ts` (T-014) if merged.
Read-side query files live under `src/ledger/read/`. Each one is owned by the route task that
creates it and is imported by path (no barrel, so there is no shared hotspot file).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
// src/ledger/read/vendor-balance-queries.ts
export interface VendorBalanceRow { currency: string; balanceMinor: bigint; lastAppliedAt: Date; lastOccurredAt: Date }
export function getVendorBalances(db: Queryable, platformId: string, vendorId: string): Promise<VendorBalanceRow[]>; // ORDER BY currency
export function vendorExists(db: Queryable, platformId: string, vendorId: string): Promise<boolean>;
```
```http
GET /v1/platforms/P1/vendors/V1/balances
→ 200 { "platform_id": "P1", "vendor_id": "V1", "as_of": null,
        "balances": [ { "currency": "USD", "amount": "89.70",
                        "last_applied_at": "2026-11-25T10:00:01.000Z", "last_occurred_at": "2026-11-25T10:00:00.000Z" } ] }
```

**Behavior and rules**
- If `query.as_of` is present → `ApiError(400, 'invalid_request', 'as_of is not supported yet')`.
  T-040 replaces this.
- Rows exist → 200 with balances sorted alphabetically by currency, `amount = fromMinor(balance_minor, currency)`.
- No rows:
  - The vendor exists → 200 with `balances: []` (AC-19).
  - The vendor doesn't exist, caller is `vendor_admin` → 200 with `balances: []` (their first
    event may not have arrived yet).
  - The vendor doesn't exist, caller is `platform_admin` or `operator` → 404 `not_found`
    (`"vendor V9 not found on platform P1"`).
- Every query filters on `platform_id` **and** `vendor_id` (defence in depth for tenant isolation).

## Provides
- `getVendorBalances`, `vendorExists`, `VendorBalanceRow` from `src/ledger/read/vendor-balance-queries.ts`.
- A working route without `as_of`.

## Acceptance criteria
- [ ] AC-17: a vendor_admin of P1/V1 reads V1 → 200. Reading V2 → 403 with the constant body (server).
- [ ] AC-19: V3 exists with no balances → 200 `balances: []`.
- [ ] After AC-1 and AC-4 data, V1 returns `[EUR 44.75, USD 89.70]` in that order.
- [ ] A platform_admin reading unknown V9 → 404. A vendor_admin whose claims name unknown V9 → 200 empty.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | balances | seed `vendor_balance` USD 8970, EUR 4475 for P1/V1 | 200, EUR first, `"44.75"`, `"89.70"`, timestamps ISO |
| integration | AC-19 | vendor V3, no balances | 200 `[]` |
| integration | AC-17 | vendor_admin V1 → V1, then → V2 | 200, then 403 |
| integration | 404 | platform_admin, V9 | 404 `not_found` |
| integration | vendor_admin unknown | vendor_admin claims P1/V9 | 200 `[]` |
| integration | negative | balance −8000 | `"-80.00"` |
| integration | as_of rejected | `?as_of=2026-11-10T23:59:00Z` | 400 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
