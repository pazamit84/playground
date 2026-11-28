---
id: T-003
title: Add the Postgres pool, transaction helper, migration runner, test-database fixture and the platform/fee-rule schema
milestone: M1
status: todo
depends_on: [T-001]
size: M
---

# T-003: Add the Postgres pool, transaction helper, migration runner, test-database fixture and the platform/fee-rule schema

## Context
The service stores everything in one PostgreSQL 16 database. SQL is hand-written in repository
modules on the `pg` driver, with no ORM. Schema changes are SQL migrations run by
`node-pg-migrate`. Integration tests run against a real Postgres started by Testcontainers. This
task creates that foundation and the first migration (`platform`, `vendor`, `fee_rule_version`).
The ledger tables come in T-004.

## Objective
Repository code can open a pool, run a transaction and page through keyset results. `npm run
migrate` applies migrations, and every integration test gets its own freshly migrated database in
well under a second.

## Scope
**In scope**
- `src/db/pool.ts`, `src/db/transaction.ts`, `src/db/page.ts`, `src/db/migrate.ts`, `src/db/index.ts`.
- `migrations/0001_platform-and-fee-rules.sql`.
- `test/setup/global-setup.ts`, `test/support/db.ts`, and adding `globalSetup` to `vitest.config.ts`.

**Out of scope** (handled elsewhere: do not implement)
- Ledger, balance, aggregate and event tables (migration 0002) → T-004
- DB roles, grants and append-only triggers (migration 0003) → T-030
- Reconciliation tables (migration 0004) → T-031
- Platform and fee-rule repositories → T-005

## Inputs from dependencies
| From | Module path | Names used |
|------|-------------|------------|
| T-001 | `package.json` | `pg`, `@types/pg`, `node-pg-migrate`, `testcontainers`, `@testcontainers/postgresql`, `vitest` (installed); the `migrate` script |
| T-001 | `vitest.config.ts` | the config (no `globalSetup` yet) |
| T-001 | `src/shared/logger.ts` | `Logger`, `createLogger` |

- `npm run migrate` runs `node-pg-migrate up --migrations-dir migrations` and reads `DATABASE_URL`.
- `npm run check` already includes `biome check .`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/db/pool.ts` | |
| create | `src/db/transaction.ts` | |
| create | `src/db/page.ts` | |
| create | `src/db/migrate.ts` | programmatic runner, used by tests |
| create | `src/db/index.ts` | re-exports |
| create | `migrations/0001_platform-and-fee-rules.sql` | |
| create | `test/setup/global-setup.ts` | |
| create | `test/support/db.ts` | |
| create | `test/integration/db/foundation.test.ts` | |
| modify | `vitest.config.ts` | add `globalSetup: ['test/setup/global-setup.ts']` |

**Follow the pattern in:** `src/config/env.ts` (T-001) for module style.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `pg@^8.23.1` | `Pool`, `PoolClient`, `types.setTypeParser` | no (already present) |
| `node-pg-migrate@^9.0.0` | SQL migrations, CLI and programmatic `runner` | no (already present) |
| `@testcontainers/postgresql@^12.2.2` | `PostgreSqlContainer('postgres:16-alpine')` | no (already present) |

**Contracts to implement** (do not change; every repository task uses them)
```ts
// src/db/pool.ts
import type { Pool, PoolClient } from 'pg';
import type { Logger } from '../shared/logger.ts';
export type Db = Pool;
export type Tx = PoolClient;                 // a client inside BEGIN … COMMIT
export type Queryable = Pool | PoolClient;
export function createPool(options: {
  databaseUrl: string; poolSize: number;
  statementTimeoutMs?: number;               // default 5000
  lockTimeoutMs?: number;                    // default 2000
  connectTimeoutMs?: number;                 // default 3000
  logger?: Logger;                           // from src/shared/logger.ts; default createLogger({ level: 'error', name: 'db' })
}): Pool;

// src/db/transaction.ts
export function withTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T>;
export function withReadOnlySnapshot<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T>; // BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY

// src/db/page.ts
export interface PageRequest<K> { limit: number; after: K | null }
export interface Page<T, K> { items: T[]; nextKey: K | null }
export function toPage<T, K>(rows: T[], limit: number, keyOf: (row: T) => K): Page<T, K>;
// rows were fetched with LIMIT limit + 1. Returns the first `limit` rows, and nextKey = keyOf(last returned row) when an extra row existed, else null

// src/db/migrate.ts
export function runMigrations(databaseUrl: string): Promise<void>; // node-pg-migrate runner, dir 'migrations', direction 'up', table 'pgmigrations', all pending

