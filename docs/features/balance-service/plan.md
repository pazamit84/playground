---
feature: balance-service
title: Marketplace Balance Service: Delivery Plan
status: approved
version: 2
architecture_version: 3
updated: 2026-11-28
---

# Marketplace Balance Service: Delivery Plan

> **Approval gate:** `status` stays `draft` until the user reviews this plan and its task files and
> approves them, either by setting `approved` themselves or by explicitly telling Claude to.
> Approving this plan approves every task file in `tasks/` and the outlines of milestones that
> aren't detailed yet. Detailing a milestone later is a change and needs a new approval.
> `/delivery:developer` (the task board) refuses to claim any task until then. Any later change to the
> plan or to a task's definition resets `status` to `draft` and needs a new approval.
> Developers setting a task's own `status: done` doesn't count as a change.

Based on [architecture.md](architecture.md) v3 and [product.md](product.md) v1.
Task status is **not** tracked here. Run `/delivery:board status --feature balance-service` for live progress.

## How the work is sliced
- **Detailed just in time.** Only M1 has task files. M2–M5 are fully planned here (goal, exit
  criteria, demo, tasks with sizes, dependencies and contracts), but their task files are written
  against the merged code with `/delivery:tech-lead balance-service detail M#` when their
  dependencies have merged. Plan v1 (commit `6d711e0`) has draft task files for T-019…T-040 that
  can serve as a starting point, but the merged code wins wherever they differ.
- **Contracts first, stubs everywhere.** Shared contracts come first:
  - the schema (T-003, T-004)
  - the event and processor types (T-006)
  - the API route table with zod schemas for all 13 routes (T-011)
  - the job registry (T-017)
  - the fee-rule read queries (T-005)

  Each of these creates **stub files** that exactly one later task replaces. That is how a dozen
  route, apply and job tasks run in parallel without touching the same file.
- **One manifest owner.** T-001 adds every library from the architecture's *Libraries* table to
  `package.json`, so no parallel task edits the manifest or the lock file. Only T-033 touches
  `package.json` later (start scripts).
- **Fixed migration numbers:** 0001 (T-003), 0002 (T-004), 0003 (T-030), 0004 (T-031).
- **Read-side queries** live in `src/ledger/read/<file>.ts`. Each file is owned by the route task
  that creates it and imported by path (no barrel).
- **Commands every task uses:** `npm run lint` and `npm run format` (Biome), `npm run typecheck`,
  `npm run build`, `npm test` (vitest, with Postgres and LocalStack via Testcontainers, so Docker
  is required), and `npm run check`, which runs `biome check .` and then the other three.
  `npm run fix` applies Biome's safe fixes and formatting. T-001 owns `biome.json`, and no later
  task edits it (see D-1).

## Milestones
| ID | Goal | Exit criteria (ACs passing) | Demo | Tasks | Detail |
|----|------|-----------------------------|------|-------|--------|
| M1 | **Walking skeleton:** a payment on SQS becomes a balance readable through the authenticated API. Fee rules, platforms, idempotency, invalid and failed events | AC-1, AC-2, AC-3, AC-4, AC-9, AC-12, AC-14, AC-15, AC-17, AC-19, AC-25 | `npm test -- test/e2e/walking-skeleton.test.ts`: register P1 and its rule via the API, publish a payment to LocalStack SQS, read 89.70 USD back, republish, still 89.70 | T-001 … T-018 | detailed |
| M2 | **Refunds, payouts and failed-event operations:** proportional fee reversal, out-of-order refunds, 24 h expiry, payouts, negative flags, operator list and reprocess | AC-5, AC-6, AC-7, AC-8, AC-10, AC-11, AC-13 | The integration tests of T-019, T-022, T-023, T-024: refund before payment → both applied. P2 payment fails `no_fee_rule` → operator creates the rule → `POST /v1/ops/failed-events/reprocess` → applied | T-019 … T-024 | outline |
| M3 | **Read API and fee reporting:** history, platform vendor list, platform fee balances, fee report, rule history | AC-18, AC-20, AC-21 | The route integration tests: AC-20 history paging, AC-21 November fee report = 15.45 USD, AC-18 tenant denial | T-025 … T-029 | outline |
| M4 | **Correctness, security and operations hardening:** append-only DB guards, daily reconciliation, partition upkeep, metrics and gauges, cross-tenant suite, published contracts, load tooling | AC-23 (scaled down in CI). AC-24 in the perf environment per `load-test.md`. NFR-4, NFR-7, NFR-9, NFR-10, NFR-12 | A reconciliation run report with 0 discrepancies, then detecting an injected corruption. `/metrics` output. The cross-tenant suite green. `contracts/openapi.json` | T-030 … T-037 | outline |
| M5 | **"Next" release scope (FR-22, FR-25, FR-26):** vendor fee overrides, effective-rule read, balances `as_of` | AC-16, AC-22 | Override V1 to 5% → its next payment's fee is 5.00. `GET …/balances?as_of=2026-11-10T23:59:00Z` returns 89.70 | T-038 … T-040 | outline |

