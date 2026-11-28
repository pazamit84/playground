---
id: T-009
title: Implement the EventProcessor (exactly-once process, invalid recording) and the payment apply path
milestone: M1
status: todo
depends_on: [T-005, T-006, T-007, T-008]
size: L
---

# T-009: Implement the EventProcessor (exactly-once process, invalid recording) and the payment apply path

## Context
The `EventProcessor` applies each canonical event **exactly once**. Its idempotency marker,
domain record, ledger entries, balances and aggregates all commit in one transaction. A
redelivered event is a no-op. A business rejection is recorded as a failed event and changes no
balance. This task builds the processor and the **payment** path end to end. Refunds (T-019),
payouts (T-020) and reprocessing (T-021) plug in later through stub files created here. Each of
those tasks edits only its own file.

## Objective
`createEventProcessor(deps).process(paymentEvent)` applies AC-1 to AC-4, AC-9, AC-12 and AC-14
correctly, and `recordInvalid` records AC-25. Refund and payout events throw `NotImplementedError`
until T-019 and T-020 land.

## Scope
**In scope**
- `src/ledger/apply-types.ts`, `src/ledger/event-processor.ts`, `src/ledger/apply-payment.ts`,
  `src/ledger/payment-repository.ts`, the stubs `src/ledger/apply-refund.ts` and
  `src/ledger/apply-payout.ts`, and `src/ledger/index.ts`.
- `reprocess` as a stub throwing `NotImplementedError('reprocess')`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- Refund logic and applying pending refunds inside the payment transaction (step 8 below) → T-019
- Payout logic → T-020
- `reprocess` → T-021
- Consumer, ack and release → T-010
- Metrics → T-033 (the consumer measures around `process`)

## Inputs from dependencies
- T-006: `CanonicalEvent`, `PaymentEvent`, `RefundEvent`, `PayoutEvent`, `ParseResult` from
  `src/ingestion/index.ts`; `FailureReason`, `ProcessOutcome`, `EventProcessor` from
  `src/ledger/processor-types.ts`. A failed `ParseResult` has
  `{ ok: false; eventId; eventType: 'payment'|'refund'|'payout'|'unknown'; reason: 'invalid_data'; detail; payload }`.
- T-007: `postToLedger(tx, posting, appliedAt) → { entryId, balanceAfterMinor }`,
  `lockPayment(tx, paymentId)` (`src/ledger/ledger-repository.ts`);
  `applyFeeAggregates(tx, { platformId, vendorId, currency, occurredAt, deltaMinor })`;
  `insertProcessedEvent(tx, { eventId, eventType, receivedAt }) → boolean`;
  `ensureVendor(tx, platformId, vendorId, firstEventId)`. The rule: vendor postings first,
  aggregates, platform_fee posting last.
- T-008: `insertFailedIssue(q, {...})` and `insertPendingIssue(tx, { eventId, payload, paymentId, now, retryUntil })`
  from `src/ledger/issue-repository.ts`.
- T-005: `platformExists(q, platformId)` (`src/platforms/index.ts`);
  `findRuleInEffect(tx, platformId, vendorId, at) → FeeRule { versionId, ratePpm, fixedAmounts } | null`
  (`src/fee-rules/index.ts`); `createRuleVersion` (tests only).
- T-002: `calculateFee(grossMinor, { ratePpm, fixedMinor })` from `src/domain/index.ts`.
- T-003: `Db`, `Tx`, `withTransaction`; `createTestDatabase()`. T-001: `Clock`, `createTestClock`,
  `Logger`, `NotImplementedError`.
- T-004: table `payment(payment_id PK, platform_id, vendor_id, currency, gross_minor, fee_minor, refunded_minor default 0, refunded_fee_minor default 0, fee_rule_version_id, event_id, occurred_at, recorded_at)`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/apply-types.ts` | |
| create | `src/ledger/event-processor.ts` | `reprocess` stub inside, implemented by T-021 |
| create | `src/ledger/apply-payment.ts` | T-019 adds step 8 |
| create | `src/ledger/payment-repository.ts` | |
| create | `src/ledger/apply-refund.ts` | **stub**, implemented by T-019 |
| create | `src/ledger/apply-payout.ts` | **stub**, implemented by T-020 |
| create | `src/ledger/index.ts` | |
| create | `test/support/ledger.ts` | seed helpers shared by later tests |
| create | `test/integration/ledger/payment.test.ts` | |
| create | `test/integration/ledger/event-processor.test.ts` | |

**Follow the pattern in:** `src/fee-rules/create-rule-version.ts` (T-005): one transaction, small
named step functions.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `pg@^8.23.1` | via the repositories | no (already present) |

**Contracts to implement** (do not change)
```ts
// src/ledger/apply-types.ts
export interface ApplyContext { now: Date }
export type ApplyResult =
  | { kind: 'applied' }
  | { kind: 'pending'; paymentId: string }                       // refund whose payment is unknown
  | { kind: 'rejected'; reason: FailureReason; detail: string }; // nothing has been written
