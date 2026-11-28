---
id: T-012
title: Build the Fastify server (zod validation, problem+json errors, tenant authorization, rate limit, cursors, health, OpenAPI)
milestone: M1
status: todo
depends_on: [T-003, T-011]
size: L
---

# T-012: Build the Fastify server (zod validation, problem+json errors, tenant authorization, rate limit, cursors, health, OpenAPI)

## Context
Every `/v1` request carries a JWT. Tenant access is decided from token claims only, **before any
database access**, so a denial never reveals whether data exists (NFR-7). This task builds the
server that registers the 13 routes from `routeTable` (T-011): request validation with zod,
`application/problem+json` errors, the claims-based `authorize()` check, the read-API platform
allowlist feature flag, per-caller rate limiting, keyset cursor helpers, health checks and the
OpenAPI document. JWT verification itself is injected as an `Authenticator` (T-013), so tests use
a fake one.

## Objective
`buildServer(options)` returns a Fastify instance. Given a valid caller it runs a route's handler,
and it rejects unauthenticated, unauthorized, invalid and rate-limited requests with the exact
problem bodies below.

## Scope
**In scope**
- `src/api/server.ts`, `src/api/zod-compilers.ts`, `src/api/errors.ts`, `src/api/authorize.ts`,
  `src/api/pagination.ts`, `src/api/health.ts`.
- `test/support/api.ts` (fake authenticator plus a test server builder for every route task).
- Unit and integration tests.

**Out of scope** (handled elsewhere: do not implement)
- JWT signature and claim verification → T-013
- Route handler bodies → their route tasks
- `src/api/main.ts` (listening, shutdown) → T-018
- Metric instruments → T-033 (they record through the `httpObserver` hook defined here)
- The generated cross-tenant suite over every route → T-035

## Inputs from dependencies
| From | Module path | Names used |
|------|-------------|------------|
| T-011 | `src/api/types.ts` | `routeTable`, `RouteDefinition`, `RouteSchema`, `HandlerContext`, `HandlerResult`, `Claims`, `Authenticator`, `ApiDeps`, `TenantScope` |
| T-011 | `src/api/api-error.ts` | `ApiError`, `ApiErrorCode`, `UnauthenticatedError` |
| T-011 | `src/api/contracts/common.ts` | `problem` and the other shared schemas |
| T-003 | `src/db/index.ts`, `test/support/db.ts` | `Db`; `createTestDatabase()` |
| T-001 | `src/config/env.ts`, `src/shared/identity.ts`, `src/shared/logger.ts` | `Config` (`readApiPlatforms`), `Role`, `Logger` |

- Route URLs in the route table use `{param}` syntax.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/api/server.ts` | |
| create | `src/api/zod-compilers.ts` | about 20 lines |
| create | `src/api/errors.ts` | problem+json mapping |
| create | `src/api/authorize.ts` | a pure function |
| create | `src/api/pagination.ts` | |
| create | `src/api/health.ts` | `/healthz`, `/readyz` |
| create | `test/support/api.ts` | |
| create | `test/unit/api/authorize.test.ts` | |
| create | `test/unit/api/pagination.test.ts` | |
| create | `test/integration/api/server.test.ts` | |

**Follow the pattern in:** `src/api/route-table.ts` (T-011).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `fastify@^5.12.8` | the server, `inject` in tests | no (already present) |
| `@fastify/swagger@^9.9.5` | OpenAPI 3.1, schemas from zod v4's `z.toJSONSchema()` via its `transform` option | no (already present) |
| `@fastify/rate-limit@^11.3.0` | per-`sub` rate limit | no (already present) |
| `zod@^4.6.7` | validator and serializer compilers. **Don't** add `fastify-type-provider-zod` (rejected in the architecture) | no (already present) |

**Contracts to implement** (do not change)
```ts
// src/api/server.ts
export interface HttpObserver {           // hook for T-033 metrics
  onResponse(info: { routeId: string; method: string; statusCode: number; durationMs: number;
    authzDenied: 'role' | 'tenant' | 'allowlist' | null }): void;
}
export interface ServerOptions {
  deps: ApiDeps; authenticator: Authenticator;
  routes?: readonly RouteDefinition[];    // default routeTable
  httpObserver?: HttpObserver;
  rateLimit?: { max: number; timeWindowMs: number };   // default { max: 40, timeWindowMs: 2000 }
}
export function buildServer(options: ServerOptions): Promise<FastifyInstance>;

