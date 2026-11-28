---
id: T-005
title: Implement the platform repository and fee-rule versioning (create, lookup in effect) with read-query stubs
milestone: M1
status: todo
depends_on: [T-003]
size: L
---

# T-005: Implement the platform repository and fee-rule versioning (create, lookup in effect) with read-query stubs

## Context
A **platform** must be registered by an operator before its events can be applied. Each platform
has an append-only history of **fee rule versions**: a platform default and, optionally, per-vendor
overrides. Each version takes effect from `effective_from` and is never edited. "Changing" a rule
means inserting a new version. When a payment is applied, the rule is chosen by the payment's
`occurred_at`, vendor override first. This task owns the `platform` and `fee_rule_version`
tables' write and lookup logic. Two read queries are created here as stubs with fixed signatures
and implemented later (T-029, T-039), so this module's `index.ts` never has to change.

## Objective
`createPlatform`, `createRuleVersion` and `findRuleInEffect` work against Postgres with all the
rules below, and `listRuleVersions` / `getEffectiveRule` exist as typed stubs.

## Scope
**In scope**
- `src/platforms/` (repository and index).
- `src/fee-rules/` (types, errors, create, lookup, stubs and index).
- Integration tests for everything implemented.

**Out of scope** (handled elsewhere: do not implement)
- HTTP routes → T-014 (platforms), T-015 (default rule), T-038 (override), T-029 (list), T-039 (effective rule)
- Parsing decimal strings and percentages → the routes, with T-002
- `listRuleVersions` body → T-029. `getEffectiveRule` body → T-039

## Inputs from dependencies
- T-003: `Db`, `Tx`, `Queryable`, `withTransaction`, `PageRequest`, `Page`, `toPage` from
  `src/db/index.ts`; `createTestDatabase()` from `test/support/db.ts`; tables:
  - `platform(platform_id PK, name, created_at, created_by)`
  - `vendor(platform_id, vendor_id, created_at, first_event_id NULL, PK(platform_id, vendor_id))`
  - `fee_rule_version(id uuid, platform_id, vendor_id NULL, rate_ppm int NULL 0..1e6, fixed_amounts jsonb '{}', effective_from, created_at, created_by, created_by_role IN ('platform_admin','operator'), idempotency_key NULL, request_hash NULL)`,
    `CHECK (rate_ppm IS NOT NULL OR vendor_id IS NOT NULL)`, FK `(platform_id, vendor_id) → vendor`,
    index `ix_fee_rule_lookup (platform_id, vendor_id, effective_from DESC, created_at DESC)`,
    unique `ux_fee_rule_idem (platform_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
- T-001: `Actor`, `Role` from `src/shared/identity.ts`; `NotImplementedError` from `src/shared/errors.ts`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/platforms/platform-repository.ts` | |
| create | `src/platforms/index.ts` | |
| create | `src/fee-rules/types.ts` | |
| create | `src/fee-rules/errors.ts` | |
| create | `src/fee-rules/create-rule-version.ts` | |
| create | `src/fee-rules/find-rule-in-effect.ts` | |
| create | `src/fee-rules/rule-mapper.ts` | row ↔ `FeeRuleVersion` (jsonb strings ↔ bigint) |
| create | `src/fee-rules/rule-list.ts` | **stub**, implemented by T-029 |
| create | `src/fee-rules/effective-rule.ts` | **stub**, implemented by T-039 |
| create | `src/fee-rules/index.ts` | exports everything below, including the stubs |
| create | `test/integration/platforms/platform-repository.test.ts` | |
| create | `test/integration/fee-rules/create-rule-version.test.ts` | |
| create | `test/integration/fee-rules/find-rule-in-effect.test.ts` | |

**Follow the pattern in:** `src/db/transaction.ts` (T-003): plain functions taking the DB handle
first, parameterized SQL only.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `pg@^8.23.1` | queries | no (already present) |

