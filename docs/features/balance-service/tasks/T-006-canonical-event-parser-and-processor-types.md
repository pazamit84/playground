---
id: T-006
title: Implement the canonical event v1 parser and the EventProcessor contract types
milestone: M1
status: todo
depends_on: [T-002]
size: M
---

# T-006: Implement the canonical event v1 parser and the EventProcessor contract types

## Context
The upstream payment system publishes **payment**, **refund** and **payout** events as JSON on an
SQS queue. The ingestion layer maps each message to the **canonical event v1** and validates it.
It then hands the result to the `EventProcessor`, which applies a valid event or records an invalid
one as a failed event with reason `invalid_data`. This task defines the parser and the
processor's interface types. The consumer (T-010), the processor (T-009) and the API (T-011)
build against these types in parallel.

## Objective
`parseCanonicalEvent` turns any candidate value into either a typed `CanonicalEvent` (amount in
minor units) or an `invalid_data` result with a deterministic event ID, and the processor contract
types exist.

## Scope
**In scope**
- `src/ingestion/canonical-event.ts`, `src/ingestion/mapper.ts`, `src/ingestion/index.ts`.
- `src/ledger/processor-types.ts`.
- Unit tests.

**Out of scope** (handled elsewhere: do not implement)
- `EventSource`, the SQS adapter and the consumer loop → T-010 (it adds exports to `src/ingestion/index.ts`)
- Applying events → T-009
- Publishing the JSON Schema file → T-036 (uses `canonicalEventWireSchema` from here)

## Inputs from dependencies
- T-002 (`src/domain/index.ts`): `minorUnitExponent(currency)` (throws `UnsupportedCurrencyError`),
  `toMinor(amount, currency)` (throws `InvalidAmountError` on bad format or excess scale), and
  `MAX_EVENT_AMOUNT_MINOR = 10n ** 15n`.
- T-001: `zod@^4.6.7`, `node:crypto` (standard library).

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ingestion/canonical-event.ts` | |
| create | `src/ingestion/mapper.ts` | |
| create | `src/ingestion/index.ts` | exports this task's names. T-010 adds its own later |
| create | `src/ledger/processor-types.ts` | |
| create | `test/unit/ingestion/canonical-event.test.ts` | |
| create | `test/unit/ingestion/mapper.test.ts` | |

**Follow the pattern in:** `src/config/env.ts` (T-001) for zod usage.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `zod@^4.6.7` | the wire schema (`z.strictObject`, `z.discriminatedUnion`, `z.iso.datetime`) | no (already present) |

**Contracts to implement** (wire format copied from the architecture; do not change)
```jsonc
{
  "schema_version": 1,                       // integer, required; unknown version → invalid_data
  "event_id": "evt_8f2c…",                   // string 1–128, ^[A-Za-z0-9._:-]+$, globally unique per publisher
  "event_type": "payment",                   // "payment" | "refund" | "payout"
  "occurred_at": "2026-11-25T10:00:00.000Z", // RFC 3339 with offset; ≤ now + 1 h, else invalid_data
  "data": { /* per type, below; additional properties rejected */ }
}
```
| event_type | `data` fields (all required strings) |
|------------|--------------------------------------|
| payment | `platform_id`, `vendor_id`, `payment_id`, `amount`, `currency` |
| refund | `refund_id`, `payment_id`, `amount`, `currency` |
| payout | `platform_id`, `vendor_id`, `payout_id`, `amount`, `currency` |

`amount` is a decimal string in **major units** (`^\d+(\.\d+)?$`). It must be > 0, have no more
decimals than the currency's ISO 4217 exponent, and once converted to minor units be
≤ `MAX_EVENT_AMOUNT_MINOR`. `currency` must be a supported ISO 4217 code. IDs other than
`event_id` are 1–64 chars matching `^[A-Za-z0-9._:-]+$`.

```ts
// src/ingestion/canonical-event.ts
export const canonicalEventWireSchema: z.ZodType;     // the JSON shape above, strict at every level (for T-036's JSON Schema)
interface BaseEvent {
  eventId: string; occurredAt: Date; amountMinor: bigint; currency: string;
  payload: unknown;                                    // the candidate exactly as received (stored for reprocessing)
}
export interface PaymentEvent extends BaseEvent { eventType: 'payment'; platformId: string; vendorId: string; paymentId: string }
export interface RefundEvent extends BaseEvent { eventType: 'refund'; refundId: string; paymentId: string }
export interface PayoutEvent extends BaseEvent { eventType: 'payout'; platformId: string; vendorId: string; payoutId: string }
export type CanonicalEvent = PaymentEvent | RefundEvent | PayoutEvent;
export type EventTypeOrUnknown = 'payment' | 'refund' | 'payout' | 'unknown';
export type ParseResult =
  | { ok: true; event: CanonicalEvent }
  | { ok: false; eventId: string; eventType: EventTypeOrUnknown; reason: 'invalid_data'; detail: string; payload: unknown };
  // `eventType` is an addition to the architecture's type, so processed_event.event_type can be recorded