// src/api/authorize.ts
export type AuthzDecision = { allowed: true } | { allowed: false; reason: 'role' | 'tenant' | 'allowlist' };
export function authorize(route: { roles: readonly Role[]; tenant: TenantScope }, claims: Claims,
  params: { platformId?: string; vendorId?: string }, readApiPlatforms: '*' | ReadonlySet<string>): AuthzDecision;

// src/api/errors.ts
export const FORBIDDEN_BODY: { type: 'about:blank'; title: 'Forbidden'; status: 403; code: 'forbidden'; detail: 'You do not have access to this resource.' };
export function problemBody(status: number, code: ApiErrorCode, detail: string): { type: string; title: string; status: number; code: string; detail: string };

// src/api/pagination.ts
export function encodeCursor(key: Record<string, string | number>, filters: Record<string, unknown>): string;
export function decodeCursor<K>(cursor: string | undefined, filters: Record<string, unknown>, keySchema: z.ZodType<K>): K | null;
// null when cursor is undefined; throws ApiError(400, 'invalid_cursor', …) when malformed or the filters differ

// test/support/api.ts
export function bearer(claims: Claims): string;          // "Bearer " + base64url(JSON(claims))
export const fakeAuthenticator: Authenticator;           // decodes bearer(); anything else → UnauthenticatedError
export function createTestApi(pool: Pool, overrides?: Partial<ApiDeps> & { routes?: readonly RouteDefinition[] }): Promise<FastifyInstance>;
// buildServer with fakeAuthenticator, a TestClock, a silent logger, a processor stub that throws unless overridden,
// and config readApiPlatforms '*'
```

**Behavior and rules**
- **Fastify options:** `bodyLimit: 16_384`, `loggerInstance: deps.logger`, `trustProxy: true`
  (behind an ALB). Register each route with `url` converted from `{x}` to `:x`, `schema` from the
  definition, and `config: { routeId, roles, tenant }`.
- **Lifecycle per `/v1` route:**
  1. `onRequest`: `claims = await authenticator.authenticate(request.headers.authorization)`.
     `UnauthenticatedError` → 401 `unauthenticated` (detail "missing or invalid bearer token").
  2. `preValidation`: `authorize(routeConfig, claims, request.params, config.readApiPlatforms)` on
     the **raw** params, so a denial happens before validation and before any query. A denial
     replies 403 with exactly `FORBIDDEN_BODY`: the same bytes for every reason and whether or not
     the resource exists.
  3. Validation (zod compilers): failure → 400 `invalid_request`, with `detail` = the first zod
     issue's path and message.
  4. `preHandler`: rate limit.
  5. Handler: `route.handler({ params, query, body, headers, claims, deps, now: deps.clock.now() })`
     → `reply.code(status).headers(headers ?? {}).send(body)`.
- **authorize() rules:**
  - The role isn't in `route.roles` → `role`.
  - `operator` → allowed (all tenants, never subject to the allowlist).
  - `platform_admin`: tenant `platform` or `platform_vendor` → `params.platformId === claims.platformId`, else `tenant`.
  - `vendor_admin`: tenant `platform_vendor` → both `platformId` and `vendorId` must match, else
    `tenant`. Any other scope → `tenant`.
  - Then, for non-operators: if `readApiPlatforms !== '*'` and it doesn't contain
    `params.platformId` → `allowlist` (the `READ_API_PLATFORMS` rollout flag).
- **Errors** (`setErrorHandler`, `setNotFoundHandler`), all `content-type: application/problem+json`
  with `{ type: 'about:blank', title, status, code, detail }`:
  - `ApiError` → its status and code.
  - Rate limit → 429 `rate_limited` with a `Retry-After` header (seconds).
  - `FST_ERR_CTP_BODY_TOO_LARGE` → 413 `payload_too_large`.
  - Unknown route → 404 `not_found`.
  - Postgres unavailable (codes `57P01`, `57P03`, classes `08…`, `ECONNREFUSED`, pool connect
    timeout) → 503 `unavailable`.
  - Anything else → 500 `internal`, detail "internal error", logged with the stack and `trace_id`.
    Never leak messages.
  - `title` is the HTTP reason phrase ("Bad Request", "Forbidden", …).
- **Rate limit:** `@fastify/rate-limit` with `hook: 'preHandler'`, `keyGenerator: claims.sub`,
  `max 40` per `2000 ms` by default (≈ 20 req/s with bursts of 40, per instance, as the
  architecture accepts). It doesn't apply to health routes.
- **Cursors:** `base64url(JSON.stringify({ k: key, f: sha256hex(stableJson(filters)).slice(0, 16) }))`.
  `stableJson` sorts keys. Decoding checks the shape with `keySchema` and that `f` matches the
  current filters, else `invalid_cursor` ("cursor does not match the request filters").
- **Health** (no auth, no rate limit): `GET /healthz` → 200 `{ "status": "ok" }`. `GET /readyz` →
  `SELECT 1` with a 1 s timeout → 200 `{ "status": "ready" }` or 503 problem `unavailable`.
- **OpenAPI:** register `@fastify/swagger` (OpenAPI 3.1, `info.title 'balance-service'`,
  `info.version '1'`, bearer security scheme) with a `transform` that converts zod schemas with
  `z.toJSONSchema(schema, { target: 'openapi-3.0' })`, or the 3.1/draft-2020-12 target if your zod
  version names it differently. Serve it unauthenticated at `GET /openapi.json`.
- **Serializer:** in non-production (`NODE_ENV !== 'production'`), validate the response with the
  route's zod schema for that status and throw on a mismatch, so route tasks' tests catch contract
  drift. In production, just `JSON.stringify`.
- `httpObserver?.onResponse` is called from `onResponse` with the route ID and duration.

## Provides
- `buildServer`, `ServerOptions`, `HttpObserver` (`src/api/server.ts`); `authorize`, `AuthzDecision`;
  `FORBIDDEN_BODY`, `problemBody`; `encodeCursor`, `decodeCursor`.
- `test/support/api.ts`: `bearer`, `fakeAuthenticator`, `createTestApi`. Every route task tests
  through `createTestApi(pool).inject(...)`.

## Acceptance criteria
- [ ] With the stub handlers, an authorized request to any route returns 501 problem+json, and an unauthenticated one returns 401.
- [ ] A vendor_admin of P1/V1 calling `GET /v1/platforms/P1/vendors/V2/balances` gets 403 with a body byte-identical to `FORBIDDEN_BODY`, and no DB query is issued (AC-17 denial side).
- [ ] A platform_admin of P1 calling a P2 route gets the identical 403 (AC-18 denial side).
- [ ] A platform not in `READ_API_PLATFORMS` gets 403 for admins, while operators are allowed.
- [ ] The 41st request within 2 s for one `sub` gets 429 with `Retry-After`.
- [ ] `GET /openapi.json` returns an OpenAPI document listing all 13 `/v1` paths.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | authorize matrix | every role × tenant scope × {own, other platform, other vendor} | the rules above |
| unit | allowlist | `readApiPlatforms` = `{P1}`, admin of P2 / operator | `allowlist` / allowed |
| unit | cursor round-trip | key `{ t: '2026-11-25T10:00:00.000Z', id: '42' }` | decodes to the same key |
| unit | cursor filters | encode with `{ type: 'refund' }`, decode with `{ type: 'payment' }` | `ApiError` 400 `invalid_cursor` |
| unit | cursor garbage | `'%%%'`, valid base64 of `{}` | `invalid_cursor` |
| integration | 401 | no header, `Bearer garbage` | 401 problem, `code 'unauthenticated'` |
| integration | 403 identical | other-vendor request for an existing vs a nonexistent vendor | identical bodies. A query spy on the pool records 0 calls |
| integration | 400 | `limit=500` on route 2 | 400 `invalid_request` |
| integration | 413 | 20 KB body on route 10 | 413 `payload_too_large` |
| integration | 429 | 41 requests in a tight loop, same `sub` | the 41st is 429 with `Retry-After` |
| integration | 500 | a test route whose handler throws `new Error('secret')` | 500, detail "internal error", no "secret" in the body |
| integration | 503 | a pool on a closed port + `/readyz` | 503 `unavailable` |
| integration | health | `/healthz`, `/readyz` with no auth | 200 |
| integration | openapi | `/openapi.json` | 13 `/v1` paths |
| integration | serializer check | a test route returning a body missing a field | 500 in test mode (contract drift is caught) |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
