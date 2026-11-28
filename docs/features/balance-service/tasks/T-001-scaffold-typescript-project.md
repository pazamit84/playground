---
id: T-001
title: Scaffold the TypeScript project with all dependencies, config loader, logger, lint/format and CI
milestone: M1
status: todo
depends_on: []
size: M
---

# T-001: Scaffold the TypeScript project with all dependencies, config loader, logger, lint/format and CI

## Context
The repository has no application code yet: only docs, a Node `.gitignore` and a one-line
`README.md`. The balance service is one TypeScript package at the repository root (`package.json`,
`src/`, `test/`, `migrations/`, `scripts/`). This task creates the package and the shared
building blocks every other task imports. It is the **only** task that adds libraries to
`package.json`, so that parallel tasks never collide on the manifest or the lock file.

## Objective
`npm ci && npm run check` (Biome lint and format check, type-check, build, tests) succeeds on a fresh clone and in CI, and
`loadConfig()`, `createLogger()`, the `Clock` and the shared error and identity types exist.

## Scope
**In scope**
- `package.json` with every library below, `package-lock.json`, `tsconfig.json`,
  `tsconfig.build.json`, `vitest.config.ts`, `.nvmrc`, `biome.json` (linter and formatter).
- `src/config/env.ts` (the complete environment schema of the service).
- `src/shared/clock.ts`, `src/shared/logger.ts`, `src/shared/errors.ts`, `src/shared/identity.ts`.
- `.github/workflows/ci.yml`.
- `README.md`: a "Development" section.
- `.gitignore`: add `dist/`.

**Out of scope** (handled elsewhere: do not implement)
- Database pool, migrations runner and the Testcontainers global setup → T-003 (it also adds
  `globalSetup` to `vitest.config.ts`)
- Role entrypoints (`src/worker/main.ts`, `src/api/main.ts`), Dockerfile → T-018
- OpenTelemetry bootstrap and the `--import` flag on the start scripts → T-033

## Inputs from dependencies
None.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `package.json` | see below |
| create | `package-lock.json` | from `npm install` |
| create | `tsconfig.json` | type-check config for `src`, `test`, `scripts` |
| create | `tsconfig.build.json` | emit config for `src` only → `dist/` |
| create | `vitest.config.ts` | |
| create | `biome.json` | linter + formatter config, exactly as below |
| create | `.nvmrc` | `26` |
| create | `src/config/env.ts` | |
| create | `src/shared/clock.ts` | |
| create | `src/shared/logger.ts` | |
| create | `src/shared/errors.ts` | |
| create | `src/shared/identity.ts` | |
| create | `test/unit/config/env.test.ts` | |
| create | `test/unit/shared/clock.test.ts` | |
| create | `.github/workflows/ci.yml` | |
| modify | `README.md` | add a "Development" section |
| modify | `.gitignore` | add `dist/` |

**Follow the pattern in:** nothing exists yet. This task sets the conventions below for every
later task.

