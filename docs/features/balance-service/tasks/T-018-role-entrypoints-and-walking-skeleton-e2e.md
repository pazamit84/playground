---
id: T-018
title: Wire the worker and api entrypoints, add the Dockerfile and prove the walking skeleton end to end
milestone: M1
status: todo
depends_on: [T-009, T-010, T-013, T-014, T-015, T-016, T-017]
size: M
---

# T-018: Wire the worker and api entrypoints, add the Dockerfile and prove the walking skeleton end to end

## Context
The service is one codebase that runs as two process roles. The **worker** consumes SQS and runs
the jobs, and the **api** serves `/v1`. This task wires every M1 module into those two
entrypoints and packages them in one container image. It then proves the walking skeleton: a
payment published to SQS becomes a balance readable through the API, and a redelivered message
changes nothing. It closes milestone M1.

## Objective
`npm run start:worker` and `npm run start:api` start cleanly from `dist/`, and the E2E test shows
AC-1 and AC-9 through real SQS (LocalStack), Postgres and HTTP.

## Scope
**In scope**
- `src/worker/main.ts`, `src/api/main.ts`, `Dockerfile`, `.dockerignore`.
- `test/e2e/walking-skeleton.test.ts`.
- A "Running the service" section in `README.md` (environment variables, migration, both roles).

**Out of scope** (handled elsewhere: do not implement)
- OpenTelemetry bootstrap and metrics wiring → T-033 (it later modifies both mains, the Dockerfile and `package.json`)
- Infrastructure (ECS task definitions, RDS, SQS, IAM): outside this plan
- Refund and payout handling → M2

## Inputs from dependencies
- T-001: `loadConfig()` → `Config` (`databaseUrl`, `dbPoolSize`, `awsRegion`, `sqsQueueUrl`,
  `sqsEndpoint`, `workerConcurrency`, `ingestionEnabled`, `httpPort`, `logLevel`, `oidc.*`),
  `ConfigError`, `createLogger`, `systemClock`. The scripts `start:api` → `node dist/api/main.js`
  and `start:worker` → `node dist/worker/main.js`.
- T-003: `createPool(...)` (`src/db/index.ts`), `createTestDatabase()`.
- T-009: `createEventProcessor({ db, clock, logger })` (`src/ledger/index.ts`).
- T-010: `createSqsEventSource({ queueUrl, region, endpoint })`, `runConsumer({ source, mapper, processor, concurrency, signal, clock, logger })`,
  `identityMapper` (`src/ingestion/index.ts`); `startSqs()` (`test/support/localstack.ts`).
- T-012: `buildServer({ deps, authenticator })` (`src/api/server.ts`); `createTestApi`, `bearer`
  (`test/support/api.ts`).
- T-013: `createJwtAuthenticator({ issuer, audience, jwksUrl, claimNames })` (`src/api/auth.ts`).
- T-014, T-015, T-016: working `POST /v1/platforms`, `POST /v1/platforms/{p}/fee-rules`,
  `GET /v1/platforms/{p}/vendors/{v}/balances`.
