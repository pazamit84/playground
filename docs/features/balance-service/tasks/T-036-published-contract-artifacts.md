---
id: T-036
title: Publish the OpenAPI document and the canonical event JSON Schema as checked-in contracts with drift tests
milestone: M4
status: todo
depends_on: [T-012]
size: S
---

# T-036: Publish the OpenAPI document and the canonical event JSON Schema as checked-in contracts with drift tests

## Context
The API is versioned (`/v1`). Breaking changes need a new version, and the previous one stays
supported for ≥ 6 months (NFR-12). Portal teams need API documentation, and the upstream payments
team needs the canonical event schema (OQ-1). Both documents are generated from the zod schemas,
checked into `contracts/`, and guarded by a test that fails when the generated output differs. Any
contract change is then a visible diff in review.

## Objective
`contracts/openapi.json` and `contracts/canonical-event.v1.schema.json` exist, a script
regenerates them, and a test fails on drift.

## Scope
**In scope**
- `scripts/generate-contracts.ts`, `contracts/openapi.json`, `contracts/canonical-event.v1.schema.json`,
  `contracts/README.md` (versioning policy), and `test/unit/contracts/contracts.test.ts`.

**Out of scope** (handled elsewhere: do not implement)
- Changing any schema. `package.json` scripts (T-033 owns `package.json` in M4): run the script
  with `node scripts/generate-contracts.ts`.

## Inputs from dependencies
- T-012: `buildServer(...)` registers `@fastify/swagger` and serves the document at `GET /openapi.json`.
  `createTestApi(pool)` exists, but the generator must not need a database. Build the server with
  a dummy pool object that is never queried.
- T-006: `canonicalEventWireSchema` (`src/ingestion/index.ts`).
- T-011: `routeTable` (13 routes).
- T-001: Node 26 runs `.ts` scripts directly (type stripping). `zod@^4.6.7` provides `z.toJSONSchema`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `scripts/generate-contracts.ts` | writes both files, pretty-printed with 2 spaces and a trailing newline |
| create | `contracts/openapi.json` | generated |
| create | `contracts/canonical-event.v1.schema.json` | generated |
| create | `contracts/README.md` | |
| create | `test/unit/contracts/contracts.test.ts` | |

**Follow the pattern in:** `test/integration/api/server.test.ts` (T-012) for building the server without listening.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new (`z.toJSONSchema`, `@fastify/swagger` already wired) | | no |

**Contracts to implement**
```ts
// scripts/generate-contracts.ts
export function generateOpenApi(): Promise<object>;         // app.inject GET /openapi.json, parsed
export function generateCanonicalEventSchema(): object;     // z.toJSONSchema(canonicalEventWireSchema) + $id + title
// when run directly (import.meta.main): write both files to contracts/
```

**Behavior and rules**
- The canonical schema gets
  `$id: "https://balance-service/contracts/canonical-event.v1.schema.json"` and
  `title: "Canonical balance event v1"`.
- Output must be deterministic (stable key order from the generators, no timestamps), so the
  drift test is reliable.
- The test regenerates both documents in memory and compares them with the checked-in files using
  `toEqual`. On a mismatch, the message says: "contracts changed: run `node scripts/generate-contracts.ts` and review the diff".
- `contracts/README.md`:
  - The versioning policy: additive changes (new optional fields or parameters, new enum values
    documented as extensible) stay in v1. Breaking changes ship as `/v2`, with v1 served for
    ≥ 6 months and marked with `Deprecation` and `Sunset` headers. The canonical event uses
    `schema_version`.
  - Who consumes each file (portal teams, the upstream payments team).

## Provides
- The checked-in contract files and the drift test.

## Acceptance criteria
- [ ] `node scripts/generate-contracts.ts` writes both files, and a second run produces no diff.
- [ ] The OpenAPI document lists the 13 `/v1` operations with their request and response schemas and the bearer security scheme.
- [ ] The JSON Schema validates the AC-1 example event (checked in the test with a small hand-written structural assertion, no new validator library) and rejects unknown properties (`additionalProperties: false`).
- [ ] Changing any route schema makes the drift test fail.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | openapi drift | generate vs file | equal |
| unit | schema drift | generate vs file | equal |
| unit | operations | parsed OpenAPI | 13 paths under `/v1` |
| unit | strictness | the schema's `data` variants | `additionalProperties: false` on each |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