**Libraries** (add all of them to `package.json` in this task, at exactly these ranges)
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `typescript@^7.0.2` (dev) | compiler and type-check | yes |
| `@types/node` (dev), latest `26.x` release | Node API types | yes. **Not in the architecture's library table.** DefinitelyTyped, the same source as `@types/pg`. Flagged in plan.md for the reviewer |
| `fastify@^5.12.8` | HTTP server (T-012) | yes |
| `zod@^4.6.7` | validation, env config | yes |
| `@fastify/swagger@^9.9.5` | OpenAPI (T-012) | yes |
| `@fastify/rate-limit@^11.3.0` | rate limiting (T-012) | yes |
| `pg@^8.23.1`, `@types/pg@^8.23.1` (dev) | Postgres driver (T-003) | yes |
| `node-pg-migrate@^9.0.0` | migrations (T-003) | yes |
| `@aws-sdk/client-sqs@^3.1178.0` | SQS (T-010) | yes |
| `jose@^6.2.18` | JWT (T-013) | yes |
| `pino@^10.4.0` | logging (this task) | yes |
| `@opentelemetry/sdk-node@^0.301.2`, `@opentelemetry/api@~1.10.0`, `@opentelemetry/exporter-prometheus@^0.301.2`, `@opentelemetry/auto-instrumentations-node@^0.83.1` | metrics and traces (T-033) | yes |
| `vitest@^5.1.2` (dev) | tests | yes |
| `testcontainers@^12.2.2`, `@testcontainers/postgresql@^12.2.2`, `@testcontainers/localstack@^12.2.2` (dev) | real Postgres and SQS in tests | yes |
| `autocannon@^9.0.0` (dev) | HTTP load tests (T-037) | yes |
| `@biomejs/biome@2.6.9` (dev), **exact pin** (`npm i -D -E`) | linter and formatter (this task) | yes. **Not in the architecture's library table: chosen by the user (plan D-1).** 27.7M/wk, 26k★, 2.6.9 on 2026-11-24, Biome org (5 npm maintainers), no advisories, MIT OR Apache-2.0. Pinned exactly because formatter output and nursery rules can change between minor releases. Upgrades are deliberate PRs that reformat in one commit |

No other library may be added. Every later task lists the libraries it uses as "already present".

**`package.json`** (required fields; the scripts are a contract other tasks rely on)
```json
{
  "name": "balance-service",
  "private": true,
  "type": "module",
  "engines": { "node": ">=26" },
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "test": "vitest run",
    "test:watch": "vitest",
    "migrate": "node-pg-migrate up --migrations-dir migrations",
    "migrate:down": "node-pg-migrate down --migrations-dir migrations",
    "start:api": "node dist/api/main.js",
    "start:worker": "node dist/worker/main.js",
    "lint": "biome lint .",
    "format": "biome format --write .",
    "fix": "biome check --write .",
    "check": "biome check . && npm run typecheck && npm run build && npm test"
  }
}
```

**TypeScript conventions** (`tsconfig.json`)
- `strict: true`, `noUncheckedIndexedAccess: true`, `target: "es2024"`, `module: "nodenext"`,
  `moduleResolution: "nodenext"`, `verbatimModuleSyntax: true`, `erasableSyntaxOnly: true`,
  `allowImportingTsExtensions: true`, `rewriteRelativeImportExtensions: true`, `skipLibCheck: true`,
  `types: ["node"]`, `include: ["src", "test", "scripts", "vitest.config.ts"]`.
- `tsconfig.build.json` extends it with `rootDir: "src"`, `outDir: "dist"`, `include: ["src"]`,
  `noEmit: false`.
- **Relative imports use the `.ts` extension** (`import { x } from './clock.ts'`). `tsc` rewrites
  them to `.js` on emit, and Node 26 can also run `.ts` files directly (type stripping), which the
  scripts in `scripts/` rely on.
- `erasableSyntaxOnly` forbids `enum`, `namespace` and constructor parameter properties. Use
  union types and `as const` objects.

**`biome.json`** (copy exactly; verified against Biome 2.6.9)
```json
{
  "$schema": "./node_modules/@biomejs/biome/configuration_schema.json",
  "vcs": { "enabled": true, "clientKind": "git", "useIgnoreFile": true },
  "files": { "includes": ["**", "!contracts"] },
  "formatter": { "enabled": true, "indentStyle": "space", "indentWidth": 2, "lineWidth": 100 },
  "javascript": {
    "formatter": { "quoteStyle": "single", "semicolons": "always", "trailingCommas": "all" }
  },
  "assist": { "actions": { "source": { "organizeImports": "on" } } },
  "linter": {
    "enabled": true,
    "domains": { "types": "recommended" },
    "rules": {
      "recommended": true,
      "correctness": { "useImportExtensions": "error" },
      "nursery": { "noFloatingPromises": "error", "noMisusedPromises": "error" },
      "style": { "noNonNullAssertion": "error" },
      "suspicious": { "noConsole": "error", "noExplicitAny": "error" }
    }
  },
  "overrides": [
    {
      "includes": ["scripts/**", "test/**"],
      "linter": { "rules": { "suspicious": { "noConsole": "off" } } }
    }
  ]
}
```
- `useIgnoreFile` makes Biome skip everything in `.gitignore` (`node_modules/`, `dist/`).
  Biome skips `package-lock.json` on its own. `contracts/` is excluded because T-036 generates
  those files and a drift test compares them byte for byte. SQL migrations and Markdown aren't
  processed by Biome.
