---
id: T-020
title: Apply payouts as vendor debits, with duplicate and unknown-platform handling
milestone: M2
status: todo
depends_on: [T-009]
size: S
---

# T-020: Apply payouts as vendor debits, with duplicate and unknown-platform handling

## Context
Payouts are decided and executed upstream. This service only records them (A-3). A payout debits
the vendor's balance in its currency (FR-10) and may make it negative, in which case the balance
is flagged rather than the event rejected (FR-11). Payouts touch no platform row and no fee
aggregate.

## Objective
`applyPayout` replaces the stub, and AC-10 passes at the processor level.

## Scope
**In scope**
- `src/ledger/apply-payout.ts` (replace the stub), `src/ledger/payout-repository.ts` (new), and tests.

**Out of scope** (handled elsewhere: do not implement)
- Refunds → T-019. Reprocessing → T-021
- The negative-balance list and the AC-11 scenario → T-024

## Inputs from dependencies
- T-009: `ApplyFn`, `ApplyResult`, `ApplyContext` (`src/ledger/apply-types.ts`); the stub
  `applyPayout` in `src/ledger/apply-payout.ts`; test helpers `seedPlatformWithRule`,
  `paymentEvent`, `payoutEvent` (`test/support/ledger.ts`). The processor turns `rejected` into a
  failed `event_issue`.
- T-007: `postToLedger`, `ensureVendor(tx, platformId, vendorId, firstEventId)`.
- T-005: `platformExists(q, platformId)` (`src/platforms/index.ts`).
- T-006: `PayoutEvent { eventId, platformId, vendorId, payoutId, amountMinor, currency, occurredAt, payload }`.
- T-004: table `payout(payout_id PK, platform_id, vendor_id, currency, amount_minor > 0, event_id, occurred_at, recorded_at)`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/ledger/apply-payout.ts` | replace the stub |
| create | `src/ledger/payout-repository.ts` | |
| create | `test/integration/ledger/payout.test.ts` | |

**Follow the pattern in:** `src/ledger/apply-payment.ts` (T-009).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
// src/ledger/apply-payout.ts
export const applyPayout: ApplyFn<PayoutEvent>;
// src/ledger/payout-repository.ts
export function insertPayout(tx: Tx, p: { payoutId: string; platformId: string; vendorId: string; currency: string;
  amountMinor: bigint; eventId: string; occurredAt: Date }): Promise<boolean>;   // ON CONFLICT DO NOTHING
```

**Behavior and rules**
- Steps (the payment steps 1, 3 platform check only, 4, then the payout's own insert and step 6):
  1. *(processed_event: done by the processor.)*
  2. `platformExists(tx, platformId)`, else `rejected unknown_platform` (`"platform P9 is not registered"`).
     No fee rule is needed.
  3. `ensureVendor(tx, platformId, vendorId, eventId)`.
  4. `insertPayout(...)`. If `false` → `rejected duplicate_payout_id` (`"payout PO-1 already recorded by another event"`).
  5. `postToLedger` vendor: `amountMinor = −amount`, `grossMinor = −amount`, `feeMinor = 0n`,
     `netMinor = −amount`, `entryType 'payout'`, `payoutId`.
- No platform_fee posting and no aggregates.

## Provides
- `applyPayout`, `insertPayout`.

## Acceptance criteria
- [ ] AC-10: V1 has 89.70 USD, a payout of 80.00 → V1 balance 9.70 USD, one vendor ledger entry with amount −8000.
- [ ] A payout larger than the balance → applied, balance negative, `negative_since` set.
- [ ] Duplicate `payout_id` under a new event ID → `failed duplicate_payout_id`. Unknown platform → `failed unknown_platform`.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-10 | AC-1, then payout 80.00 | 9.70, entry −8000, no platform entry |
| integration | negative | payout 100.00 on 89.70 | −10.30, `negative_since` set |
| integration | duplicate id | two events with the same `payout_id` | the second `failed duplicate_payout_id` |
| integration | unknown platform | P9 | `failed unknown_platform` |
| integration | no rule needed | platform without rules | applied |
| integration | duplicate event | the same payout event twice | `applied`, then `duplicate` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
