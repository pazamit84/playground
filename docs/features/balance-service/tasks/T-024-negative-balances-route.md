---
id: T-024
title: Implement GET /v1/ops/negative-balances and prove the AC-11 negative-balance scenario
milestone: M2
status: todo
depends_on: [T-012, T-019, T-020]
size: S
---

# T-024: Implement GET /v1/ops/negative-balances and prove the AC-11 negative-balance scenario

## Context
Balances may go negative, for example with a refund after a payout. The service records them
rather than rejecting the event, and flags them for operators (FR-11). `postToLedger` (T-007)
already sets `vendor_balance.negative_since`. This task gives operators the list of negative
balances and proves AC-11 end to end through the processor and the API.

## Objective
The route lists negative vendor balances, oldest first, with optional platform filtering and keyset
pagination, and the AC-11 scenario shows up in it.

## Scope
**In scope**
- `src/ledger/read/negative-balance-queries.ts` (new).
- The handler body in `src/api/routes/list-negative-balances.ts`.
- Integration tests, including AC-11.

**Out of scope** (handled elsewhere: do not implement)
- The `negative_balances` metric → T-034

## Inputs from dependencies
- T-011: `src/api/contracts/list-negative-balances.ts`: query `{ platform_id?: id, limit (1–100, default 50), cursor? }`.
  200 `{ data: [{ platform_id, vendor_id, currency, amount, negative_since }], next_cursor }`. Operator-only.
- T-004: `vendor_balance` with the partial index `ix_vbal_negative (negative_since) WHERE balance_minor < 0`.
- T-019, T-020: refunds and payouts through `createEventProcessor(...).process(...)`.
  T-009: `test/support/ledger.ts` helpers.
- T-012: `encodeCursor`, `decodeCursor`, `createTestApi`, `bearer`. T-002: `fromMinor`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/read/negative-balance-queries.ts` | |
| modify | `src/api/routes/list-negative-balances.ts` | the handler body |
| create | `test/integration/api/negative-balances.test.ts` | |

**Follow the pattern in:** `src/ledger/read/vendor-balance-queries.ts` (T-016).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
export interface NegativeBalanceRow { platformId: string; vendorId: string; currency: string; balanceMinor: bigint; negativeSince: Date }
export interface NegativeBalanceKey { negativeSince: Date; platformId: string; vendorId: string; currency: string }
export function listNegativeBalances(db: Queryable, filter: { platformId: string | null },
  page: PageRequest<NegativeBalanceKey>): Promise<Page<NegativeBalanceRow, NegativeBalanceKey>>;
// WHERE balance_minor < 0 [AND platform_id = $p] ORDER BY negative_since, platform_id, vendor_id, currency
```

**Behavior and rules**
- Use the partial index (`WHERE balance_minor < 0`). Keyset on
  `(negative_since, platform_id, vendor_id, currency) > (…)`. The cursor key is ISO + strings,
  bound to the filter `{ platform_id }`.
- `amount = fromMinor(balanceMinor, currency)`.

## Provides
- `listNegativeBalances` and a working route.

## Acceptance criteria
- [ ] AC-11: AC-1 payment (V1 89.70), payout 80.00 (V1 9.70), then a full refund of the 100.00 payment (fee 10.30) → V1 balance −80.00 USD, `negative_since` set, and the route lists `{ platform_id: 'P1', vendor_id: 'V1', currency: 'USD', amount: '-80.00' }`.
- [ ] A balance that goes positive again disappears from the list.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-11 | as stated, through the processor | listed with `"-80.00"` |
| integration | recovery | then a payment of 100.00 | V1 positive, list empty |
| integration | filter | negative balances on P1 and P2 | `platform_id=P2` returns only P2 |
| integration | paging | 7 negative balances, `limit 3` | 3, 3, 1 |
| integration | role | platform_admin | 403 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