- **Why these rules are errors:**
  - `noFloatingPromises` and `noMisusedPromises`: an un-awaited database or SQS call can ack a
    message before its transaction commits, which breaks exactly-once processing.
  - `noConsole`: `src/` logs through pino only (`createLogger`). `scripts/` and `test/` may
    print to the console.
  - `useImportExtensions`: enforces the `.ts` relative-import convention below.
  - `noExplicitAny` and `noNonNullAssertion`: they would undo `strict` and
    `noUncheckedIndexedAccess`.
- A `// biome-ignore <rule>: <reason>` comment needs a real reason and is reviewed like code.
  Never lower a rule's level in `biome.json` to make a task pass.

**`vitest.config.ts`**: `test.include = ['test/**/*.test.ts']`, `testTimeout: 30_000`,
`hookTimeout: 120_000`, `pool: 'forks'`. Test layout: `test/unit/**` for pure code,
`test/integration/**` for Postgres and LocalStack, `test/e2e/**`, `test/support/**` for helpers.

**Contracts to implement** (do not change; later tasks import these exact names)
```ts
// src/shared/identity.ts
export type Role = 'platform_admin' | 'vendor_admin' | 'operator';
export const ROLES: readonly Role[] = ['platform_admin', 'vendor_admin', 'operator'];
export interface Actor { readonly sub: string; readonly role: Role }

// src/shared/clock.ts
export interface Clock { now(): Date }
export const systemClock: Clock;
export interface TestClock extends Clock { set(date: Date): void; advance(ms: number): void }
export function createTestClock(start: Date): TestClock;   // returns copies, never the internal Date

// src/shared/errors.ts
export class NotImplementedError extends Error {}          // message: "<what> is not implemented yet"

// src/shared/logger.ts
import type { Logger } from 'pino';
export type { Logger };
export function createLogger(options: { level: string; name: string }): Logger;
// pino JSON to stdout. redact: ['authorization', '*.authorization', 'req.headers.authorization',
//   'payload', '*.payload'] with censor '[redacted]'.

// src/config/env.ts
export interface Config {
  databaseUrl: string;                       // DATABASE_URL (required)
  dbPoolSize: number;                        // DB_POOL_SIZE, int 1..100, default 20
  awsRegion: string;                         // AWS_REGION, default 'us-east-1'
  sqsQueueUrl: string | null;                // SQS_QUEUE_URL, required by the worker only
  sqsEndpoint: string | null;                // SQS_ENDPOINT, set only for LocalStack
  workerConcurrency: number;                 // WORKER_CONCURRENCY, int 1..64, default 16
  ingestionEnabled: boolean;                 // INGESTION_ENABLED 'true'|'false', default false
  readApiPlatforms: '*' | ReadonlySet<string>; // READ_API_PLATFORMS: '' (default) = empty set, '*' = all, else comma-separated IDs (trimmed)
  httpPort: number;                          // PORT, default 8080
  metricsPort: number;                       // METRICS_PORT, default 9464
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'; // LOG_LEVEL, default 'info'
  oidc: {
    issuer: string | null;                   // OIDC_ISSUER, required by the api role only
    audience: string;                        // OIDC_AUDIENCE, default 'balance-service'
    jwksUrl: string | null;                  // OIDC_JWKS_URL, required by the api role only
    claimRole: string;                       // JWT_CLAIM_ROLE, default 'role'
    claimPlatformId: string;                 // JWT_CLAIM_PLATFORM_ID, default 'platform_id'
    claimVendorId: string;                   // JWT_CLAIM_VENDOR_ID, default 'vendor_id'
  };
}
export class ConfigError extends Error {}    // message lists every invalid variable
export function loadConfig(env?: NodeJS.ProcessEnv): Config;  // default process.env
```