export const MAX_OCCURRED_AT_SKEW_MS = 3_600_000;     // occurred_at ≤ now + 1 h
export function parseCanonicalEvent(candidate: unknown, now?: Date): ParseResult; // now defaults to new Date()

// src/ingestion/mapper.ts
export interface EventMapper { toCanonical(body: string): unknown }  // raw message body → candidate object
export const identityMapper: EventMapper;            // JSON.parse; on a SyntaxError returns the raw body string

// src/ledger/processor-types.ts
import type { CanonicalEvent, ParseResult } from '../ingestion/index.ts';
export type FailureReason =
  | 'invalid_data' | 'unknown_platform' | 'no_fee_rule' | 'unknown_payment'
  | 'exceeds_refundable_amount' | 'currency_mismatch'
  | 'duplicate_payment_id' | 'duplicate_refund_id' | 'duplicate_payout_id';
export const FAILURE_REASONS: readonly FailureReason[];
export const FAILURE_REASON_TEXT: Readonly<Record<FailureReason, string>>;
// invalid_data → "invalid data", unknown_platform → "unknown platform", no_fee_rule → "no fee rule",
// unknown_payment → "unknown payment", exceeds_refundable_amount → "exceeds refundable amount",
// currency_mismatch → "currency mismatch", duplicate_payment_id → "duplicate payment ID",
// duplicate_refund_id → "duplicate refund ID", duplicate_payout_id → "duplicate payout ID"
export type ProcessOutcome =
  | { status: 'applied' }
  | { status: 'duplicate' }
  | { status: 'pending'; reason: 'unknown_payment'; retryUntil: Date }
  | { status: 'failed'; reason: FailureReason; detail: string };