`detailed` milestones have task files in `tasks/`. `outline` milestones are planned here only.
Their task IDs are reserved, and nobody can claim them until they're detailed with
`/delivery:tech-lead balance-service detail M#` once the work they depend on is merged.

The MVP (product brief §11) is M1–M4. M5 is the brief's "Next" release, but the design covers it,
so it is planned now and can ship when wanted.

## Dependency graph
Arrows point from a dependency to the task that needs it.
```mermaid
flowchart LR
  subgraph M1["M1: Walking skeleton"]
    T001["T-001 Scaffold"]
    T002["T-002 Money math"]
    T003["T-003 DB foundation + 0001"]
    T004["T-004 Ledger schema 0002"]
    T005["T-005 Platforms + fee rules"]
    T006["T-006 Event parser + processor types"]
    T007["T-007 Ledger write repos"]
    T008["T-008 Issue repo"]
    T009["T-009 Processor + payments"]
    T010["T-010 SQS source + consumer"]
    T011["T-011 API contracts + stubs"]
    T012["T-012 HTTP server + authz"]
    T013["T-013 JWT authenticator"]
    T014["T-014 POST platforms"]
    T015["T-015 POST fee rule"]
    T016["T-016 GET vendor balances"]
    T017["T-017 Job scheduler + stubs"]
    T018["T-018 Entrypoints + E2E"]
  end
  subgraph M2["M2: Refunds, payouts, failed events"]
    T019["T-019 Refunds + pending"]
    T020["T-020 Payouts"]
    T021["T-021 Reprocess"]
    T022["T-022 Pending sweeper"]
    T023["T-023 Ops failed-events routes"]
    T024["T-024 Negative balances route"]
  end
  subgraph M3["M3: Read API and reporting"]
    T025["T-025 Transactions"]
    T026["T-026 Vendor balances list"]
    T027["T-027 Platform fee balances"]
    T028["T-028 Fee report"]
    T029["T-029 Fee rule history"]
  end
  subgraph M4["M4: Hardening"]
    T030["T-030 Roles + append-only 0003"]
    T031["T-031 Reconciliation + 0004"]
    T032["T-032 Partition maintenance"]
    T033["T-033 Metrics + tracing"]
    T034["T-034 Gauge refresher"]
    T035["T-035 Cross-tenant suite"]
    T036["T-036 Contract artifacts"]
    T037["T-037 Load tooling"]
  end
  subgraph M5["M5: Next release"]
    T038["T-038 Vendor overrides"]
    T039["T-039 Effective fee rule"]
    T040["T-040 Balances as_of"]
  end
  T001 --> T002 & T003
  T003 --> T004 & T005
  T002 --> T006
  T004 --> T007 & T008
  T006 --> T008 & T010 & T011 & T017
  T003 --> T017
  T005 & T006 & T007 & T008 --> T009
  T003 & T011 --> T012
  T011 --> T013
  T005 & T012 --> T014 & T015
  T004 & T012 --> T016
  T009 & T010 & T013 & T014 & T015 & T016 & T017 --> T018
  T009 --> T019 & T020 & T021
  T017 & T019 & T021 --> T022
  T012 & T021 --> T023
  T012 & T019 & T020 --> T024
  T004 & T012 & T016 --> T025
  T004 & T005 & T012 --> T026 & T027 & T028
  T015 --> T029
  T019 & T020 & T021 --> T030
  T017 & T019 & T020 & T030 --> T031
  T004 & T017 --> T032
  T018 --> T033 & T037
  T031 & T032 & T033 --> T034
  T012 --> T035 & T036
  T009 & T015 --> T038
  T015 --> T039
  T016 & T027 --> T040
```

