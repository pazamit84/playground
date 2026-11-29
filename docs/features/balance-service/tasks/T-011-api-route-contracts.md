---
id: T-011
title: Define the API contracts (route table, zod request/response schemas, handler types) with stub handlers for all 13 routes
milestone: M1
status: done
depends_on: [T-006]
size: L
---

# T-011: Define the API contracts (route table, zod request/response schemas, handler types) with stub handlers for all 13 routes

## Context
The api role serves a versioned REST API (`/v1`) to platform portals, vendor portals and operators.
To let a dozen route tasks run in parallel, every route's **contract** is fixed here: method,
path, allowed roles, tenant scope, request and response schemas. Each handler is a stub in its
own file. A later task replaces exactly one stub file and nothing else, so no two route tasks edit
the same file. `route-table.ts` is the single list of routes. The server (T-012), the generated
cross-tenant test suite (T-035) and the OpenAPI file (T-036) all read it.

## Objective
`routeTable` lists the 13 routes below with their exact schemas, and every handler returns
`501 not_implemented` until its route task lands.

## Scope
**In scope**
- `src/api/types.ts`, `src/api/api-error.ts`, `src/api/contracts/common.ts`,
  `src/api/contracts/<route-id>.ts` (13 files), `src/api/routes/<route-id>.ts` (13 stub files),
  `src/api/route-table.ts`.
- Unit tests for the schemas and the table.

**Out of scope** (handled elsewhere: do not implement)
- The Fastify server, the auth hook, authorization, error mapping and pagination cursors → T-012
- JWT verification → T-013
- Handler bodies → T-014, T-015, T-016, T-023, T-024, T-025, T-026, T-027, T-028, T-029, T-038, T-039, T-040

## Inputs from dependencies
| From | Module path | Names used |
|------|-------------|------------|
| T-006 | `src/ledger/processor-types.ts` | `EventProcessor`, `FAILURE_REASONS`, `FailureReason` |
| T-001 | `src/shared/identity.ts` | `Role`, `ROLES` |
| T-001 | `src/config/env.ts` | `Config` |
| T-001 | `src/shared/clock.ts`, `src/shared/logger.ts` | `Clock`, `Logger` |
| T-001 | `package.json` | `zod` (installed) |

- T-003 is **not** a dependency. Type `ApiDeps.db` with `import type { Pool } from 'pg'`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/api/types.ts` | |
| create | `src/api/api-error.ts` | |
| create | `src/api/contracts/common.ts` | |
| create | `src/api/route-table.ts` | |
| create | `src/api/contracts/get-vendor-balances.ts` | each contract file exports `schema` |
| create | `src/api/contracts/list-vendor-transactions.ts` | |
| create | `src/api/contracts/list-vendor-balances.ts` | |
| create | `src/api/contracts/get-platform-balances.ts` | |
| create | `src/api/contracts/get-fee-report.ts` | |
| create | `src/api/contracts/create-platform-fee-rule.ts` | |
| create | `src/api/contracts/create-vendor-fee-rule.ts` | |
| create | `src/api/contracts/list-fee-rules.ts` | |
| create | `src/api/contracts/get-vendor-fee-rule.ts` | |
| create | `src/api/contracts/create-platform.ts` | |
| create | `src/api/contracts/list-failed-events.ts` | |
| create | `src/api/contracts/reprocess-failed-events.ts` | |
| create | `src/api/contracts/list-negative-balances.ts` | |
| create | `src/api/routes/get-vendor-balances.ts` | each route file exports a stub `handler`. Owned next by T-016 (then T-040) |
| create | `src/api/routes/list-vendor-transactions.ts` | → T-025 |
| create | `src/api/routes/list-vendor-balances.ts` | → T-026 |
| create | `src/api/routes/get-platform-balances.ts` | → T-027 (then T-040) |
| create | `src/api/routes/get-fee-report.ts` | → T-028 |
| create | `src/api/routes/create-platform-fee-rule.ts` | → T-015 |
| create | `src/api/routes/create-vendor-fee-rule.ts` | → T-038 |
| create | `src/api/routes/list-fee-rules.ts` | → T-029 |
| create | `src/api/routes/get-vendor-fee-rule.ts` | → T-039 |
| create | `src/api/routes/create-platform.ts` | → T-014 |
| create | `src/api/routes/list-failed-events.ts` | → T-023 |
| create | `src/api/routes/reprocess-failed-events.ts` | → T-023 |
| create | `src/api/routes/list-negative-balances.ts` | → T-024 |
| create | `test/unit/api/contracts.test.ts` | |

**Follow the pattern in:** `src/ingestion/canonical-event.ts` (T-006) for zod style.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `zod@^4.6.7` | every schema. Use strict objects for bodies and query strings | no (already present) |

**Contracts to implement** (do not change after merge; route tasks rely on them)
```ts
// src/api/api-error.ts
export type ApiErrorCode = 'invalid_request' | 'invalid_cursor' | 'unauthenticated' | 'forbidden'
  | 'not_found' | 'already_exists' | 'idempotency_key_reused' | 'effective_from_in_past'
  | 'rate_limited' | 'payload_too_large' | 'not_implemented' | 'internal' | 'unavailable';
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: ApiErrorCode, readonly detail: string);
}
export class UnauthenticatedError extends Error {}   // thrown by an Authenticator, mapped to 401 by T-012

