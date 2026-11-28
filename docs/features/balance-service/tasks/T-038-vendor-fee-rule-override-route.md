---
id: T-038
title: Implement POST /v1/platforms/{platformId}/vendors/{vendorId}/fee-rules (vendor overrides and inherit_default)
milestone: M5
status: todo
depends_on: [T-009, T-015]
size: M
---

# T-038: Implement POST /v1/platforms/{platformId}/vendors/{vendorId}/fee-rules (vendor overrides and inherit_default)

## Context
Platform admins can give a specific vendor a fee rule that overrides the platform default, to honor
negotiated deals (FR-22, US-6, Should priority, the "Next" release). A vendor can be reverted to
the default by posting `{ "inherit_default": true }`, which stores an override version with
`rate_ppm = null`. Override-first lookup is already implemented in `findRuleInEffect` (T-005), so
payments pick up overrides automatically. This task adds the route and proves AC-16 end to end.

## Objective
The route creates override versions (or inherit versions), and a payment after an override is
priced by it.

## Scope
**In scope**
- The handler body in `src/api/routes/create-vendor-fee-rule.ts`.
- Integration tests including AC-16 through the processor.

**Out of scope** (handled elsewhere: do not implement)
- The storage rules (T-005). Shared parsing and serialization (T-015). Reading the effective rule (T-039)

## Inputs from dependencies
- T-011: `src/api/contracts/create-vendor-fee-rule.ts`: params `{ platformId, vendorId }`,
  headers `{ 'idempotency-key'?: string }`, body
  `z.union([feeRuleBody /* { percentage, fixed_amounts?, effective_from? } */, inheritDefaultBody /* { inherit_default: true, effective_from? } */])`,
  response 201 `feeRuleVersionOut`. Roles: platform_admin, operator. Tenant: platform_vendor
  (platform_admin is checked on the platform only).
- T-015 (`src/api/fee-rule-body.ts`): `parseRuleBody(body)` (handles `inherit_default` → `ratePpm null`),
  `requestHashOf({ platformId, vendorId }, body)`, `serializeRuleVersion(v)`, `mapRuleError(err)`
  (422 `effective_from_in_past`, 409 `idempotency_key_reused`, 404 `not_found`, 400).
- T-005: `createRuleVersion(db, { platformId, vendorId, ratePpm, fixedAmounts, effectiveFrom, idempotencyKey, requestHash }, actor, now)`.
  For overrides it upserts the vendor row. Back-dating is never allowed for overrides.
- T-009: `createEventProcessor`, `test/support/ledger.ts` (`seedPlatformWithRule`, `paymentEvent`).
- T-012: `createTestApi`, `bearer`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/api/routes/create-vendor-fee-rule.ts` | the handler body |
| create | `test/integration/api/create-vendor-fee-rule.test.ts` | |

**Follow the pattern in:** `src/api/routes/create-platform-fee-rule.ts` (T-015).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```http
POST /v1/platforms/P1/vendors/V1/fee-rules   { "percentage": "5", "effective_from": "2026-11-26T00:00:00Z" }
→ 201 { "id": "…", "platform_id": "P1", "vendor_id": "V1", "percentage": "5.0000", "fixed_amounts": {},
        "inherit_default": false, "effective_from": "…", "created_at": "…", "created_by": "…" }
POST /v1/platforms/P1/vendors/V1/fee-rules   { "inherit_default": true }
→ 201 { …, "percentage": null, "inherit_default": true }
```

**Behavior and rules**
- Handler: `parsed = parseRuleBody(body)`, then `createRuleVersion(deps.db, { platformId, vendorId, ...parsed, idempotencyKey, requestHash }, actor, now)`,
  with errors through `mapRuleError`. 201 with `serializeRuleVersion`.
- A vendor that has had no events yet is fine. The module creates the vendor row.

## Provides
- A working override route.

## Acceptance criteria
- [ ] AC-16: P1 default 10% + 0.30 USD. V1 override 5% + 0 → a 100.00 USD payment for V1 has fee 5.00, and one for V2 has fee 10.30.
- [ ] After `{ inherit_default: true }` (effective now), V1's next payment is charged the default 10.30.
- [ ] An override with a past `effective_from` → 422, even for an operator.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-16 | override via the route, then payments via the processor | V1 fee 5.00, V2 fee 10.30 |
| integration | inherit | inherit via the route, then a payment | the default fee |
| integration | past | `effective_from` 1 day ago, operator | 422 |
| integration | new vendor | override for V9 with no events | 201, vendor row created |
| integration | idempotent | the same key and body twice | the same `id` |
| integration | both fields | `{ inherit_default: true, percentage: '5' }` | 400 |
| integration | tenant | admin of P1 → P2 vendor | 403 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
