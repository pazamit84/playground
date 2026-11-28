---
id: T-039
title: Implement getEffectiveRule and GET /v1/platforms/{platformId}/vendors/{vendorId}/fee-rule
milestone: M5
status: todo
depends_on: [T-015]
size: M
---

# T-039: Implement getEffectiveRule and GET /v1/platforms/{platformId}/vendors/{vendorId}/fee-rule

## Context
Vendor admins can read the fee rule that currently applies to them, so fees are transparent
(FR-26, R-2, Should priority, the "Next" release). The response says whether it is the vendor's
override or the platform default, and shows the next scheduled change, if any. The query exists
as a stub in the fee-rules module (T-005), and this task implements it along with the route.

## Objective
`getEffectiveRule` resolves the rule in effect and the next scheduled version, and the route
serves it to the vendor, the platform admin and operators.

## Scope
**In scope**
- `src/fee-rules/effective-rule.ts`: replace the stub body.
- The handler body in `src/api/routes/get-vendor-fee-rule.ts`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- Creating rules (T-015, T-038). The rule history list (T-029)

## Inputs from dependencies
- T-005: the stub in `src/fee-rules/effective-rule.ts`:
  `getEffectiveRule(db, platformId, vendorId, at): Promise<{ source: 'vendor_override'|'platform_default'; rule: FeeRuleVersion; nextScheduled: FeeRuleVersion|null } | null>`.
  The row mapper is in `src/fee-rules/rule-mapper.ts`. `createRuleVersion` is used for test setup.
  Lookup semantics (the same as `findRuleInEffect`): the latest override with
  `effective_from ≤ at` (ties → later `created_at`). If its `rate_ppm` is null (inherit) or there
  is none, use the latest default.
- T-011: `src/api/contracts/get-vendor-fee-rule.ts`: params `{ platformId, vendorId }`.
  200 `{ source, rule: feeRuleVersionOut, next_scheduled: feeRuleVersionOut|null }`.
  Roles: vendor_admin, platform_admin, operator. Tenant: platform_vendor.
- T-015: `serializeRuleVersion` (`src/api/fee-rule-body.ts`).
- T-012: `createTestApi`, `bearer`, and `TestClock` through overrides.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/fee-rules/effective-rule.ts` | replace the stub body (the signature is fixed) |
| modify | `src/api/routes/get-vendor-fee-rule.ts` | the handler body |
| create | `test/integration/api/get-vendor-fee-rule.test.ts` | |

**Follow the pattern in:** `src/fee-rules/find-rule-in-effect.ts` (T-005).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement** (the signature from T-005; do not change)
```http
GET /v1/platforms/P1/vendors/V1/fee-rule
→ 200 { "source": "platform_default", "rule": { …"percentage": "10.0000"… }, "next_scheduled": { …"percentage": "8.0000", "effective_from": "2026-12-01T00:00:00.000Z"… } }
→ 404 not_found when no rule is in effect
```

**Behavior and rules**
- `source`: `vendor_override` when an override with a non-null rate is in effect, otherwise
  `platform_default` (including after an inherit version).
- `nextScheduled`: the earliest version with `effective_from > at` that would apply to this vendor
  (its overrides, including inherit versions, or the platform defaults). Order
  `effective_from ASC, created_at DESC`, limit 1, otherwise null.
- The handler calls `getEffectiveRule(deps.db, platformId, vendorId, now)`. `null` → 404
  `not_found` ("no fee rule in effect").

## Provides
- A working `getEffectiveRule` and the route.

## Acceptance criteria
- [ ] With the AC-14 rules and the clock at 2026-11-25, V1 sees `source platform_default`, rule 10%, and `next_scheduled` 8% at 2026-12-01.
- [ ] With a V1 override of 5% in effect, V1 sees `vendor_override` 5%. V2 still sees the default.
- [ ] A platform with no rules → 404.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | default + next | the AC-14 rules, clock 11-25 | as stated |
| integration | override | V1 override 5% | `vendor_override` |
| integration | inherit | override, then inherit (both effective) | `platform_default` |
| integration | no rule | empty platform | 404 |
| integration | vendor admin access | vendor_admin V1 → V1 / → V2 | 200 / 403 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