export type ApplyFn<E extends CanonicalEvent> = (tx: Tx, event: E, ctx: ApplyContext) => Promise<ApplyResult>;
export const PENDING_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;      // FR-14

// src/ledger/apply-payment.ts
export const applyPayment: ApplyFn<PaymentEvent>;
// src/ledger/apply-refund.ts (stub: throw new NotImplementedError('refund events'))
export const applyRefund: ApplyFn<RefundEvent>;
// src/ledger/apply-payout.ts (stub: throw new NotImplementedError('payout events'))
export const applyPayout: ApplyFn<PayoutEvent>;

// src/ledger/payment-repository.ts
export interface PaymentRow {
  paymentId: string; platformId: string; vendorId: string; currency: string;
  grossMinor: bigint; feeMinor: bigint; refundedMinor: bigint; refundedFeeMinor: bigint;
  feeRuleVersionId: string; eventId: string; occurredAt: Date;
}
export function insertPayment(tx: Tx, row: Omit<PaymentRow, 'refundedMinor' | 'refundedFeeMinor'>): Promise<boolean>; // ON CONFLICT (payment_id) DO NOTHING
export function findPaymentForUpdate(tx: Tx, paymentId: string): Promise<PaymentRow | null>;               // SELECT … FOR UPDATE

// src/ledger/event-processor.ts
export interface EventProcessorDeps { db: Db; clock: Clock; logger: Logger }
export function createEventProcessor(deps: EventProcessorDeps): EventProcessor;
export function applyFnFor(event: CanonicalEvent): ApplyFn<CanonicalEvent>; // dispatch by eventType (used by T-021)

