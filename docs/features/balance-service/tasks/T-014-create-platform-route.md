---
id: T-014
title: Implement POST /v1/platforms (operator registers a platform)
milestone: M1
status: todo
depends_on: [T-005, T-012]
size: S
---

# T-014: Implement POST /v1/platforms (operator registers a platform)

## Context
A platform must exist, with a default fee rule, before its payments can be applied (FR-27).
Operators register platforms through this route. It is safe to retry: a second call for the same
ID returns 409 `already_exists`. The route contract and the stub handler already exist (T-011),
and this task replaces the stub's body.

## Objective
An operator can create a platform, and a repeat returns 409.

## Scope
**In scope**
- The handler body in `src/api/routes/create-platform.ts` and its integration test.

**Out of scope** (handled elsewhere: do not implement)
- The schema, roles and URL (fixed in T-011)
- Fee rules → T-015

## Inputs from dependencies
- T-011: `schema` in `src/api/contracts/create-platform.ts`: body
  `z.strictObject({ platform_id: idSchema, name: z.string().min(1).max(200) })`, response
  201 `{ platform_id, name, created_at }` plus the problem errors. Route: POST `/v1/platforms`,
  roles `['operator']`, tenant `none`. The stub `handler` is in `src/api/routes/create-platform.ts`.
  `ApiError` is in `src/api/api-error.ts`.
- T-005: `createPlatform(db, { platformId, name }, actor) → { created, platform }` (`src/platforms/index.ts`).
- T-012: `createTestApi(pool)`, `bearer(claims)` (`test/support/api.ts`). The server already
  enforces the operator role and validation.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/api/routes/create-platform.ts` | replace the stub body only |
| create | `test/integration/api/create-platform.test.ts` | |

**Follow the pattern in:** `src/api/routes/create-platform.ts` (the stub's signature).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```http
POST /v1/platforms                Authorization: Bearer <operator JWT>
{ "platform_id": "P2", "name": "Acme Market" }
→ 201 { "platform_id": "P2", "name": "Acme Market", "created_at": "2026-11-25T10:00:00.000Z" }
→ 409 problem { "code": "already_exists", "detail": "platform P2 already exists" }   (safe to retry)
```

**Behavior and rules**
- `createPlatform(deps.db, { platformId: body.platform_id, name: body.name }, { sub: claims.sub, role: claims.role })`.
- `created: true` → 201. `created: false` → `throw new ApiError(409, 'already_exists', 'platform P2 already exists')`.
- `created_at` is `toISOString()`.

## Provides
- A working `POST /v1/platforms`.

## Acceptance criteria
- [ ] An operator creates P2 → 201 with the body above, and the `platform` row has `created_by = sub`.
- [ ] A repeat → 409 `already_exists`.
- [ ] A platform_admin → 403 (enforced by the server; asserted here once).

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | create | operator, P2 | 201, row exists |
| integration | repeat | same again | 409 `already_exists` |
| integration | invalid id | `platform_id: 'bad id'` | 400 `invalid_request` |
| integration | role | platform_admin token | 403 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
