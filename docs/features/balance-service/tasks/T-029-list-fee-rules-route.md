---
id: T-029
title: Implement listRuleVersions and GET /v1/platforms/{platformId}/fee-rules
milestone: M3
status: todo
depends_on: [T-015]
size: M
---

# T-029: Implement listRuleVersions and GET /v1/platforms/{platformId}/fee-rules

## Context
Every fee rule version is kept for 7 years and never changed (FR-21, NFR-9). Platform admins and
operators list the history: the platform defaults, one vendor's overrides, or everything. The
newest effective time comes first. The query function exists as a stub in the fee-rules module
(T-005). This task implements it, along with the route.

## Objective
`listRuleVersions` returns a keyset-paginated history, and the route serves it.

## Scope
**In scope**
- `src/fee-rules/rule-list.ts`: replace the stub body.
- The handler body in `src/api/routes/list-fee-rules.ts`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- Creating rules (T-015, T-038). The effective rule for a vendor (T-039)

## Inputs from dependencies
- T-005: the stub in `src/fee-rules/rule-list.ts`:
  `listRuleVersions(db, platformId, vendors: RuleVendorFilter, page: PageRequest<RuleListKey>): Promise<Page<FeeRuleVersion, RuleListKey>>`,
  where `RuleVendorFilter = { kind: 'defaults' } | { kind: 'all' } | { kind: 'vendor'; vendorId }`
  and `RuleListKey { effectiveFrom, createdAt, id }`. The row mapper is in `src/fee-rules/rule-mapper.ts`.
  Also `platformExists`.
- T-011: `src/api/contracts/list-fee-rules.ts`: params `{ platformId }`, query `{ vendor_id?: id | '*', limit, cursor? }`.
  200 `{ data: feeRuleVersionOut[], next_cursor }`. Roles: platform_admin, operator. Tenant: platform.
- T-015: `serializeRuleVersion(v)` (`src/api/fee-rule-body.ts`).
- T-003: the `fee_rule_version` table with `ix_fee_rule_lookup (platform_id, vendor_id, effective_from DESC, created_at DESC)`.
- T-012: `encodeCursor`, `decodeCursor`, `createTestApi`, `bearer`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/fee-rules/rule-list.ts` | replace the stub body (the signature is fixed) |
| modify | `src/api/routes/list-fee-rules.ts` | the handler body |
| create | `test/integration/api/list-fee-rules.test.ts` | |

**Follow the pattern in:** `src/fee-rules/find-rule-in-effect.ts` (T-005).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement** (the signature from T-005; do not change)
```ts
export function listRuleVersions(db: Queryable, platformId: string, vendors: RuleVendorFilter,
  page: PageRequest<RuleListKey>): Promise<Page<FeeRuleVersion, RuleListKey>>;
```

**Behavior and rules**
- Filters: `defaults` → `vendor_id IS NULL`. `vendor` → `vendor_id = $v`. `all` → no vendor filter.
- Order `effective_from DESC, created_at DESC, id DESC`. Keyset after `(e, c, id)`:
  `(effective_from, created_at, id) < ($e, $c, $id)` (all DESC, so a row comparison works).
- Query param mapping: `vendor_id` absent → `defaults`, `'*'` → `all`, otherwise `vendor`.
- The cursor key is ISO strings + `id`, bound to `{ vendor_id }`.
- Unknown platform (operator) → 404.

## Provides
- A working `listRuleVersions` (also usable by future tasks) and the route.

## Acceptance criteria
- [ ] P1 with defaults at 2026-11-01 and 2026-12-01, and a V1 override → the default list returns 12-01 then 11-01. `vendor_id=V1` returns the override. `vendor_id=*` returns all 3.
- [ ] 7 versions with `limit 3` → 3, 3, 1 with no duplicates, including versions sharing `effective_from`.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | defaults | as stated | 2 items, newest first, `percentage "8.0000"` then `"10.0000"` |
| integration | vendor | `vendor_id=V1` | 1 override |
| integration | all | `vendor_id=*` | 3 |
| integration | paging | 7 versions, 3 with the same `effective_from` | 3, 3, 1 |
| integration | inherit item | an override with `ratePpm null` | `percentage null`, `inherit_default true` |
| integration | tenant | admin of P1 → P2 | 403 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