// src/ledger/index.ts exports: createEventProcessor, EventProcessorDeps, applyFnFor, ApplyContext,
// ApplyResult, ApplyFn, PENDING_RETRY_WINDOW_MS, PaymentRow, insertPayment, findPaymentForUpdate,
// and re-exports everything from processor-types.ts.
```

**Behavior and rules**
- **process(event):** `now = clock.now()`.
  1. `withTransaction`: `insertProcessedEvent({ eventId, eventType, receivedAt: now })`. If `false`,
     commit and return `{ status: 'duplicate' }`.
  2. `result = applyFnFor(event)(tx, event, { now })`.
  3. `applied` → commit → `{ status: 'applied' }`.
  4. `pending` → in the **same** transaction (the payment advisory lock is still held),
     `insertPendingIssue({ eventId, payload: event.payload, paymentId, now, retryUntil: now + 24 h })`,
     commit → `{ status: 'pending', reason: 'unknown_payment', retryUntil }`.
  5. `rejected` → roll back (throw a private `RejectedSignal` out of the transaction callback and
     catch it outside). Then, in a **new** short transaction, `insertProcessedEvent` (ignore the
     boolean) and `insertFailedIssue({ eventId, eventType, reason, detail, payload: event.payload, platformId, paymentId, now })`
     → `{ status: 'failed', reason, detail }`. Use `platformId` from payment/payout events (null
     for refunds), and `paymentId` from payment/refund events (null for payouts).
  6. Any other error propagates (the consumer releases the message for redelivery).
- **recordInvalid(result):** one transaction: `insertProcessedEvent({ eventId, eventType: result.eventType, … })`.
  If `false` → `duplicate`. Otherwise `insertFailedIssue({ reason: 'invalid_data', detail, payload, platformId: null, paymentId: null })`
  → `{ status: 'failed', reason: 'invalid_data', detail }`.
- **applyPayment(tx, e, ctx)**, the transaction steps in this exact lock order:
  1. *(processed_event: done by the processor.)*
  2. `lockPayment(tx, e.paymentId)`. This serializes with a refund for the same payment.
  3. `platformExists(tx, e.platformId)`, else `rejected unknown_platform` (detail
     `"platform P2 is not registered"`). `rule = findRuleInEffect(tx, e.platformId, e.vendorId, e.occurredAt)`,
     else `rejected no_fee_rule` (detail `"no fee rule in effect at <ISO occurredAt>"`).
  4. `ensureVendor(tx, e.platformId, e.vendorId, e.eventId)` (FR-27).
  5. `fee = calculateFee(e.amountMinor, { ratePpm: rule.ratePpm, fixedMinor: rule.fixedAmounts[e.currency] ?? 0n })`,
     `net = amount − fee`. `insertPayment(…, feeRuleVersionId: rule.versionId)`. If `false` →
     `rejected duplicate_payment_id` (detail `"payment PAY-1 already recorded by another event"`).
  6. `postToLedger` vendor: `amountMinor = net`, `grossMinor = +amount`, `feeMinor = +fee`,
     `netMinor = net`, `entryType 'payment'`, `paymentId`.
  7. `applyFeeAggregates(+fee)` keyed on `e.occurredAt`.
  8. *(Apply pending refunds for this payment: added by T-019. Leave a comment marking the spot.)*
  9. **Last:** `postToLedger` platform_fee: `amountMinor = fee`, with the same gross/fee/net, `vendorId` = the payment's vendor.
  - Every rejection happens before the first write in steps 4–9 except step 5's insert, which
    writes nothing when it conflicts. So a rejected result never leaves partial writes, and the
    processor rolls back anyway.
- **Postgres CHECK and FK errors** are bugs, not business rejections. Let them propagate.
- `test/support/ledger.ts` provides helpers for every later ledger test:
  `seedPlatformWithRule(pool, { platformId, ratePpm, fixedAmounts, effectiveFrom })` (operator
  actor, back-dated first rule allowed), and `paymentEvent(overrides)`, `refundEvent(overrides)`,
  `payoutEvent(overrides)`, which build valid canonical events through `parseCanonicalEvent`.
  The builders parse with `now = occurredAt`, so fixed test dates (such as 2026-12-01) never trip
  the "more than 1 h in the future" check. Defaults: `occurred_at 2026-11-25T10:00:00Z`, `P1`,
  `V1`, `USD`, `amount "100.00"`, unique IDs per call.

## Provides
- `src/ledger/index.ts` with the exports above. `createEventProcessor` is what the worker and api
  roles instantiate (T-018).
- `ApplyFn`, `ApplyResult` and `ApplyContext` for T-019 and T-020. `applyFnFor` for T-021.
- `PaymentRow`, `insertPayment`, `findPaymentForUpdate` for T-019.
- `test/support/ledger.ts` seed and event builders.

## Acceptance criteria
- [ ] AC-1: P1 rule 10% + 0.30 USD, payment 100.00 USD for V1 → fee 10.30, V1 balance 89.70 USD, P1 fee balance 10.30 USD, two ledger entries, one `payment` row.
- [ ] AC-2: rule 2.9% + 0, payment 10.25 → fee 0.30, V1 credited 9.95.
- [ ] AC-3: payment 0.20 with 10% + 0.30 → fee 0.20, V1 credited 0.00 (a vendor entry with amount 0 exists).
- [ ] AC-4: after AC-1, a payment of 50.00 EUR with an EUR fixed fee of 0.25 → V1 has 89.70 USD and 44.75 EUR.
- [ ] AC-9: the AC-1 event processed twice → `duplicate`, balances unchanged, still exactly one payment and two ledger entries.
- [ ] AC-12: P2 with no rule → `failed no_fee_rule`, a `processed_event` row, an `event_issue` with status failed, no balance or ledger rows, no vendor row.
- [ ] AC-14: rules switching at 2026-12-01 00:00Z → payments at 11-30 23:59Z and 12-01 00:01Z are charged 10% + 0.30 and 8% + 0.30. Each `payment.fee_rule_version_id` points at the matching version.
- [ ] AC-25: `recordInvalid` for a negative-amount parse result → `failed invalid_data`, no balances.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-1 | as above | as above |
| integration | AC-2, AC-3, AC-4 | as above | as above |
| integration | AC-9 duplicate | process E1 twice | `applied`, then `duplicate` |
| integration | concurrent duplicate | `Promise.all` of process(E1) × 2 | one `applied`, one `duplicate`, single effect |
| integration | AC-12 | P2 registered, no rules | `failed no_fee_rule`, issue row, `platform_id 'P2'` |
| integration | unknown platform | P9 not registered | `failed unknown_platform` |
| integration | AC-14 | two rule versions | the two fees as stated |
| integration | override used | V1 override 5% + 0 via `createRuleVersion` | V1 fee 5.00 |
| integration | duplicate payment id | E2 with E1's payment_id | `failed duplicate_payment_id`, balances unchanged |
| integration | FR-27 | first payment for V7 | `vendor` row with `first_event_id = E` |
| integration | AC-25 | `recordInvalid(parse(negative amount))` | `failed invalid_data`, `processed_event.event_type 'payment'` |
| integration | invalid twice | `recordInvalid` same result twice | `failed`, then `duplicate` |
| integration | aggregates | AC-1 | `fee_daily` and `fee_monthly` rows of 1030 for V1 |
| integration | ledger fields | AC-1 vendor entry | amount 8970, gross 10000, fee 1030, net 8970, balance_after 8970. Platform entry amount 1030, balance_after 1030 |
| integration | stubs | process a refund / payout | rejects with `NotImplementedError` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