export interface EventProcessor {
  process(event: CanonicalEvent): Promise<ProcessOutcome>;            // first delivery path
  recordInvalid(result: Extract<ParseResult, { ok: false }>): Promise<ProcessOutcome>;
  reprocess(eventId: string, actor: string): Promise<ProcessOutcome | { status: 'not_found' }>;
  // reprocess of an already-resolved event returns { status: 'duplicate' } (shown as "already_applied" by the API)
}
```

**Behavior and rules**
- Validate with `canonicalEventWireSchema.safeParse` first (strict objects reject unknown keys at
  the top level and in `data`). Then run the checks that need code: currency supported, `toMinor`,
  `amountMinor > 0n`, `amountMinor ≤ MAX_EVENT_AMOUNT_MINOR`, and `occurred_at ≤ now + 1 h`.
- `occurred_at` must have an explicit offset (`z.iso.datetime({ offset: true })`, which also accepts
  `Z`). Convert it to a `Date`.
- **Failure event ID:** if the candidate is an object whose `event_id` is a string matching
  `^[A-Za-z0-9._:-]{1,128}$`, use it. Otherwise use
  `"invalid:" + sha256hex(typeof candidate === 'string' ? candidate : JSON.stringify(candidate))`,
  so identical bad messages deduplicate.
- **Failure event type:** the candidate's `event_type` if it is one of the three types, else `'unknown'`.
- **detail:** one readable line naming the first problems, at most 1,000 characters, e.g.
  `"data.amount: excess scale for USD (max 2 decimals)"`, `"currency: unsupported XXX"`,
  `"amount must be greater than 0"`, `"amount exceeds the per-event limit"`,
  `"occurred_at is more than 1 h in the future"`, `"schema_version: expected 1"`,
  `"data: unrecognized key 'card_number'"`.
- **payload** is the candidate object (or raw string) as received, for both outcomes.
- The parser never throws, whatever the input (`null`, numbers, arrays, deep objects).
- `identityMapper.toCanonical` never throws: invalid JSON returns the raw body string, which then
  fails parsing with `detail: "body is not valid JSON"`.

## Provides
- `src/ingestion/index.ts` exporting `canonicalEventWireSchema`, `CanonicalEvent`, `PaymentEvent`,
  `RefundEvent`, `PayoutEvent`, `EventTypeOrUnknown`, `ParseResult`, `MAX_OCCURRED_AT_SKEW_MS`,
  `parseCanonicalEvent`, `EventMapper`, `identityMapper`.
- `src/ledger/processor-types.ts` exporting `FailureReason`, `FAILURE_REASONS`,
  `FAILURE_REASON_TEXT`, `ProcessOutcome`, `EventProcessor`.

## Acceptance criteria
- [ ] A valid AC-1 payment (`amount "100.00"`, `USD`) parses to `amountMinor 10000n` with every field mapped.
- [ ] A negative amount, `"0.00"`, an unsupported currency, excess decimals and an amount above the limit each give `ok: false`, `reason: 'invalid_data'` (AC-25).
- [ ] Non-JSON and structurally broken messages get a stable `invalid:<sha256>` event ID.
- [ ] `parseCanonicalEvent` never throws (fuzz-style test over odd inputs).

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | payment ok | AC-1 payment | `eventType 'payment'`, `amountMinor 10000n`, `occurredAt` Date, `payload` === candidate |
| unit | refund ok | refund 50.00 USD for PAY-1 | `RefundEvent`, `paymentId 'PAY-1'`, `amountMinor 5000n` |
| unit | payout ok | payout 80.00 USD | `PayoutEvent`, `amountMinor 8000n` |
| unit | JPY / BHD | `"1500"` JPY, `"1.500"` BHD | 1500n, 1500n |
| unit | negative | `amount "-1.00"` | invalid, detail mentions amount |
| unit | zero | `"0.00"` | invalid, "amount must be greater than 0" |
| unit | unsupported | `currency "XXX"`, `"usd"` | invalid |
| unit | excess scale | `"10.255"` USD, `"1.0"` JPY | invalid |
| unit | limit | `"10000000000000.00"` USD (= 10¹⁵) / `"10000000000000.01"` | ok / invalid |
| unit | future | `occurred_at = now + 61 min` / `now + 59 min` | invalid / ok |
| unit | no offset | `"2026-11-25T10:00:00"` | invalid |
| unit | schema version | `2`, `"1"`, missing | invalid |
| unit | extra key | `data.card_number` / top-level `foo` | invalid, detail names the key |
| unit | bad event_id | `"evt with space"` | eventId `invalid:<sha256 of JSON.stringify(candidate)>`, eventType from candidate |
| unit | not JSON | `identityMapper.toCanonical('{oops')` then parse | eventId `invalid:<sha256('{oops')>`, eventType 'unknown', detail "body is not valid JSON" |
| unit | odd inputs | `null`, `42`, `[]`, `{}` | `ok: false`, no throw |
| unit | reason text | `FAILURE_REASON_TEXT.exceeds_refundable_amount` | `"exceeds refundable amount"` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