**Behavior and rules**
- `loadConfig` validates with one zod object schema and throws `ConfigError` listing **all**
  problems, e.g. `"Invalid configuration: DATABASE_URL is required; DB_POOL_SIZE must be an integer between 1 and 100"`.
- Booleans accept only `true` or `false` (case-insensitive). Anything else is an error.
- Feature flags (`INGESTION_ENABLED`, `READ_API_PLATFORMS`) are read **once at startup**. The
  architecture's 30 s refresh from SSM needs `@aws-sdk/client-ssm`, which isn't in the library
  list. ECS injects the SSM values as environment variables, and a change takes effect on the next
  rolling restart. This is a plan decision (see plan.md).
- The quality gate is Biome (lint + format check) + `tsc` strict + tests, all run by `npm run check`
  (plan decision D-1). Every file this task creates must already pass `biome check`.
- CI (`.github/workflows/ci.yml`): on `pull_request` and `push` to `main`, `ubuntu-latest`,
  `actions/setup-node` with `node-version-file: .nvmrc` and `cache: npm`, then `npm ci`,
  `npx biome ci .` (read-only lint + format check with CI annotations), `npm run typecheck`, `npm run build`, `npm test`. Docker is available on the runner for
  Testcontainers.
- README "Development" section: prerequisites (Node 26, Docker), `npm ci`, `npm run check`,
  `npm run fix` (apply Biome's safe fixes and formatting), the editor tip to install the Biome
  extension with format-on-save, and the test folder layout.

## Provides
- `npm run build | typecheck | test | lint | format | fix | migrate | migrate:down | start:api | start:worker | check`.
- `biome.json`: the lint rules and code style every later task must pass. Later tasks don't edit it.
- Every library in the table, installed at the stated ranges.
- `Config`, `ConfigError`, `loadConfig` from `src/config/env.ts`.
- `Clock`, `systemClock`, `TestClock`, `createTestClock` from `src/shared/clock.ts`.
- `Logger`, `createLogger` from `src/shared/logger.ts`.
- `NotImplementedError` from `src/shared/errors.ts`.
- `Role`, `ROLES`, `Actor` from `src/shared/identity.ts`.
- Conventions: `.ts` relative import extensions, tests under `test/{unit,integration,e2e,support}`.

## Acceptance criteria
- [ ] `npm ci && npm run check` passes locally and in the CI workflow.
- [ ] `package.json` contains exactly the libraries and ranges in the table, and the scripts above.
- [ ] `npx biome ci .` passes, and CI runs it before the type-check.
- [ ] `biome.json` matches the config above, and a deliberate floating promise in `src/` makes `npm run check` fail (try locally, don't commit it).
- [ ] `loadConfig({ DATABASE_URL: 'postgres://x' })` returns every default listed in the contract.
- [ ] `loadConfig({})` throws `ConfigError` mentioning `DATABASE_URL`.
- [ ] `README.md` explains how to install, run checks and where tests live.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | defaults | `{ DATABASE_URL: 'postgres://x' }` | `dbPoolSize 20`, `workerConcurrency 16`, `ingestionEnabled false`, `readApiPlatforms` empty set, `httpPort 8080`, `metricsPort 9464`, `oidc.audience 'balance-service'`, claim names `role`/`platform_id`/`vendor_id` |
| unit | allowlist all | `READ_API_PLATFORMS='*'` | `'*'` |
| unit | allowlist list | `READ_API_PLATFORMS=' P1, P2 '` | set `{P1, P2}` |
| unit | bad boolean | `INGESTION_ENABLED='yes'` | `ConfigError` naming `INGESTION_ENABLED` |
| unit | several errors | no `DATABASE_URL`, `DB_POOL_SIZE='0'` | one `ConfigError` naming both |
| unit | test clock | `createTestClock(2026-11-25T10:00Z)`, `advance(1000)` | `now()` = 10:00:01Z. Mutating the returned Date doesn't change the clock |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
