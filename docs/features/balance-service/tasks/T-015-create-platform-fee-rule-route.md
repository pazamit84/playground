---
id: T-015
title: Implement POST /v1/platforms/{platformId}/fee-rules with idempotency and the shared fee-rule body helpers
milestone: M1
status: todo
depends_on: [T-005, T-012]
size: M
---

# T-015: Implement POST /v1/platforms/{platformId}/fee-rules with idempotency and the shared fee-rule body helpers

## Context
A platform admin (or an operator) sets the platform's default fee rule: a percentage of the gross
plus optional fixed amounts per currency, effective from a time that isn't in the past (FR-21).
Each POST creates an immutable new version. An `Idempotency-Key` header makes retries safe. This
task also creates `src/api/fee-rule-body.ts`, which parses request bodies and serializes rule
versions, and which the override (T-038), list (T-029) and effective-rule (T-039) routes reuse.

## Objective
POSTing a valid rule returns 201 with the stored version, and past effective times, bad values and
key reuse return the exact errors below.

## Scope
**In scope**
- `src/api/fee-rule-body.ts` (new).
- The handler body in `src/api/routes/create-platform-fee-rule.ts`.
- Integration and unit tests.

**Out of scope** (handled elsewhere: do not implement)
- Vendor overrides and `inherit_default` → T-038
- Listing rules → T-029. Reading the effective rule → T-039
- The rule storage logic (already in T-005)

## Inputs from dependencies
- T-011: `schema` in `src/api/contracts/create-platform-fee-rule.ts`: params `{ platformId }`,
  headers `{ 'idempotency-key'?: string 1–128 }`, body
  `z.strictObject({ percentage: /^\d{1,3}(\.\d{1,4})?$/, fixed_amounts?: Record<ISO code, /^\d+(\.\d+)?$/>, effective_from?: RFC 3339 })`,
  response 201 `feeRuleVersionOut` (`{ id, platform_id, vendor_id, percentage: string|null, fixed_amounts: Record<string,string>, inherit_default, effective_from, created_at, created_by }`).
  Route roles: platform_admin, operator. Tenant: platform. `ApiError` codes include
  `invalid_request`, `not_found`, `idempotency_key_reused` and `effective_from_in_past`.
- T-005 (`src/fee-rules/index.ts`): `createRuleVersion(db, input: CreateRuleInput, actor, now)`, `CreateRuleInput`
  (`{ platformId, vendorId, ratePpm, fixedAmounts: Record<string, bigint>, effectiveFrom, idempotencyKey, requestHash }`),
  `FeeRuleVersion`, `PlatformNotFoundError`, `EffectiveFromInPastError`, `IdempotencyConflictError`,
  `InvalidFeeRuleError`. It handles the 5 s tolerance, the operator back-dating exception for a
  platform's first rule, and idempotent replay.
- T-002 (`src/domain/index.ts`): `percentToPpm` (throws `InvalidPercentageError`), `ppmToPercent`,
  `toMinor(amount, currency)` (throws `InvalidAmountError`, `UnsupportedCurrencyError`), `fromMinor`.
- T-012: `createTestApi`, `bearer` (`test/support/api.ts`), and `TestClock` via `overrides.clock`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/api/fee-rule-body.ts` | shared by T-029, T-038, T-039 |
| modify | `src/api/routes/create-platform-fee-rule.ts` | replace the stub body only |
| create | `test/unit/api/fee-rule-body.test.ts` | |
| create | `test/integration/api/create-platform-fee-rule.test.ts` | |

**Follow the pattern in:** `src/api/routes/create-platform.ts` (T-014) if merged.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new (`node:crypto` for sha256) | | no |

**Contracts to implement** (do not change)
```ts
// src/api/fee-rule-body.ts
export interface ParsedRuleBody { ratePpm: number | null; fixedAmounts: Record<string, bigint>; effectiveFrom: Date | null }
export function parseRuleBody(body: { percentage?: string; fixed_amounts?: Record<string, string>;
  inherit_default?: true; effective_from?: string }): ParsedRuleBody;    // throws ApiError(400, 'invalid_request', …)
