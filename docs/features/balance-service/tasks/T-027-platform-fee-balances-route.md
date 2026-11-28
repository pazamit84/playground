---
id: T-027
title: Implement GET /v1/platforms/{platformId}/balances (platform fee balances)
milestone: M3
status: todo
depends_on: [T-004, T-005, T-012]
size: S
---

# T-027: Implement GET /v1/platforms/{platformId}/balances (platform fee balances)

## Context
Each platform has a fee balance per currency: the fees it has earned, net of refund reversals
(FR-7, FR-8, FR-12). Platform admins and operators read it from `platform_fee_balance`. The
`as_of` parameter (FR-25) is in the contract, but it is implemented by T-040 and rejected until then.

## Objective
The route returns the platform's fee balances sorted by currency.

## Scope
**In scope**
- `src/ledger/read/platform-balance-queries.ts` (new).
- The handler body in `src/api/routes/get-platform-balances.ts`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- `as_of` → T-040 (it modifies this handler)

## Inputs from dependencies
- T-011: `src/api/contracts/get-platform-balances.ts`: params `{ platformId }`, query `{ as_of?: RFC 3339 }`.
  200 `{ platform_id, as_of: string|null, balances: [{ currency, amount, last_applied_at|null, last_occurred_at|null }] }`.
  Roles: platform_admin, operator. Tenant: platform.
- T-004: `platform_fee_balance(platform_id, currency, balance_minor, last_entry_id, last_applied_at, last_occurred_at)`.
- T-005: `platformExists`. T-012: `createTestApi`, `bearer`. T-002: `fromMinor`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/read/platform-balance-queries.ts` | |
| modify | `src/api/routes/get-platform-balances.ts` | the handler body |
| create | `test/integration/api/platform-balances.test.ts` | |

**Follow the pattern in:** `src/api/routes/get-vendor-balances.ts` (T-016).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
export interface PlatformBalanceRow { currency: string; balanceMinor: bigint; lastAppliedAt: Date; lastOccurredAt: Date }
export function getPlatformFeeBalances(db: Queryable, platformId: string): Promise<PlatformBalanceRow[]>; // ORDER BY currency
```
```http
GET /v1/platforms/P1/balances
→ 200 { "platform_id": "P1", "as_of": null,
        "balances": [ { "currency": "USD", "amount": "15.45", "last_applied_at": "…", "last_occurred_at": "…" } ] }
```

**Behavior and rules**
- `as_of` present → 400 `invalid_request` ("as_of is not supported yet"). T-040 replaces this.
- No rows: the platform exists → 200 `[]`. Unknown platform (operator) → 404 `not_found`.

## Provides
- `getPlatformFeeBalances` and a working route without `as_of`.

## Acceptance criteria
- [ ] A seeded USD fee balance of 515 (the AC-1 fee 10.30 minus the AC-5 reversal 5.15) is returned as `"5.15"`.
- [ ] Unknown platform as operator → 404. Admin of P1 calling P2 → 403.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | balances | seed USD 1545, EUR 525 | EUR, USD order, `"5.25"`, `"15.45"` |
| integration | empty | platform with no fees | 200 `[]` |
| integration | 404 | operator, P404 | 404 |
| integration | as_of | `?as_of=…` | 400 |
| integration | tenant | admin P1 → P2 | 403 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
