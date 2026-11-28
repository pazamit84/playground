---
id: T-019
title: Apply refunds with proportional fee reversal, park refunds for unknown payments, and apply them when the payment arrives
milestone: M2
status: todo
depends_on: [T-009]
size: L
---

# T-019: Apply refunds with proportional fee reversal, park refunds for unknown payments, and apply them when the payment arrives

## Context
A refund (full or partial) debits the vendor with the refunded amount minus the proportional fee,
and debits the platform's fee balance with that proportional fee (FR-8). It is rejected if it
would refund more than the payment's gross or uses a different currency (FR-9). Events can arrive
out of order. A refund whose payment isn't known yet is **parked as pending**, and the payment's own
transaction applies it when the payment arrives (FR-14, AC-7). A shared advisory lock on the payment
ID makes "park as pending" and "payment applies pending refunds" mutually exclusive, so a refund
can't be stranded by a race.

## Objective
`applyRefund` implements the refund steps, and `applyPayment` step 8 applies any pending refunds
for the payment in the same transaction. AC-5, AC-6 and AC-7 pass at the processor level.

## Scope
**In scope**
- `src/ledger/apply-refund.ts` (replace the stub), `src/ledger/refund-repository.ts` (new).
- `src/ledger/apply-payment.ts`: implement step 8 only.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- Expiring pending refunds after 24 h, and the sweeper's retry → T-022
- Reprocessing failed refunds → T-021
- Payouts → T-020
- The negative-balance list and the AC-11 end-to-end scenario → T-024 (the flag itself is set by `postToLedger`, from T-007)

## Inputs from dependencies
- T-009:
  - `ApplyFn`, `ApplyResult` (`applied | pending {paymentId} | rejected {reason, detail}`), `ApplyContext { now }` (`src/ledger/apply-types.ts`).
  - The stub `applyRefund` in `src/ledger/apply-refund.ts`.
  - `applyPayment` in `src/ledger/apply-payment.ts`, with a marked spot for step 8 between the fee aggregates (step 7) and the platform_fee posting (step 9).
  - `PaymentRow`, `findPaymentForUpdate(tx, paymentId)` (`src/ledger/payment-repository.ts`).
  - The processor already turns `pending` into a pending `event_issue` (same transaction, `retry_until = now + 24 h`) and `rejected` into a failed one.
  - Test helpers `seedPlatformWithRule`, `paymentEvent`, `refundEvent` (`test/support/ledger.ts`).
- T-007: `postToLedger(tx, posting, appliedAt)`, `lockPayment(tx, paymentId)`,
  `applyFeeAggregates(tx, { platformId, vendorId, currency, occurredAt, deltaMinor })`. Ordering:
  vendor posting → aggregates → platform_fee posting last.
- T-008: `lockPendingIssuesForPayment(tx, paymentId) → EventIssue[]`,
  `markIssueResolved(tx, eventId, 'system', now)`, `recordFailedAttempt(tx, eventId, { status: 'failed', reason, detail, now })`.
- T-006: `RefundEvent { eventId, refundId, paymentId, amountMinor, currency, occurredAt, payload }`, `parseCanonicalEvent(payload, now)`.
- T-002: `refundFeeReversal({ grossMinor, feeMinor, refundedMinor, refundedFeeMinor }, refundMinor)`, `fromMinor`.
- T-004: table `refund(refund_id PK, payment_id, platform_id, vendor_id, currency, amount_minor > 0, fee_reversal_minor ≥ 0, event_id, occurred_at, recorded_at)`.
  `payment.refunded_minor` and `refunded_fee_minor` (checked ≤ gross and ≤ fee).

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/ledger/apply-refund.ts` | replace the stub |
| create | `src/ledger/refund-repository.ts` | |
| modify | `src/ledger/apply-payment.ts` | step 8 only |
| create | `test/integration/ledger/refund.test.ts` | |
| create | `test/integration/ledger/refund-ordering.test.ts` | out-of-order and concurrency |

**Follow the pattern in:** `src/ledger/apply-payment.ts` (T-009).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement** (do not change)
```ts
// src/ledger/apply-refund.ts
export const applyRefund: ApplyFn<RefundEvent>;
export function applyRefundToLockedPayment(tx: Tx, event: RefundEvent, payment: PaymentRow, ctx: ApplyContext): Promise<ApplyResult>;
// steps 3–8. Precondition: the advisory lock is held and `payment` was read FOR UPDATE in this transaction.
// Guarantee: on 'rejected' nothing has been written.

// src/ledger/refund-repository.ts
export function insertRefund(tx: Tx, r: { refundId: string; paymentId: string; platformId: string; vendorId: string;
  currency: string; amountMinor: bigint; feeReversalMinor: bigint; eventId: string; occurredAt: Date }): Promise<boolean>; // ON CONFLICT DO NOTHING
