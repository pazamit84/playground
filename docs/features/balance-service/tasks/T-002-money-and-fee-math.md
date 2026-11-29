---
id: T-002
title: Implement exact money math (ISO 4217 table, minor units, fees, refund reversal)
milestone: M1
status: done
depends_on: [T-001]
size: M
---

# T-002: Implement exact money math (ISO 4217 table, minor units, fees, refund reversal)

## Context
Every amount in the service is a `bigint` in the currency's **minor unit** (cents for USD, yen for
JPY, fils for BHD), and there is no floating point anywhere. Fees are a percentage of the gross,
stored in parts-per-million (ppm), plus an optional fixed amount per currency. They are rounded
half-up and capped at the gross. This module is pure (no I/O). The event parser, the event
processor and the API all use it.

## Objective
`src/domain/money.ts`, `src/domain/fees.ts` and `src/domain/iso4217.ts` implement the contract
below exactly, and the unit tests prove the acceptance-criteria arithmetic.

## Scope
**In scope**
- The ISO 4217 minor-unit table, decimal string ↔ `bigint` conversion, round-half-up division,
  percentage ↔ ppm conversion, fee calculation, proportional refund fee reversal, the per-event
  amount limit, and `src/domain/index.ts` re-exporting everything.

**Out of scope** (handled elsewhere: do not implement)
- Validating event amounts (> 0, ≤ limit) → T-006 uses these functions
- Parsing fee-rule request bodies → T-015

## Inputs from dependencies
| From | Module path | Names used |
|------|-------------|------------|
| T-001 | `package.json`, `vitest.config.ts` | the scaffold, `npm test`, the `.ts` import-extension convention |

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/domain/iso4217.ts` | generated table, checked in |
| create | `src/domain/money.ts` | |
| create | `src/domain/fees.ts` | |
| create | `src/domain/index.ts` | re-exports the three files |
| create | `test/unit/domain/money.test.ts` | |
| create | `test/unit/domain/fees.test.ts` | |

**Follow the pattern in:** `src/shared/clock.ts` (T-001): small named exports, no classes beyond
error types.

**Libraries** (use these; don't reimplement what they provide)
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none | native `BigInt` only. A decimal library is deliberately not used | no |

**Contracts to implement** (copied from the architecture; do not change)
```ts
// src/domain/iso4217.ts
export const ISO4217_MINOR_UNITS: Readonly<Record<string, number>>; // e.g. USD: 2, EUR: 2, JPY: 0, BHD: 3, KWD: 3, CLF: 4, XOF: 0

// src/domain/money.ts
export class UnsupportedCurrencyError extends Error { readonly currency: string }
export class InvalidAmountError extends Error {}
export class InvalidPercentageError extends Error {}
export const MAX_EVENT_AMOUNT_MINOR = 10n ** 15n;                  // per-event sanity limit
export function minorUnitExponent(currency: string): number;     // ISO 4217 table; throws UnsupportedCurrencyError
export function toMinor(amount: string, currency: string): bigint; // "100.00","USD" → 10000n; rejects excess scale
export function fromMinor(minor: bigint, currency: string): string; // 10000n → "100.00", -8000n → "-80.00"
export function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint; // for numerator ≥ 0
export function percentToPpm(percentage: string): number;        // "2.9" → 29000; max 4 dp; 0..100
export function ppmToPercent(ppm: number): string;               // 100000 → "10.0000" (always 4 dp). Addition to the architecture, used by API responses

// src/domain/fees.ts
export function calculateFee(grossMinor: bigint, rule: { ratePpm: number; fixedMinor: bigint }): bigint;
// = min(gross, roundHalfUpDiv(gross * ratePpm, 1_000_000) + fixedMinor), never < 0
export function refundFeeReversal(p: { grossMinor: bigint; feeMinor: bigint;
  refundedMinor: bigint; refundedFeeMinor: bigint }, refundMinor: bigint): bigint;