// src/api/types.ts
export interface Claims { sub: string; role: Role; platformId: string | null; vendorId: string | null }
export interface Authenticator { authenticate(authorizationHeader: string | undefined): Promise<Claims> } // throws UnauthenticatedError
export interface ApiDeps { db: Pool; clock: Clock; logger: Logger; processor: EventProcessor; config: Config }
export type TenantScope = 'none' | 'platform' | 'platform_vendor';
// none: operator-only routes. platform: {platformId} must match the caller's platform.
// platform_vendor: as platform, and for vendor_admin {vendorId} must also match.
export interface RouteSchema {
  params?: z.ZodType; querystring?: z.ZodType; body?: z.ZodType; headers?: z.ZodType;
  response: Record<number, z.ZodType>;
}
type Infer<T> = T extends z.ZodType ? z.infer<T> : undefined;
export interface HandlerContext<S extends RouteSchema> {
  params: Infer<S['params']>; query: Infer<S['querystring']>; body: Infer<S['body']>;
  headers: Infer<S['headers']>; claims: Claims; deps: ApiDeps; now: Date;
}
export interface HandlerResult { status: number; body: unknown; headers?: Record<string, string> }
export type RouteHandler<S extends RouteSchema> = (ctx: HandlerContext<S>) => Promise<HandlerResult>;
export type RouteId = 'get-vendor-balances' | 'list-vendor-transactions' | 'list-vendor-balances'
  | 'get-platform-balances' | 'get-fee-report' | 'create-platform-fee-rule' | 'create-vendor-fee-rule'
  | 'list-fee-rules' | 'get-vendor-fee-rule' | 'create-platform' | 'list-failed-events'
  | 'reprocess-failed-events' | 'list-negative-balances';
export interface RouteDefinition<S extends RouteSchema = RouteSchema> {
  id: RouteId; method: 'GET' | 'POST'; url: string;  // url uses {param} syntax, e.g. /v1/platforms/{platformId}/balances
  summary: string; roles: readonly Role[]; tenant: TenantScope; schema: S; handler: RouteHandler<S>;
}
export function defineRoute<S extends RouteSchema>(def: RouteDefinition<S>): RouteDefinition;

// src/api/route-table.ts
export const routeTable: readonly RouteDefinition[];   // the 13 routes below, in this order

// stub in every src/api/routes/<route-id>.ts:
export const handler: RouteHandler<typeof schema> = async () => {
  throw new ApiError(501, 'not_implemented', '<route-id> is not implemented yet');
};
```

**Common schemas** (`src/api/contracts/common.ts`)
```ts
export const idSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/);
export const eventIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
export const currencySchema = z.string().regex(/^[A-Z]{3}$/);
export const moneyOut = z.string().regex(/^-?\d+(\.\d+)?$/);       // e.g. "89.70", "-80.00"
export const timestampIn = z.iso.datetime({ offset: true });        // RFC 3339 with offset
export const timestampOut = z.string();                              // ISO 8601 UTC from Date#toISOString
export const dayIn = z.iso.date();                                   // YYYY-MM-DD
export const limitIn = z.coerce.number().int().min(1).max(100).default(50);
export const cursorIn = z.string().min(1).max(1024).optional();
export const problem = z.object({ type: z.string(), title: z.string(), status: z.number().int(), code: z.string(), detail: z.string() });
export const errorResponses = { 400: problem, 401: problem, 403: problem, 404: problem, 409: problem,
  422: problem, 429: problem, 500: problem, 501: problem, 503: problem };