export function addRefundedToPayment(tx: Tx, paymentId: string, refundMinor: bigint, reversalMinor: bigint): Promise<void>;
// UPDATE payment SET refunded_minor = refunded_minor + $2, refunded_fee_minor = refunded_fee_minor + $3
```

**Behavior and rules**
- **applyRefund(tx, e, ctx):**
  1. *(processed_event: done by the processor.)* `lockPayment(tx, e.paymentId)`.
  2. `payment = findPaymentForUpdate(tx, e.paymentId)`. Missing → `{ kind: 'pending', paymentId }`
     (the processor writes the pending issue while the lock is still held).
  3. Otherwise → `applyRefundToLockedPayment(tx, e, payment, ctx)`.
- **applyRefundToLockedPayment**, with all checks before the first write:
  3. `e.currency !== payment.currency` → `rejected currency_mismatch`
     (`"refund currency EUR differs from payment currency USD"`).
     `payment.refundedMinor + e.amountMinor > payment.grossMinor` → `rejected exceeds_refundable_amount`
     (`"refund 60.00 exceeds refundable 50.00 USD"`, AC-6).
  4. `reversal = refundFeeReversal(payment, e.amountMinor)`. `insertRefund(..., feeReversalMinor: reversal)`.
     If `false` → `rejected duplicate_refund_id`. This is the one check that touches the table, and
     it writes nothing when it conflicts.
  5. `addRefundedToPayment(paymentId, e.amountMinor, reversal)`.
  6. `postToLedger` vendor: `amountMinor = −(amount − reversal)`, `grossMinor = −amount`,
     `feeMinor = −reversal`, `netMinor = −(amount − reversal)`, `entryType 'refund'`, `paymentId`,
     `refundId`, `occurredAt = e.occurredAt`. A negative result sets `negative_since` (AC-11).
  7. `applyFeeAggregates(−reversal)` keyed on the **refund's** `occurredAt`.
  8. `postToLedger` platform_fee: `amountMinor = −reversal`, with the same gross/fee/net, vendor = the payment's vendor.
  - Return `applied`.
- **applyPayment step 8** (in `apply-payment.ts`, after step 7):
  - `issues = lockPendingIssuesForPayment(tx, paymentId)`. Parse each `issue.payload` with
    `parseCanonicalEvent(payload, ctx.now)` and sort by `occurredAt`, then `eventId`.
  - For each refund: `payment = findPaymentForUpdate(tx, paymentId)` (fresh, so earlier refunds
    count), then `result = applyRefundToLockedPayment(...)`.
    - `applied` → `markIssueResolved(tx, eventId, 'system', now)`.
    - `rejected` → `recordFailedAttempt(tx, eventId, { status: 'failed', reason, detail, now })`.
      The payment itself still applies.
    - A payload that no longer parses → `recordFailedAttempt(... reason 'invalid_data')`.
  - Then step 9 (the payment's platform_fee posting) runs as before.
- Lock safety: a vendor's `vendor_balance` row is locked first in every path, and it serializes
  all of that vendor's aggregate rows, so the extra postings in step 8 can't deadlock with other
  transactions.

## Provides
- `applyRefund`, `applyRefundToLockedPayment` (`src/ledger/apply-refund.ts`); `insertRefund`,
  `addRefundedToPayment` (`src/ledger/refund-repository.ts`). T-021 and T-022 call refunds
  through the processor and `applyFnFor`.

## Acceptance criteria
- [ ] AC-5: after AC-1, a refund of 50.00 USD → reversal 5.15, V1 balance 44.85, P1 fee balance 5.15, `payment.refunded_minor 5000`, `refunded_fee_minor 515`.
- [ ] AC-6: with 50.00 already refunded, a refund of 60.00 → `failed exceeds_refundable_amount`, balances unchanged.
- [ ] AC-7: refund for PAY-9 first → `pending`. PAY-9 arrives 10 min later → both applied in one transaction, the issue `resolved` by `system`, and the balances match AC-5 logic (net 89.70 − 44.85 = 44.85).
- [ ] Full refund after a partial refund reverses exactly the remaining fee (sum of reversals = payment fee).
- [ ] Concurrency: refund and payment for the same new payment ID processed in parallel, 20 times → the refund always ends up applied, never stranded as pending.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-5 | AC-1 then refund 50.00 | as stated. Vendor entry amount −4485, gross −5000, fee −515. Platform entry −515 |
| integration | AC-6 | AC-5 state, refund 60.00 | `failed exceeds_refundable_amount`, no new entries |
| integration | exact remaining | AC-5 state, refund 50.00 | applied, reversal 515, refunded = gross |
| integration | currency mismatch | refund in EUR for a USD payment | `failed currency_mismatch` |
| integration | duplicate refund id | a second event with the same `refund_id` | `failed duplicate_refund_id` |
| integration | AC-7 | refund (pending), then payment | the refund outcome is `pending`, the payment `applied`, the issue resolved, V1 44.85 |
| integration | two pending | two pending refunds 30.00 and 20.00, then the payment | both applied in occurred_at order. The fee reversal sum equals the expected proportional values |
| integration | pending rejected | pending refund of 150.00 for a 100.00 payment | the payment applies. The issue becomes `failed exceeds_refundable_amount` |
| integration | aggregates | refund on a later day than the payment | `fee_daily` −reversal on the refund's day |
| integration | concurrency | `Promise.all([process(refund), process(payment)])` × 20 iterations with new IDs | every refund ends applied (issue resolved or applied directly) |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
