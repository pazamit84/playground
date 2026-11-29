# playground

## Development

The balance service is a single TypeScript package at the repository root.

### Prerequisites

- Node.js 26 (the version is pinned in `.nvmrc`, so `nvm use` picks it up)
- Docker, for the integration tests that start Postgres and LocalStack with Testcontainers

### Install and check

```sh
npm ci          # install the exact versions from package-lock.json
npm run check   # Biome lint and format check, type-check, build, then the tests
npm run fix     # apply Biome's safe fixes and format every file
```

Other scripts: `npm run build`, `npm run typecheck`, `npm test`, `npm run test:watch`,
`npm run lint` and `npm run format`.

Install the Biome extension for your editor and turn on format-on-save, so that files are already
formatted when you commit. CI runs `npx biome ci .` and fails on any lint or formatting problem.

### Tests

Tests are files named `*.test.ts`, run by Vitest:

| Folder | Contents |
|--------|----------|
| `test/unit/` | Pure code, with no database or network |
| `test/integration/` | Code that talks to a real Postgres or LocalStack SQS |
| `test/e2e/` | The running service, end to end |
| `test/support/` | Shared helpers and fixtures, not tests |

Relative imports use the `.ts` extension (`import { systemClock } from './clock.ts'`). The build
rewrites them to `.js`.

## Running the service

One codebase runs as two process roles from the same build (or container image):

| Role | Command | Does |
|------|---------|------|
| api | `npm run start:api` (`node dist/api/main.js`) | Serves the `/v1` HTTP API, `/healthz`, `/readyz` and `/openapi.json` |
| worker | `npm run start:worker` (`node dist/worker/main.js`) | Consumes payment events from SQS and runs the periodic jobs |

Both stop cleanly on `SIGTERM` or `SIGINT`: the api drains in-flight requests, and the worker
finishes the messages and jobs it is handling. Invalid configuration exits with code 1 and a
message naming the variable.

### Database migrations

Migrations run as a one-off step before deploying, with the migrator's credentials:

```sh
DATABASE_URL=postgres://migrator:…@host/balance npm run migrate
# in the container image: npx node-pg-migrate up --migrations-dir migrations
```

### Environment variables

| Variable | Default | Used by | Meaning |
|----------|---------|---------|---------|
| `DATABASE_URL` | (required) | both | Postgres connection string |
| `DB_POOL_SIZE` | `20` | both | Connections per process |
| `LOG_LEVEL` | `info` | both | `fatal`, `error`, `warn`, `info`, `debug` or `trace` |
| `INGESTION_ENABLED` | `false` | worker | `true` to consume SQS; the jobs run either way |
| `SQS_QUEUE_URL` | | worker | Required when ingestion is enabled |
| `AWS_REGION` | `us-east-1` | worker | Region of the queue |
| `SQS_ENDPOINT` | | worker | Only to point at LocalStack |
| `WORKER_CONCURRENCY` | `16` | worker | Messages handled in parallel |
| `PORT` | `8080` | api | HTTP port |
| `OIDC_ISSUER` | | api | Required: the identity provider's issuer |
| `OIDC_JWKS_URL` | | api | Required: the identity provider's JWKS URL |
| `OIDC_AUDIENCE` | `balance-service` | api | Expected token audience |
| `JWT_CLAIM_ROLE` | `role` | api | Token claim with the caller's role |
| `JWT_CLAIM_PLATFORM_ID` | `platform_id` | api | Token claim with the caller's platform |
| `JWT_CLAIM_VENDOR_ID` | `vendor_id` | api | Token claim with the caller's vendor |
| `READ_API_PLATFORMS` | (none) | api | `*`, or comma-separated platform IDs whose admins may use the API; operators always may |
| `METRICS_PORT` | `9464` | both | Port for the metrics endpoint (not served yet) |

### Container image

```sh
docker build -t balance-service .
docker run --env-file api.env -p 8080:8080 balance-service                         # api
docker run --env-file worker.env balance-service node dist/worker/main.js          # worker
```
