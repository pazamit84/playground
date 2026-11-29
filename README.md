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
