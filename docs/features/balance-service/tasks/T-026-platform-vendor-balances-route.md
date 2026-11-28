---
id: T-026
title: Implement GET /v1/platforms/{platformId}/vendor-balances sorted by balance with keyset pagination
milestone: M3
status: todo
depends_on: [T-004, T-005, T-012]
size: M
---

# T-026: Implement GET /v1/platforms/{platformId}/vendor-balances sorted by balance with keyset pagination

## Context
Platform admins read the current balances of all vendors on their platform, paginated and
sortable by balance, to know what the platform owes each vendor (FR-19, US-3). The list is served
from `vendor_balance` through `ix_vbal_platform_sorted` (balance order) or the primary key
(vendor order).

## Objective
The route lists the platform's vendor balances in the requested order with stable keyset
pagination. AC-18 passes.

## Scope
**In scope**
- `src/ledger/read/vendor-balance-list-queries.ts` (new).
- The handler body in `src/api/routes/list-vendor-balances.ts`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- The single-vendor balances route (T-016). Platform fee balances (T-027)

## Inputs from dependencies
- T-011: `src/api/contracts/list-vendor-balances.ts`: params `{ platformId }`, query
  `{ currency?: ISO, sort?: '-balance'|'balance'|'vendor_id', limit (1–100, default 50), cursor? }`.
  200 `{ data: [{ vendor_id, currency, amount, last_applied_at }], next_cursor }`.
  Roles: platform_admin, operator. Tenant: platform.
- T-004: `vendor_balance` with PK `(platform_id, vendor_id, currency)` and
  `ix_vbal_platform_sorted (platform_id, currency, balance_minor DESC, vendor_id)`.
- T-005: `platformExists(q, platformId)` (`src/platforms/index.ts`).
- T-012: `encodeCursor`, `decodeCursor`, `createTestApi`, `bearer`. T-002: `fromMinor`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/read/vendor-balance-list-queries.ts` | |
| modify | `src/api/routes/list-vendor-balances.ts` | the handler body |
| create | `test/integration/api/vendor-balances-list.test.ts` | |

**Follow the pattern in:** `src/ledger/read/vendor-balance-queries.ts` (T-016).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
export type VendorBalanceSort = '-balance' | 'balance' | 'vendor_id';
export interface VendorBalanceListRow { vendorId: string; currency: string; balanceMinor: bigint; lastAppliedAt: Date }
export type VendorBalanceListKey = { balanceMinor: bigint; vendorId: string } | { vendorId: string; currency: string };
export function listVendorBalances(db: Queryable, f: { platformId: string; currency: string | null; sort: VendorBalanceSort },
  page: PageRequest<VendorBalanceListKey>): Promise<Page<VendorBalanceListRow, VendorBalanceListKey>>;
```

**Behavior and rules**
- **Defaults:** `sort` defaults to `-balance` when `currency` is given, otherwise `vendor_id`.
  `sort=±balance` without `currency` → 400 `invalid_request` ("currency is required when sorting by balance").
- **Orders and keysets** (row comparisons can't mix directions, so write explicit ORs):
  - `-balance`: `WHERE platform_id=$1 AND currency=$2 ORDER BY balance_minor DESC, vendor_id ASC`.
    After `(b, v)`: `balance_minor < b OR (balance_minor = b AND vendor_id > v)`.
  - `balance`: `ORDER BY balance_minor ASC, vendor_id DESC` (a backward scan of the same index).
    After `(b, v)`: `balance_minor > b OR (balance_minor = b AND vendor_id < v)`.
  - `vendor_id`: `WHERE platform_id=$1 [AND currency=$2] ORDER BY vendor_id, currency`. After `(v, c)`: `(vendor_id, currency) > (v, c)`.
- The cursor key holds `balanceMinor` as a string. It is bound to the filters `{ currency, sort }`.
- Vendors without balance rows don't appear.
- Unknown platform (operator) → 404 `not_found`. A platform with no vendors → 200 `[]`.

## Provides
- `listVendorBalances` and a working route.

## Acceptance criteria
- [ ] AC-18: a platform_admin of P1 lists vendor balances → P1 vendors only. A request for `/v1/platforms/P2/vendor-balances` → 403.
- [ ] `currency=USD` returns the highest balance first. `sort=balance` returns the lowest first. Paging through 230 vendors with `limit 100` returns each vendor exactly once in both orders, including ties.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-18 | P1 with 3 vendors, P2 with 2 | P1 only. The P2 request → 403 |
| integration | desc | `currency=USD` | balances non-increasing, ties ordered by vendor_id asc |
| integration | asc | `currency=USD&sort=balance` | non-decreasing |
| integration | paging with ties | 230 vendors, 50 sharing one balance | each vendor once over 3 pages |
| integration | vendor order | no currency | ordered by vendor_id, currency |
| integration | missing currency | `sort=-balance` without currency | 400 |
| integration | 404 | operator, unknown platform | 404 |
| integration | cursor bound | cursor from `sort=-balance` used with `sort=balance` | 400 `invalid_cursor` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