## Critical path
T-001 → T-003 → T-005 → T-009 → T-019 → T-030 → T-031 → T-034
(M + M + L + L + L + M + L + S ≈ 5.75 focused dev-days, counting S = ¼, M = ½, L = 1 day).

The M1 exit path is T-001 → T-002 → T-006 → T-011 → T-012 → T-015 → T-018 (≈ 4.5 dev-days).
To shorten the overall path, T-005 (L) and T-009 (L) deserve the strongest developers first.
Everything else in M2–M5 hangs off T-009 or T-012.

## Parallel lanes
| Lane | Tasks | Can start after |
|------|-------|-----------------|
| A (schema and ledger core) | T-003, T-004, T-007, T-008, T-009 | T-001 |
| B (domain and ingestion) | T-002, T-006, T-010 | T-001 |
| C (fee rules) | T-005, then T-029, T-039 | T-003 (T-029 and T-039 after T-015) |
| D (API platform) | T-011, T-012, T-013 | T-006 |
| E (M1 routes) | T-014, T-015, T-016 | T-012 (+ T-005 for T-014, T-015) |
| F (event types) | T-019, T-020, T-021 in parallel, then T-022, T-024 | T-009 |
| G (read routes) | T-026, T-027, T-028 in parallel, T-025 | T-012 (they don't wait for M2). T-025 also waits for T-016 and reuses its `vendorExists` |
| H (ops routes) | T-023 | T-021 |
| I (jobs) | T-017, then T-032 | T-003 + T-006 |
| J (hardening) | T-030 → T-031 → T-034, T-033, T-035, T-036, T-037 | see the graph. T-035 and T-036 can start as soon as T-012 merges |
| K (next release) | T-038, T-039, T-040 | T-015 / T-016 + T-027 |

Maximum parallelism is **11 tasks ready at once**, right after T-005, T-009 and T-012 merge:
T-014, T-015, T-016, T-019, T-020, T-021, T-026, T-027, T-028, T-035, T-036. That needs M2–M4
detailed. Within M1, the only detailed milestone, up to **6** run in parallel: T-005, T-007, T-008,
T-010, T-011 and T-017.

## Acceptance criteria coverage
| AC | Task(s) | Test level |
|----|---------|------------|
| AC-1 | T-002, T-009, T-018 | unit, integration, e2e |
| AC-2 | T-002, T-009 | unit, integration |
| AC-3 | T-002, T-009 | unit, integration |
| AC-4 | T-002, T-009 | unit, integration |
| AC-5 | T-002, T-019 | unit, integration |
| AC-6 | T-019, T-023 | integration |
| AC-7 | T-019 | integration (incl. concurrency) |
| AC-8 | T-022 | integration (injected clock) |
| AC-9 | T-009, T-018 | integration, e2e |
| AC-10 | T-020 | integration |
| AC-11 | T-002, T-007, T-024 | unit, integration |
| AC-12 | T-009 | integration |
| AC-13 | T-021, T-023 | integration (processor and HTTP) |
| AC-14 | T-005, T-009 | integration |
| AC-15 | T-005, T-015 | integration |
| AC-16 | T-002, T-005, T-038 | unit, integration |
| AC-17 | T-012, T-016, T-035 | integration (generated suite) |
| AC-18 | T-012, T-026, T-035 | integration (generated suite) |
| AC-19 | T-016, T-025 | integration |
| AC-20 | T-025 | integration |
| AC-21 | T-028 | integration (+ opt-in perf) |
| AC-22 | T-040 | integration |
| AC-23 | T-031 (scaled down), T-037 (1M events, perf env) | integration, perf runbook |
| AC-24 | T-037 | load test in the perf environment (not CI) |
| AC-25 | T-006, T-009 | unit, integration |

Non-functional coverage:
- NFR-1, NFR-2 and NFR-3: T-033 (metrics) and T-037 (load). NFR-2 also has T-028's perf test.
- NFR-4: T-031. NFR-5 and NFR-6: T-010 (ack after commit), T-037 (resilience runbook).
- NFR-7: T-012, T-035. NFR-8: T-003 (TLS via URL), T-001 (log redaction).
- NFR-9: T-005, T-030. NFR-10: T-033, T-034. NFR-12: T-011, T-036.

## Refinements to the architecture's contracts
These are small, additive and recorded in the task files. None changes behavior the architecture specifies.
- **Repository signatures** take the DB handle as their first parameter (`createRuleVersion(db, …)`,
  `listRuleVersions(db, …)`, `getEffectiveRule(db, …)`). The architecture's signatures omit it.
- **`listRuleVersions`** takes `RuleVendorFilter` (`defaults | all | vendor`) instead of
  `string | null | undefined` (T-005).
- **`parseCanonicalEvent(candidate, now?)`** takes an optional clock value. Its failure result also
  carries `eventType`, so `processed_event.event_type` can be recorded (T-006).
- **`EventSource.receive`** takes an optional `AbortSignal`. `runConsumer` deps gain `clock`,
  `logger` and an optional metrics `observer` (T-010).
- **`ppmToPercent`** is added to Money for API responses (T-002).
- **`reason_text`** is added to the failed-events list items (display text for AC-6/8/12/25) (T-011).
- **`reconciliation_run.mode`** (`incremental | full`) is added (T-031).
- **`createPool`** takes an optional pino `logger` for idle-client errors, because Biome's
  `noConsole` rule forbids `console` in `src/` (T-003).
- **`as_of` is rejected with 400** on the two balance routes until T-040 lands (M1–M4).

## Task index
Every task, outlined ones included. *Implements* lists the `architecture.md` §7 contracts the task
implements. Each contract appears in exactly one row.

| ID | Title | Milestone | Size | Depends on | Implements |
|----|-------|-----------|------|------------|------------|
| T-001 | Scaffold the TypeScript project with all dependencies, config loader, logger, lint/format and CI | M1 | M | — | — |
| T-002 | Implement exact money math (ISO 4217 table, minor units, fees, refund reversal) | M1 | M | T-001 | — |
| T-003 | Add the Postgres pool, transaction helper, migration runner, test-database fixture and the platform/fee-rule schema | M1 | M | T-001 | — |
| T-004 | Add migration 0002 with the ledger, balance, aggregate and event-bookkeeping tables | M1 | M | T-003 | — |
| T-005 | Implement the platform repository and fee-rule versioning (create, lookup in effect) with read-query stubs | M1 | L | T-003 | — |
| T-006 | Implement the canonical event v1 parser and the EventProcessor contract types | M1 | M | T-002 | §7.1 Canonical event v1: schema, validation, failure reasons (published as JSON Schema by T-036) |
| T-007 | Implement the ledger write repositories (postings with balance update, fee aggregates, idempotency marker, vendor upsert, payment lock) | M1 | M | T-004 | — |
| T-008 | Implement the event_issue repository for pending and failed events | M1 | M | T-004, T-006 | — |
| T-009 | Implement the EventProcessor (exactly-once process, invalid recording) and the payment apply path | M1 | L | T-005, T-006, T-007, T-008 | — |
| T-010 | Implement the EventSource port, the SQS adapter and the consumer loop with ack-after-commit | M1 | M | T-006 | — |
| T-011 | Define the API contracts (route table, zod request/response schemas, handler types) with stub handlers for all 13 routes | M1 | L | T-006 | — |
| T-012 | Build the Fastify server (zod validation, problem+json errors, tenant authorization, rate limit, cursors, health, OpenAPI) | M1 | L | T-003, T-011 | §7.2 Common: auth header, money format, pagination, problem+json, tenant rule (schemas defined in T-011) |
| T-013 | Implement the OIDC JWT authenticator with cached JWKS and configurable claim names | M1 | M | T-011 | — |
| T-014 | Implement POST /v1/platforms (operator registers a platform) | M1 | S | T-005, T-012 | §7.4 POST /v1/platforms |
| T-015 | Implement POST /v1/platforms/{platformId}/fee-rules with idempotency and the shared fee-rule body helpers | M1 | M | T-005, T-012 | §7.3 POST …/fee-rules (platform default) |
| T-016 | Implement GET /v1/platforms/{platformId}/vendors/{vendorId}/balances (current balances) | M1 | S | T-004, T-012 | §7.2 GET …/vendors/{v}/balances, without `as_of` |
| T-017 | Implement the worker job scheduler with advisory-lock leadership and no-op stubs for the four jobs | M1 | M | T-003, T-006 | — |
| T-018 | Wire the worker and api entrypoints, add the Dockerfile and prove the walking skeleton end to end | M1 | M | T-009, T-010, T-013, T-014, T-015, T-016, T-017 | — |
| T-019 | Apply refunds with proportional fee reversal, park refunds for unknown payments, and apply them when the payment arrives | M2 | L | T-009 | — |
| T-020 | Apply payouts as vendor debits, with duplicate and unknown-platform handling | M2 | S | T-009 | — |
| T-021 | Implement EventProcessor.reprocess for failed and pending events | M2 | M | T-009 | — |
| T-022 | Implement the PendingSweeper job (retry pending refunds whose payment exists, expire after 24 h) | M2 | S | T-017, T-019, T-021 | — |
| T-023 | Implement the operator failed-events list and reprocess routes, plus the failed-events runbook | M2 | M | T-012, T-021 | §7.4 GET /v1/ops/failed-events, POST /v1/ops/failed-events/reprocess |
| T-024 | Implement GET /v1/ops/negative-balances and prove the AC-11 negative-balance scenario | M2 | S | T-012, T-019, T-020 | §7.4 GET /v1/ops/negative-balances |
| T-025 | Implement GET /v1/platforms/{platformId}/vendors/{vendorId}/transactions with filters and keyset pagination | M3 | M | T-004, T-012, T-016 | §7.2 GET …/vendors/{v}/transactions |
| T-026 | Implement GET /v1/platforms/{platformId}/vendor-balances sorted by balance with keyset pagination | M3 | M | T-004, T-005, T-012 | §7.2 GET …/vendor-balances |
| T-027 | Implement GET /v1/platforms/{platformId}/balances (platform fee balances) | M3 | S | T-004, T-005, T-012 | §7.2 GET …/balances (platform), without `as_of` |
| T-028 | Implement GET /v1/platforms/{platformId}/fees (fee report from daily and monthly aggregates) | M3 | M | T-004, T-005, T-012 | §7.2 GET …/fees |
| T-029 | Implement listRuleVersions and GET /v1/platforms/{platformId}/fee-rules | M3 | M | T-015 | §7.3 GET …/fee-rules |
| T-030 | Add migration 0003 with the application DB role, restricted grants and append-only triggers | M4 | M | T-019, T-020, T-021 | — |
| T-031 | Implement the daily checkpointed reconciliation job and migration 0004 | M4 | L | T-017, T-019, T-020, T-030 | — |
| T-032 | Implement the PartitionMaintenance job (create ledger partitions 3 months ahead, report default-partition rows) | M4 | S | T-004, T-017 | — |
| T-033 | Add OpenTelemetry metrics and tracing, the Prometheus /metrics endpoint, and wire the consumer and HTTP observers | M4 | M | T-018 | — |
| T-034 | Implement the GaugeRefresher job that publishes failed, pending, negative, reconciliation and partition gauges | M4 | S | T-031, T-032, T-033 | — |
| T-035 | Add the generated cross-tenant authorization test suite over every route, role and tenant | M4 | M | T-012 | — |
| T-036 | Publish the OpenAPI document and the canonical event JSON Schema as checked-in contracts with drift tests | M4 | S | T-012 | §7.5 Versioning policy |
| T-037 | Add the SQS event publisher, the read-mix load script and the performance test runbook | M4 | M | T-018 | — |
| T-038 | Implement POST /v1/platforms/{platformId}/vendors/{vendorId}/fee-rules (vendor overrides and inherit_default) | M5 | M | T-009, T-015 | §7.3 POST …/vendors/{v}/fee-rules (override) |
| T-039 | Implement getEffectiveRule and GET /v1/platforms/{platformId}/vendors/{vendorId}/fee-rule | M5 | M | T-015 | §7.3 GET …/vendors/{v}/fee-rule |
| T-040 | Support as_of on the vendor and platform balance routes (balances as of a past timestamp) | M5 | M | T-016, T-027 | §7.2 the `as_of` parameter of both balance routes |

## Decisions needed (defaults used by the plan)
| # | Decision | Default in the plan | Blocking? |
|---|----------|---------------------|-----------|
| D-1 | The architecture's library table has no linter or formatter | **Decided by the user (2026-11-28): Biome.** T-001 adds `@biomejs/biome@2.6.9` (exact pin) and `biome.json`. Trust evidence: 27.7M/wk, 26k★, released 2026-11-24, Biome org, no advisories, MIT OR Apache-2.0. Biome lints and formats, and `noFloatingPromises` / `noMisusedPromises` (nursery rules, kept stable by the exact pin) are errors. The architecture's library table isn't changed, because this is build tooling only | no (decided) |
| D-2 | `@types/node` isn't in the library table | T-001 adds it (DefinitelyTyped, the same source as `@types/pg`) | no |
| D-3 | Feature flags refreshed every 30 s from SSM need `@aws-sdk/client-ssm`, which isn't in the table | Flags are read from env at startup (ECS injects them from SSM). A change needs a rolling restart | no |
| D-4 | Infrastructure (RDS, SQS + DLQ + redrive, IAM, ECS task definitions, alarms) has no IaC tool chosen, and hosting is OQ-4 | Not in this plan. The required settings are documented in T-010, T-018, T-030 and T-033 | blocks go-live, not the build |
| D-5 | The upstream message format (OQ-1) | Upstream publishes canonical v1 (`contracts/canonical-event.v1.schema.json`, T-036). A differing format needs a new `EventMapper` task | blocks go-live |

## Risks to the plan
- **Outlines go stale as M1 lands.** When M2–M5 are detailed, paths and names come from the merged
  code. The *Implements* column and the AC coverage stay binding. If a task has to be split or
  merged, it gets a new ID, and every `depends_on` that names it is updated.
- **Contract tasks are on every path (T-006, T-011, T-004).** A mistake there ripples into many
  tasks. Mitigation: review these PRs first and most carefully. The schemas are copied verbatim
  from the architecture.
- **Hot-file pressure on stubs:** a few files are modified twice, sequentially
  (`get-vendor-balances.ts` by T-016 → T-040, `apply-payment.ts` by T-009 → T-019,
  `src/worker/main.ts` by T-018 → T-033). The dependency edges enforce the order. Keep those
  edits minimal.
- **Testcontainers needs Docker** locally and in CI. If CI Docker is unavailable, every
  integration task stalls. Mitigation: T-001's CI runs the first container-free tests, and T-003
  proves the container setup early.
- **Migration order across parallel branches:** 0003 and 0004 are reserved numbers. Since they
  merge in dependency order, nothing is deployed out of order before launch.
- **Performance targets (AC-24, NFR-1/2/3) aren't provable in CI.** T-037 delivers the tooling and
  pass criteria, but the run itself needs a perf environment (D-4).
- **T-019 is the trickiest concurrency code** (the advisory lock, pending refunds applied inside
  the payment transaction). Mitigation: its required 20-iteration race test, plus reconciliation (T-031) as a backstop.