- T-017: `startScheduler(createJobs(), { db, clock, logger, processor })` → `{ stop() }`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/worker/main.ts` | |
| create | `src/api/main.ts` | |
| create | `Dockerfile` | |
| create | `.dockerignore` | `node_modules`, `dist`, `.git`, `test`, `docs` |
| create | `test/e2e/walking-skeleton.test.ts` | |
| modify | `README.md` | add "Running the service" |

**Follow the pattern in:** `test/integration/ingestion/sqs-event-source.test.ts` (T-010) for LocalStack setup.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```ts
// src/worker/main.ts and src/api/main.ts each export a start function (used by tests) and call it when run directly
export function startWorker(config: Config): Promise<{ stop(): Promise<void> }>;
export function startApi(config: Config): Promise<{ stop(): Promise<void>; address: string }>;
// bottom of each file: if (import.meta.main) { … start, then stop on SIGTERM/SIGINT, exit 0; on ConfigError log and exit 1 }
```

**Behavior and rules**
- **Worker:**
  1. `config = loadConfig()`. `sqsQueueUrl` is required when `ingestionEnabled`; otherwise exit 1
     with a clear message.
  2. Create the logger, `createPool({ databaseUrl, poolSize: dbPoolSize })` and the processor.
  3. Always start the scheduler (jobs run even when ingestion is off).
  4. If `ingestionEnabled`, start `runConsumer` with `concurrency = workerConcurrency`. Otherwise
     log `"ingestion disabled (INGESTION_ENABLED=false)"`.
  5. `stop()`: abort the consumer's signal, await it, `scheduler.stop()`, `pool.end()`.
- **Api:**
  1. `oidc.issuer` and `oidc.jwksUrl` are required, otherwise exit 1.
  2. Create the pool, the processor (needed by the reprocess route), the authenticator and
     `buildServer(...)`.
  3. `listen({ host: '0.0.0.0', port: httpPort })`.
  4. `stop()`: `app.close()` (drains in-flight requests), then `pool.end()`.
- Use `import.meta.main` (Node ≥ 24.2) for the "run directly" check.
- **Dockerfile:** multi-stage on `node:26-alpine`.
  - Build stage: `npm ci`, `npm run build`.
  - Runtime stage: `npm ci --omit=dev`, copy `dist/` and `migrations/`, run as user `node`,
    `ENV NODE_ENV=production`, `EXPOSE 8080`, and `CMD ["node", "dist/api/main.js"]`. The worker
    runs the same image with the command `node dist/worker/main.js`.
  - Migrations run with `npx node-pg-migrate up --migrations-dir migrations` as a one-off task
    using the migrator credentials.
- **E2E test** (`test/e2e/walking-skeleton.test.ts`): `createTestDatabase()`, `startSqs()` + a
  queue, an in-process consumer (real `createSqsEventSource` with `waitTimeSeconds: 1`, real
  processor) and `createTestApi(pool, { clock: systemClock })`. Both the consumer and the API
  use the system clock here, because real SQS timestamps are involved. Then:
  1. An operator `POST /v1/platforms { platform_id: 'P1', name: 'P1' }` → 201.
  2. An operator `POST /v1/platforms/P1/fee-rules { percentage: '10', fixed_amounts: { USD: '0.30' }, effective_from: <1 h ago> }`
     → 201 (back-dated first rule).
  3. Send the AC-1 payment (100.00 USD, V1, `occurred_at` = now) to the queue.
  4. Poll `GET /v1/platforms/P1/vendors/V1/balances` as vendor_admin P1/V1 every 200 ms, for up
     to 10 s, until USD = `"89.70"` (AC-1).
  5. Send the **same** message body again. Wait until the queue is empty (`ApproximateNumberOfMessages = 0` and not in flight).
     The balance is still `"89.70"`, and there are exactly 2 `ledger_entry` rows (AC-9).
  6. Stop the consumer and drop the database.

## Provides
- `startWorker`, `startApi` and the runnable entrypoints. T-033 adds telemetry to both mains.
- A `Dockerfile` that T-033 extends with the instrumentation flag.

## Acceptance criteria
- [ ] AC-1 end to end: publish → balance 89.70 USD visible via the API within 10 s.
- [ ] AC-9 end to end: the same message again leaves the balance and the ledger unchanged.
- [ ] `npm run build && DATABASE_URL=… npm run start:worker` with `INGESTION_ENABLED=false` starts, logs that ingestion is disabled, and exits 0 on SIGTERM.
- [ ] `start:api` without `OIDC_ISSUER` exits 1 with a message naming the variable.
- [ ] `docker build .` succeeds.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| e2e | walking skeleton | steps 1–6 above | 89.70, then still 89.70 with 2 ledger rows |
| integration | worker start/stop | `startWorker` with ingestion off against a test DB | resolves, `stop()` resolves |
| integration | api start/stop | `startApi` with a dummy JWKS URL and port 0 | `/healthz` 200 via `address`, `stop()` resolves |
| unit | config errors | `startApi` config without `oidc.issuer` | rejects with an error naming `OIDC_ISSUER` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