export const pageOf = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item), next_cursor: z.string().nullable() });
export const platformParams = z.strictObject({ platformId: idSchema });
export const vendorParams = z.strictObject({ platformId: idSchema, vendorId: idSchema });
export const feeRuleVersionOut = z.object({
  id: z.uuid(), platform_id: z.string(), vendor_id: z.string().nullable(),
  percentage: z.string().nullable(),                  // "10.0000"; null when inherit_default
  fixed_amounts: z.record(z.string(), z.string()),    // { "USD": "0.30" }
  inherit_default: z.boolean(), effective_from: timestampOut, created_at: timestampOut, created_by: z.string(),
});
export const balanceOut = z.object({ currency: z.string(), amount: moneyOut,
  last_applied_at: timestampOut.nullable(), last_occurred_at: timestampOut.nullable() });
const feeRuleFields = { percentage: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/),
  fixed_amounts: z.record(currencySchema, z.string().regex(/^\d+(\.\d+)?$/)).optional(),
  effective_from: timestampIn.optional() };
export const feeRuleBody = z.strictObject(feeRuleFields);
export const inheritDefaultBody = z.strictObject({ inherit_default: z.literal(true), effective_from: timestampIn.optional() });
export const idempotencyHeaders = z.object({ 'idempotency-key': z.string().min(1).max(128).optional() }); // not strict: other headers pass
```

**The 13 routes** (all responses also include `...errorResponses`)
| # | id | method and url | roles | tenant | params / query / body | success response |
|---|----|----------------|-------|--------|-----------------------|------------------|
| 1 | `get-vendor-balances` | GET `/v1/platforms/{platformId}/vendors/{vendorId}/balances` | vendor_admin, platform_admin, operator | platform_vendor | `vendorParams`; query `z.strictObject({ as_of: timestampIn.optional() })` | 200 `{ platform_id, vendor_id, as_of: string \| null, balances: balanceOut[] }` |
| 2 | `list-vendor-transactions` | GET `/v1/platforms/{platformId}/vendors/{vendorId}/transactions` | vendor_admin, platform_admin, operator | platform_vendor | `vendorParams`; query `{ from?: timestampIn, to?: timestampIn, type?: 'payment'\|'refund'\|'payout', currency?: currencySchema, limit: limitIn, cursor: cursorIn }` | 200 `pageOf({ id: string, type, currency, gross, fee, net, balance_after (moneyOut), occurred_at, recorded_at, event_id, payment_id: string\|null, refund_id: string\|null, payout_id: string\|null })` |
| 3 | `list-vendor-balances` | GET `/v1/platforms/{platformId}/vendor-balances` | platform_admin, operator | platform | `platformParams`; query `{ currency?: currencySchema, sort?: '-balance'\|'balance'\|'vendor_id', limit, cursor }` | 200 `pageOf({ vendor_id, currency, amount: moneyOut, last_applied_at: timestampOut })` |
| 4 | `get-platform-balances` | GET `/v1/platforms/{platformId}/balances` | platform_admin, operator | platform | `platformParams`; query `{ as_of?: timestampIn }` | 200 `{ platform_id, as_of: string \| null, balances: balanceOut[] }` |
| 5 | `get-fee-report` | GET `/v1/platforms/{platformId}/fees` | platform_admin, operator | platform | `platformParams`; query `{ from: dayIn, to: dayIn, currency?: currencySchema, limit, cursor }` | 200 `{ platform_id, from, to, totals: { currency, fees: moneyOut }[], data: { vendor_id, currency, fees: moneyOut }[], next_cursor: string \| null }` |
| 6 | `create-platform-fee-rule` | POST `/v1/platforms/{platformId}/fee-rules` | platform_admin, operator | platform | `platformParams`; headers `idempotencyHeaders`; body `feeRuleBody` | 201 `feeRuleVersionOut` |
| 7 | `create-vendor-fee-rule` | POST `/v1/platforms/{platformId}/vendors/{vendorId}/fee-rules` | platform_admin, operator | platform_vendor | `vendorParams`; headers `idempotencyHeaders`; body `z.union([feeRuleBody, inheritDefaultBody])` | 201 `feeRuleVersionOut` |
| 8 | `list-fee-rules` | GET `/v1/platforms/{platformId}/fee-rules` | platform_admin, operator | platform | `platformParams`; query `{ vendor_id?: idSchema \| z.literal('*'), limit, cursor }` | 200 `pageOf(feeRuleVersionOut)` |
| 9 | `get-vendor-fee-rule` | GET `/v1/platforms/{platformId}/vendors/{vendorId}/fee-rule` | vendor_admin, platform_admin, operator | platform_vendor | `vendorParams` | 200 `{ source: 'vendor_override'\|'platform_default', rule: feeRuleVersionOut, next_scheduled: feeRuleVersionOut \| null }` |
| 10 | `create-platform` | POST `/v1/platforms` | operator | none | body `z.strictObject({ platform_id: idSchema, name: z.string().min(1).max(200) })` | 201 `{ platform_id, name, created_at }` |
| 11 | `list-failed-events` | GET `/v1/ops/failed-events` | operator | none | query `{ status: z.enum(['failed','pending','resolved']).default('failed'), reason?: z.enum(FAILURE_REASONS), platform_id?: idSchema, limit, cursor }` | 200 `pageOf({ event_id, event_type, status, reason, reason_text, detail: string\|null, platform_id: string\|null, payment_id: string\|null, first_received_at, last_attempt_at, attempts: int, retry_until: string\|null, payload: unknown })` |
| 12 | `reprocess-failed-events` | POST `/v1/ops/failed-events/reprocess` | operator | none | body `z.strictObject({ event_ids: z.array(eventIdSchema).min(1).max(100) })`, refined to unique IDs | 200 `{ results: { event_id, outcome: 'applied'\|'failed'\|'pending'\|'not_found'\|'already_applied', reason: FailureReason \| null }[] }` |
| 13 | `list-negative-balances` | GET `/v1/ops/negative-balances` | operator | none | query `{ platform_id?: idSchema, limit, cursor }` | 200 `pageOf({ platform_id, vendor_id, currency, amount: moneyOut, negative_since: timestampOut })` |

All query objects are `z.strictObject`. `reason_text` (route 11) is an addition to the
architecture's field list. It carries the display text ("exceeds refundable amount") that AC-6,
AC-8, AC-12 and AC-25 ask for.

**Behavior and rules**
- Write the schemas exactly as tabulated. Field names in responses are `snake_case`. Money is
  always a decimal string next to a `currency`.
- `defineRoute` only fixes the type parameter. It does no runtime work.
- The table order is the row order above. T-035 iterates it and T-036 snapshots the OpenAPI
  generated from it, so the order is part of the contract.

## Provides
- Every export above. Route tasks import `schema` from `src/api/contracts/<route-id>.ts` and
  replace **only** the body of `handler` in `src/api/routes/<route-id>.ts`.
- `ApiError`, `UnauthenticatedError`, `Claims`, `Authenticator`, `ApiDeps`, `TenantScope`,
  `RouteDefinition`, `RouteHandler`, `HandlerContext`, `HandlerResult`, `RouteId` and `defineRoute`.

## Acceptance criteria
- [ ] `routeTable` has 13 entries with the IDs, methods, URLs, roles and tenant scopes in the table.
- [ ] Every stub handler rejects with `ApiError(501, 'not_implemented', …)`.
- [ ] The schemas accept and reject the cases below.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | table shape | `routeTable` | 13 unique IDs, URLs start with `/v1/`, every role in `ROLES` |
| unit | operator-only | routes 10–13 | `roles` equal `['operator']`, `tenant 'none'` |
| unit | limit | `{ limit: '0' }`, `'101'`, `'100'`, absent | reject, reject, 100, 50 |
| unit | strict query | balances query `{ foo: '1' }` | reject |
| unit | fee rule body | `{ percentage: '10', fixed_amounts: { USD: '0.30' } }` / `{ percentage: '101.5' }` passes the regex (range is checked by T-015) / `{ percentage: '10', extra: 1 }` | ok / ok / reject |
| unit | inherit | `{ inherit_default: true }` on route 7 / on route 6 | ok / reject |
| unit | reprocess ids | 0 IDs, 101 IDs, duplicate IDs, 2 unique | reject, reject, reject, ok |
| unit | ops status default | `{}` on route 11 | `status 'failed'` |
| unit | stubs | call each handler | `ApiError` 501 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