**Contracts to implement** (from the architecture; the DB handle is added as the first parameter,
which the architecture's signatures omit)
```ts
// src/platforms/platform-repository.ts
export interface Platform { platformId: string; name: string; createdAt: Date; createdBy: string }
export function createPlatform(db: Queryable, input: { platformId: string; name: string }, actor: Actor):
  Promise<{ created: boolean; platform: Platform }>;   // created=false when it already existed (returns the existing row)
export function getPlatform(db: Queryable, platformId: string): Promise<Platform | null>;
export function platformExists(db: Queryable, platformId: string): Promise<boolean>;

// src/fee-rules/types.ts
export interface FeeRule { versionId: string; ratePpm: number; fixedAmounts: Record<string, bigint> }
export interface FeeRuleVersion {
  id: string; platformId: string; vendorId: string | null;
  ratePpm: number | null;               // null = vendor override reverts to platform default
  fixedAmounts: Record<string, bigint>; // currency → minor units; missing currency = 0
  effectiveFrom: Date; createdAt: Date; createdBy: string; createdByRole: Role;
}
export interface CreateRuleInput {
  platformId: string;
  vendorId: string | null;              // null = platform default
  ratePpm: number | null;               // null only with vendorId (inherit default)
  fixedAmounts: Record<string, bigint>; // already converted to minor units by the caller
  effectiveFrom: Date | null;           // null = now
  idempotencyKey: string | null;
  requestHash: string | null;           // sha256 of the canonical request, computed by the route
}
export type RuleVendorFilter = { kind: 'defaults' } | { kind: 'all' } | { kind: 'vendor'; vendorId: string };
export interface RuleListKey { effectiveFrom: Date; createdAt: Date; id: string }

// src/fee-rules/errors.ts
export class PlatformNotFoundError extends Error { readonly platformId: string }
export class EffectiveFromInPastError extends Error {}   // message: "effective time cannot be in the past"
export class IdempotencyConflictError extends Error {}   // same key, different request
export class InvalidFeeRuleError extends Error {}        // e.g. ratePpm null on a platform default

// src/fee-rules/create-rule-version.ts
export const EFFECTIVE_FROM_TOLERANCE_MS = 5_000;
export function createRuleVersion(db: Db, input: CreateRuleInput, actor: Actor, now: Date): Promise<FeeRuleVersion>;

// src/fee-rules/find-rule-in-effect.ts
export function findRuleInEffect(tx: Queryable, platformId: string, vendorId: string, at: Date): Promise<FeeRule | null>;
// override first, then platform default

// src/fee-rules/rule-list.ts  (STUB: body `throw new NotImplementedError('listRuleVersions')`; T-029 implements)
export function listRuleVersions(db: Queryable, platformId: string, vendors: RuleVendorFilter,
  page: PageRequest<RuleListKey>): Promise<Page<FeeRuleVersion, RuleListKey>>;

// src/fee-rules/effective-rule.ts  (STUB: body `throw new NotImplementedError('getEffectiveRule')`; T-039 implements)
export function getEffectiveRule(db: Queryable, platformId: string, vendorId: string, at: Date):
  Promise<{ source: 'vendor_override' | 'platform_default'; rule: FeeRuleVersion;
            nextScheduled: FeeRuleVersion | null } | null>;
```

**Behavior and rules**
- **createPlatform:** `INSERT … ON CONFLICT (platform_id) DO NOTHING RETURNING *`. If no row was
  returned, select the existing one and return `created: false`. `created_by = actor.sub`.
- **createRuleVersion**, all inside one `withTransaction`:
  1. `ratePpm === null && vendorId === null` → `InvalidFeeRuleError`.
  2. `SELECT … FROM platform WHERE platform_id = $1 FOR UPDATE`. Missing → `PlatformNotFoundError`.
     The row lock serializes concurrent rule creation for the platform (needed by step 4).
  3. **Idempotency:** if `idempotencyKey` is set and a version with `(platform_id, idempotency_key)`
     exists: same `request_hash` → return the existing version unchanged; different hash →
     `IdempotencyConflictError`.
  4. `effectiveFrom = input.effectiveFrom ?? now`. If `effectiveFrom < now − 5 s`:
     - Allowed **only** when `actor.role === 'operator'`, `vendorId === null`, and the platform has
       **zero** `fee_rule_version` rows (the back-dating exception for a platform's first
       default rule; it lets operators fix AC-12/AC-13 and backfills). The architecture's OQ-3
       accepted this refinement of FR-21.
     - Otherwise throw `EffectiveFromInPastError` (AC-15).
  5. For an override, `INSERT INTO vendor (platform_id, vendor_id, first_event_id) VALUES ($1, $2, NULL) ON CONFLICT DO NOTHING`
     so the composite FK holds for vendors with no events yet.
  6. Insert the version with `created_at = now` (the passed clock value, not DB `now()`, so ties
     and tests are deterministic), `created_by = actor.sub`, `created_by_role = actor.role`
     (`vendor_admin` is never passed; the routes forbid it), `fixed_amounts` as
     `{"USD":"30"}` (minor units as **strings**), and the idempotency key and hash.
     If the insert hits `ux_fee_rule_idem` (`23505`, a concurrent request with the same key),
     re-run step 3.
- **findRuleInEffect(tx, platformId, vendorId, at)**:
  1. Override: `SELECT … WHERE platform_id=$1 AND vendor_id=$2 AND effective_from <= $3 ORDER BY effective_from DESC, created_at DESC LIMIT 1`.
     If found with `rate_ppm` not null → return it. If found with `rate_ppm` null (inherit) or
     not found → step 2.
  2. Default: same query with `vendor_id IS NULL`. Return it, or `null` when none.
  - When two versions share `effective_from`, the later `created_at` wins (the `ORDER BY`).
  - The fixed fee for a currency is `fixedAmounts[currency] ?? 0n` (the caller does this).
- Map rows to types in `rule-mapper.ts`. `fixed_amounts` values are parsed with `BigInt(string)`.
- Rule versions are never updated or deleted. There is no update function.

## Provides
- `src/platforms/index.ts`: `Platform`, `createPlatform`, `getPlatform`, `platformExists`.
- `src/fee-rules/index.ts`: `FeeRule`, `FeeRuleVersion`, `CreateRuleInput`, `RuleVendorFilter`,
  `RuleListKey`, `PlatformNotFoundError`, `EffectiveFromInPastError`, `IdempotencyConflictError`,
  `InvalidFeeRuleError`, `EFFECTIVE_FROM_TOLERANCE_MS`, `createRuleVersion`, `findRuleInEffect`,
  `listRuleVersions` (stub), `getEffectiveRule` (stub).
- The stub files `src/fee-rules/rule-list.ts` (owned next by T-029) and
  `src/fee-rules/effective-rule.ts` (owned next by T-039).

## Acceptance criteria
- [ ] P1 rule 10% + 0.30 USD effective 2026-11-01, then 8% + 0.30 effective 2026-12-01 00:00Z: `findRuleInEffect` at 2026-11-30T23:59Z returns 100000 ppm and at 2026-12-01T00:01Z returns 80000 ppm (AC-14).
- [ ] With `now = 2026-11-25T00:00Z`, a platform admin creating a rule with `effectiveFrom = 2026-11-20T00:00Z` gets `EffectiveFromInPastError` (AC-15).
- [ ] An operator can back-date the **first** default rule of a platform that has no versions. The same request on a platform with a version → `EffectiveFromInPastError`.
- [ ] V1 override 5% + 0 → `findRuleInEffect(P1, V1)` returns 50000 ppm, and `findRuleInEffect(P1, V2)` returns the default (AC-16 lookup).
- [ ] A repeated idempotency key with the same hash returns the same version ID. A different hash throws `IdempotencyConflictError`.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | create platform | `createPlatform(P1)` twice | `created: true`, then `created: false` with the same row |
| integration | rule by time | the AC-14 rules | 100000 at 11-30 23:59Z, 80000 at 12-01 00:01Z, `null` before 2026-11-01 |
| integration | same effective_from | two defaults at the same time, `now` 1 ms apart | the later `created_at` wins |
| integration | override first | default 10%, V1 override 5% | V1 → 50000, V2 → 100000 |
| integration | inherit | V1 override 5% at t1, inherit (`ratePpm null`) at t2 | at t2+ → default 100000. Between t1 and t2 → 50000 |
| integration | override creates vendor | override for unseen V9 | a `vendor` row with `first_event_id NULL` |
| integration | past (admin) | admin, effectiveFrom = now − 6 s | `EffectiveFromInPastError` |
| integration | tolerance | admin, effectiveFrom = now − 4 s | created |
| integration | back-date first | operator, no versions, effectiveFrom = now − 30 days | created |
| integration | back-date not first | operator, one version exists | `EffectiveFromInPastError` |
| integration | back-date override | operator, override, past | `EffectiveFromInPastError` |
| integration | unknown platform | P404 | `PlatformNotFoundError` |
| integration | default without rate | `vendorId null`, `ratePpm null` | `InvalidFeeRuleError` |
| integration | idempotent replay | key K, hash H twice | the same `id`, one row |
| integration | key reuse | key K, hash H then H2 | `IdempotencyConflictError` |
| integration | fixed amounts round-trip | `{ USD: 30n, EUR: 25n }` | stored `{"USD":"30","EUR":"25"}`, read back as bigint |
| unit | stubs | call `listRuleVersions`, `getEffectiveRule` | reject with `NotImplementedError` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