// test/support/db.ts
export interface TestDatabase { pool: Pool; url: string; drop(): Promise<void> }
export function createTestDatabase(): Promise<TestDatabase>; // a fresh DB cloned from the migrated template
```

**Behavior and rules**
- `pg` returns `int8` as a string by default. In `pool.ts`, at module load, call
  `types.setTypeParser(types.builtins.INT8, (v) => BigInt(v))`, so every `bigint` column arrives
  as a JS `bigint`. `numeric` (for example the result of `SUM(bigint)`) stays a string, and
  callers convert it with `BigInt(value)`. Document this in a comment.
- `createPool` sets `max: poolSize`, `connectionTimeoutMillis: connectTimeoutMs`,
  `statement_timeout: statementTimeoutMs` and `lock_timeout: lockTimeoutMs`. TLS comes from the
  URL (`sslmode=verify-full` in production). Register `pool.on('error', …)` so idle-client errors
  don't crash the process. Log them with `logger.error({ err }, 'idle postgres client error')`.
  Biome's `noConsole` rule forbids `console` in `src/`, and the role entrypoints (T-018) pass
  their own logger.
- `withTransaction`: `connect` → `BEGIN` (READ COMMITTED) → `fn` → `COMMIT`. On any throw:
  `ROLLBACK`, then rethrow the original error. If `ROLLBACK` itself fails, call
  `client.release(err)` so the broken connection is destroyed. Otherwise always `release()`.
- **Migrations** are SQL files `migrations/NNNN_<kebab-name>.sql` with `-- Up Migration` and
  `-- Down Migration` sections (node-pg-migrate's SQL format). The numbers are reserved in the
  plan: 0001 (this task), 0002 (T-004), 0003 (T-030) and 0004 (T-031). Never renumber.
- **Test fixture:**
  - `global-setup.ts` starts one `postgres:16-alpine` container for the whole run and runs
    `runMigrations` into a database named `balance_template`. It then closes every connection to
    it, and passes the admin URL and the template name to tests with vitest's
    `provide('pgAdminUrl', …)` and `provide('pgTemplateDb', 'balance_template')`. Declare the
    types with `declare module 'vitest' { export interface ProvidedContext { pgAdminUrl: string; pgTemplateDb: string } }`.
    Stop the container in `teardown`.
  - `createTestDatabase()` reads them with `inject`, runs `CREATE DATABASE "t_<random hex 12>"
    TEMPLATE balance_template`, and returns a `createPool` pool (pool size 5) on it. `drop()` ends
    the pool and runs `DROP DATABASE … WITH (FORCE)`.
  - Unit tests that never call `createTestDatabase` still work, but the container starts once per
    run (a few seconds).
- **Migration 0001** (exact DDL):
```sql
-- Up Migration
CREATE TABLE platform (
  platform_id text PRIMARY KEY CHECK (platform_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  text NOT NULL
);

CREATE TABLE vendor (
  platform_id    text NOT NULL REFERENCES platform (platform_id),
  vendor_id      text NOT NULL CHECK (vendor_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  first_event_id text,                                   -- null when created by a fee-rule override
  PRIMARY KEY (platform_id, vendor_id)
);

CREATE TABLE fee_rule_version (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_id     text NOT NULL REFERENCES platform (platform_id),
  vendor_id       text,                                  -- null = platform default
  rate_ppm        integer CHECK (rate_ppm BETWEEN 0 AND 1000000),
  fixed_amounts   jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(fixed_amounts) = 'object'),
  effective_from  timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      text NOT NULL,
  created_by_role text NOT NULL CHECK (created_by_role IN ('platform_admin', 'operator')),
  idempotency_key text,
  request_hash    text,
  CHECK (rate_ppm IS NOT NULL OR vendor_id IS NOT NULL),
  FOREIGN KEY (platform_id, vendor_id) REFERENCES vendor (platform_id, vendor_id)
);
-- MATCH SIMPLE: the composite FK is not checked when vendor_id is null (platform default)

CREATE INDEX ix_fee_rule_lookup ON fee_rule_version (platform_id, vendor_id, effective_from DESC, created_at DESC);
CREATE UNIQUE INDEX ux_fee_rule_idem ON fee_rule_version (platform_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Down Migration
DROP TABLE fee_rule_version;
DROP TABLE vendor;
DROP TABLE platform;
```

## Provides
- `Db`, `Tx`, `Queryable`, `createPool`, `withTransaction`, `withReadOnlySnapshot`, `PageRequest`,
  `Page`, `toPage` and `runMigrations` from `src/db/index.ts`. Importing `src/db/index.ts` installs
  the `int8 → bigint` parser.
- `createTestDatabase()` from `test/support/db.ts` for every integration test.
- Tables `platform`, `vendor` and `fee_rule_version` with the indexes above.
- The migration numbering rule (0002 → T-004, 0003 → T-030, 0004 → T-031).

## Acceptance criteria
- [ ] `DATABASE_URL=… npm run migrate` applies 0001 on an empty Postgres 16, and `npm run migrate:down` reverts it.
- [ ] Two test files each calling `createTestDatabase()` get isolated databases with the schema applied.
- [ ] `SELECT 1::bigint` returns a JS `bigint` through `createPool`.
- [ ] `withTransaction` commits on success and rolls back on throw, rethrowing the original error.
- [ ] Inserting a fee rule with `vendor_id NULL` and `rate_ppm NULL` violates the check constraint.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | bigint parsing | `SELECT 9007199254740993::bigint AS v` | `v === 9007199254740993n` |
| integration | commit | insert a platform inside `withTransaction` | the row is visible afterwards |
| integration | rollback | insert, then throw `new Error('boom')` | the row is absent, the error `boom` is rethrown, the client is released (pool `totalCount` doesn't grow) |
| integration | read-only snapshot | `INSERT` inside `withReadOnlySnapshot` | Postgres error `25006` |
| integration | rule check | `rate_ppm NULL`, `vendor_id NULL` | check violation `23514` |
| integration | idempotency index | two rules with the same `(platform_id, idempotency_key)` | unique violation `23505` |
| integration | isolation | two `createTestDatabase()` calls | different names, and a row inserted in one isn't in the other |
| unit | toPage | 3 rows, limit 2 | 2 items, `nextKey` = key of the 2nd row. 2 rows, limit 2 → `nextKey null` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