export function requestHashOf(scope: { platformId: string; vendorId: string | null }, body: unknown): string; // sha256 hex of stable JSON {scope, body}
export function serializeRuleVersion(v: FeeRuleVersion): z.infer<typeof feeRuleVersionOut>;
export function mapRuleError(err: unknown): never;  // known fee-rule errors → ApiError, otherwise rethrow
```
```http
POST /v1/platforms/P1/fee-rules     Idempotency-Key: 7f1c…
{ "percentage": "10", "fixed_amounts": { "USD": "0.30", "EUR": "0.25" }, "effective_from": "2026-12-01T00:00:00Z" }
→ 201 { "id": "uuid", "platform_id": "P1", "vendor_id": null, "percentage": "10.0000",
        "fixed_amounts": { "USD": "0.30", "EUR": "0.25" }, "inherit_default": false,
        "effective_from": "2026-12-01T00:00:00.000Z", "created_at": "…", "created_by": "sub|…" }
Errors: 400 invalid_request · 404 not_found (unknown platform; operator only) ·
        409 idempotency_key_reused · 422 effective_from_in_past ("effective time cannot be in the past")
```

**Behavior and rules**
- `parseRuleBody`:
  - `percentage` → `percentToPpm`. `InvalidPercentageError` → 400 (`"percentage must be 0–100 with at most 4 decimals"`).
  - Each `fixed_amounts[code]` → `toMinor(value, code)`. An unsupported currency or excess
    decimals → 400 naming the currency (`"fixed_amounts.USD: at most 2 decimals"`).
  - `inherit_default: true` → `ratePpm null`, `fixedAmounts {}`.
  - `effective_from` → `Date`, or `null` when absent (the module defaults it to now).
- `serializeRuleVersion`: `percentage = ratePpm === null ? null : ppmToPercent(ratePpm)`,
  `fixed_amounts` via `fromMinor(value, code)`, `inherit_default = ratePpm === null`, and
  timestamps via `toISOString()`.
- `mapRuleError`: `EffectiveFromInPastError` → 422 `effective_from_in_past` with detail
  `"effective time cannot be in the past"`. `IdempotencyConflictError` → 409
  `idempotency_key_reused`. `PlatformNotFoundError` → 404 `not_found`. `InvalidFeeRuleError` →
  400. Anything else is rethrown.
- Handler: `parsed = parseRuleBody(body)`, then
  `createRuleVersion(deps.db, { platformId, vendorId: null, ...parsed, idempotencyKey: headers['idempotency-key'] ?? null, requestHash: key ? requestHashOf({ platformId, vendorId: null }, body) : null }, { sub, role }, now)`.
  Always 201 with `serializeRuleVersion` (an idempotent replay returns the original version).

## Provides
- `parseRuleBody`, `ParsedRuleBody`, `requestHashOf`, `serializeRuleVersion`, `mapRuleError` from `src/api/fee-rule-body.ts`.
- A working POST for the platform default rule.

## Acceptance criteria
- [ ] AC-15: with the clock at 2026-11-25T00:00Z, a platform admin posting `effective_from 2026-11-20T00:00Z` gets 422 `effective_from_in_past` with detail "effective time cannot be in the past".
- [ ] A valid post returns 201 with `percentage "10.0000"` and `fixed_amounts { "USD": "0.30" }`, and stores `rate_ppm 100000`, `fixed_amounts {"USD":"30"}`.
- [ ] Same `Idempotency-Key` + same body → the same `id`. Same key + different body → 409.
- [ ] An operator back-dating P2's **first** rule → 201 (AC-13 setup). A platform admin doing the same → 422.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | create | admin P1, AC-14 rule 8% + 0.30 effective 2026-12-01 (clock 11-25) | 201, row stored |
| integration | AC-15 | effective 2026-11-20, clock 11-25 | 422 |
| integration | default now | no `effective_from` | `effective_from` = clock now |
| integration | bad percentage | `"101"`, `"2.90001"` | 400 |
| integration | bad fixed | `{ "USD": "0.305" }`, `{ "XXX": "1" }` | 400 naming the currency |
| integration | idempotent | same key and body twice | same `id`, one row |
| integration | key reuse | same key, different body | 409 `idempotency_key_reused` |
| integration | unknown platform | operator, P404 | 404 `not_found` |
| integration | back-date first | operator, P2 with no rules, effective 2026-01-01 | 201 |
| integration | tenant | admin of P1 posting to P2 | 403 |
| unit | serialize | `ratePpm 29000`, `{ USD: 30n }`, `ratePpm null` | `"2.9000"`, `{ USD: "0.30" }`, `percentage null` + `inherit_default true` |
| unit | hash scope | same body, vendorId null vs 'V1' | different hashes |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
