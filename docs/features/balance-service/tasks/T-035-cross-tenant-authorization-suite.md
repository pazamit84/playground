---
id: T-035
title: Add the generated cross-tenant authorization test suite over every route, role and tenant
milestone: M4
status: todo
depends_on: [T-012]
size: M
---

# T-035: Add the generated cross-tenant authorization test suite over every route, role and tenant

## Context
NFR-7 requires that a vendor admin can access only their own vendor's data and a platform admin
only their own platform's data, with a **100% automated test suite** covering cross-tenant access.
Denials must not reveal whether the data exists (AC-17, AC-18). The suite is generated from
`routeTable`, so every route, including future ones, is covered automatically.

## Objective
One test file iterates every route × every role × {own tenant, other platform, other vendor,
nonexistent resource} and asserts the expected allow or deny, the identical 403 body, and that a
denial issues no database query.

## Scope
**In scope**
- `test/integration/api/cross-tenant.test.ts` and its tiny helper `test/support/query-spy.ts`.

**Out of scope** (handled elsewhere: do not implement)
- Changes to `authorize()` or to routes. If the suite finds a bug, report it as a new task rather
  than fixing it here

## Inputs from dependencies
- T-011: `routeTable` (`src/api/route-table.ts`) with each route's `id`, `method`, `url`
  (`{platformId}`, `{vendorId}` placeholders), `roles` and `tenant` (`none | platform | platform_vendor`), and `schema`.
- T-012: `createTestApi(pool, overrides)`, `bearer(claims)` (`test/support/api.ts`); `FORBIDDEN_BODY` (`src/api/errors.ts`).
  Authorization runs in `preValidation`, before validation and the handler.
- T-003: `createTestDatabase()`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `test/support/query-spy.ts` | wraps a pool and counts `query` and `connect` calls |
| create | `test/integration/api/cross-tenant.test.ts` | |

**Follow the pattern in:** `test/integration/api/server.test.ts` (T-012).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `vitest@^5.1.2` | `describe.each` / `it.each` generation | no (already present) |

**Contracts to implement**
```ts
// test/support/query-spy.ts
export function spyOnPool(pool: Pool): { calls(): number; reset(): void };
```

**Behavior and rules**
- **Callers:** `operator`, `platform_admin(P1)`, `vendor_admin(P1, V1)`.
- **Targets per route:** fill the URL with
  - own: `P1`/`V1`
  - other platform: `P2`/`V1`
  - other vendor: `P1`/`V2`, for routes with `{vendorId}`
  - nonexistent: `P404`/`V404`
- **Request:** a minimal valid body or query for each route, built from a small map keyed by
  route ID (for example `get-fee-report` needs `from` and `to`, and POST routes need their bodies).
- **Expected:**
  - Role not in `route.roles` → 403 `FORBIDDEN_BODY`.
  - operator → never 401/403.
  - platform_admin: own platform → not 401/403. Other platform or nonexistent platform → 403.
  - vendor_admin (`platform_vendor` routes only): own vendor → not 401/403. Other vendor, other
    platform or nonexistent → 403.
  - Every 403 body is byte-identical to `JSON.stringify(FORBIDDEN_BODY)`, whether or not the
    target exists. Seed P2, V2 so "exists vs not" is really exercised.
  - A 403 causes **0** pool calls (`spyOnPool`).
  - No `Authorization` header → 401 on every route.
- "Not 401/403" is the only assertion for allowed calls, so the suite doesn't depend on handler
  bodies (a stub's 501 also passes). Handler behavior is tested in each route task.
- Name each test `<route-id> · <role> · <target>`, so failures point at the exact cell.

## Provides
- The NFR-7 suite. It runs in `npm test` and fails automatically when a new route is added to
  `routeTable` with wrong roles or tenant scope.

## Acceptance criteria
- [ ] The suite generates a test for every (route × role × target) cell. For the 13 routes that is at least 13 × 3 × 3 cases, plus 13 unauthenticated cases.
- [ ] AC-17: vendor_admin V1 → V2 balances is 403, identical to the nonexistent-vendor 403.
- [ ] AC-18: platform_admin P1 → `/v1/platforms/P2/vendor-balances` is 403.
- [ ] No 403 case issues a DB query.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | generated matrix | `routeTable` × callers × targets | as specified |
| integration | unauthenticated | every route, no header | 401 |
| integration | spy self-test | a direct `pool.query` through the spy | `calls() === 1` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