// if refundedMinor + refundMinor === grossMinor → feeMinor − refundedFeeMinor (remainder, no drift)
// else roundHalfUpDiv(feeMinor * refundMinor, grossMinor)
```

**Behavior and rules**
- **ISO table:** generate it once from the published ISO 4217 "List One" (current currencies).
  Include every code whose minor unit is a number (0–4). Exclude codes whose minor unit is
  "N.A." (for example XAU, XDR, XXX). Don't exclude by the `X` prefix, because XOF and XAF are
  real currencies with exponent 0. Put a header comment saying where and when it was generated.
  Don't use `Intl`, which uses CLDR digits that differ from ISO for some currencies.
- `minorUnitExponent` matches exactly (upper case, 3 letters). `'usd'` → `UnsupportedCurrencyError`.
- `toMinor(amount, currency)`:
  - `amount` must match `^\d+(\.\d+)?$`, so no sign, no exponent, no spaces and no leading `.`.
    Otherwise throw `InvalidAmountError`.
  - The number of decimals must be ≤ the exponent. `"1.005"` USD, `"1.000"` USD and `"100.0"` JPY
    all throw `InvalidAmountError` ("excess scale").
  - Pad to the exponent: `"100"` USD → `10000n`, `"0.3"` USD → `30n`, `"1.5"` BHD → `1500n`.
  - Zero is allowed (`"0"` → `0n`). Callers enforce > 0 where needed.
  - Never go through `Number`.
- `fromMinor`: exponent digits always (`0n` USD → `"0.00"`, `5n` USD → `"0.05"`, `-5n` USD →
  `"-0.05"`, `1500n` JPY → `"1500"`, `1500n` BHD → `"1.500"`).
- `roundHalfUpDiv(n, d)`: requires `n ≥ 0n` and `d > 0n`, otherwise throws `RangeError`. Result
  `(2n * n + d) / (2n * d)`.
- `percentToPpm`: matches `^\d{1,3}(\.\d{1,4})?$` and must be 0–100 inclusive, otherwise
  `InvalidPercentageError`. `"10"` → 100000, `"2.9"` → 29000, `"0.0001"` → 1, `"100"` →
  1000000. `"100.0001"` and `"2.90001"` throw.
- `calculateFee`: the products are computed in `BigInt`. The result is always
  `0 ≤ fee ≤ gross` for `fixedMinor ≥ 0`.
- `refundFeeReversal`: the remainder branch guarantees the sum of all reversals equals the
  payment fee once the payment is fully refunded.

## Provides
- `src/domain/index.ts` exporting every name in the contract. Later tasks import from
  `src/domain/index.ts`.

## Acceptance criteria
- [ ] `calculateFee(10000n, { ratePpm: 100000, fixedMinor: 30n }) === 1030n` (AC-1).
- [ ] `calculateFee(1025n, { ratePpm: 29000, fixedMinor: 0n }) === 30n` (AC-2: 29.725 → 30).
- [ ] `calculateFee(20n, { ratePpm: 100000, fixedMinor: 30n }) === 20n` (AC-3, capped).
- [ ] `calculateFee(5000n, { ratePpm: 100000, fixedMinor: 25n }) === 525n`, so net 44.75 EUR (AC-4).
- [ ] `refundFeeReversal({ grossMinor: 10000n, feeMinor: 1030n, refundedMinor: 0n, refundedFeeMinor: 0n }, 5000n) === 515n` (AC-5).
- [ ] A full refund of 100.00 with fee 10.30 reverses `1030n`: vendor delta `−8970n`, 9.70 → −80.00 (AC-11 arithmetic).
- [ ] `calculateFee(10000n, { ratePpm: 50000, fixedMinor: 0n }) === 500n` (AC-16 override arithmetic).
- [ ] `toMinor('10000000000000.00', 'USD') === MAX_EVENT_AMOUNT_MINOR`, and `fromMinor` of it returns `'10000000000000.00'` (no precision loss).

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | exponents | USD, JPY, BHD, KWD, CLF, XOF | 2, 0, 3, 3, 4, 0 |
| unit | unsupported | `minorUnitExponent('XXX')`, `('usd')` | `UnsupportedCurrencyError` |
| unit | toMinor ok | `"100.00"` USD, `"100"` USD, `"0.3"` USD, `"1500"` JPY, `"1.5"` BHD | 10000n, 10000n, 30n, 1500n, 1500n |
| unit | toMinor bad | `"1.005"` USD, `"1.000"` USD, `"100.0"` JPY, `"-1"`, `"1e3"`, `" 1"`, `".5"`, `""` | `InvalidAmountError` |
| unit | fromMinor | 8970n USD, -8000n USD, 5n USD, 0n USD, 1500n JPY, 1500n BHD | "89.70", "-80.00", "0.05", "0.00", "1500", "1.500" |
| unit | round half-up | (29725n, 1000n), (29724n, 1000n), (5n, 10n), (4n, 10n) | 30n, 30n, 1n, 0n |
| unit | round guards | (-1n, 10n), (1n, 0n) | `RangeError` |
| unit | ppm | "10", "2.9", "0.0001", "100", "0" | 100000, 29000, 1, 1000000, 0 |
| unit | ppm bad | "100.0001", "2.90001", "-1", "abc" | `InvalidPercentageError` |
| unit | ppmToPercent | 100000, 29000, 1 | "10.0000", "2.9000", "0.0001" |
| unit | fee ACs | the AC rows above | as stated |
| unit | no drift | gross 1000n, fee 101n, refunds 333n, 333n, 334n applied in sequence | reversals 34n, 34n, 33n. Sum 101n |
| unit | partial then remainder | AC-5 refund 5000n (515n), then 5000n | second reversal = 1030n − 515n = 515n |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
