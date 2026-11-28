---
feature: balance-service
source: plan.md
source_version: 2
updated: 2026-11-28
---

# Marketplace Balance Service: Plan Summary

> A 2–3 minute summary of [plan.md](plan.md) (v2). The full plan and the task files are authoritative.

## The plan in one paragraph
There are 40 tasks in 5 milestones. Only M1, the walking skeleton (a payment on SQS becomes a
balance readable through the authenticated API), has task files: T-001…T-018. M2–M5 are outlined.
Their tasks and contracts are fixed in plan.md, and their task files are written against the
merged code once their dependencies land. Contracts come first: the schema
(T-003, T-004), the event and processor types (T-006), the 13-route API table with zod schemas
(T-011) and the job registry (T-017). Each of these ships **stub files** that exactly one later
task replaces. T-001 alone adds every library to `package.json`, including Biome.

## Milestones
| Milestone | Delivers (what can be demoed) | Tasks | ACs passing at exit | Detail |
|-----------|-------------------------------|-------|---------------------|--------|
| M1 | E2E test: register a platform and rule via the API, publish a payment to SQS, read 89.70 USD, republish, unchanged | 18 | AC-1–4, 9, 12, 14, 15, 17, 19, 25 | detailed |
| M2 | A refund before its payment is applied in order, 24 h expiry, payouts, negative flags, operator list and reprocess | 6 | AC-5–8, 10, 11, 13 | outline |
| M3 | Transaction history, platform vendor list, platform fee balances, fee report, rule history | 5 | AC-18, 20, 21 | outline |
| M4 | DB-enforced append-only, daily reconciliation, partition upkeep, metrics and gauges, cross-tenant suite, published contracts, load tooling | 8 | AC-23 (AC-24 in the perf env) | outline |
| M5 | Vendor overrides, effective-rule read, balances `as_of` | 3 | AC-16, 22 | outline |

## Critical path and parallelism
- **Critical path:** T-001 → T-003 → T-005 → T-009 → T-019 → T-030 → T-031 → T-034 (8 tasks,
  ≈ 5.75 dev-days). The M1 exit path is T-001 → T-002 → T-006 → T-011 → T-012 → T-015 → T-018
  (≈ 4.5 dev-days).
- **Maximum parallel tasks:** up to 6 in M1 (T-005, T-007, T-008, T-010, T-011, T-017). Once M2–M4
  are detailed, 11 tasks are ready at once after T-005, T-009 and T-012 merge. The M3 read routes
  don't wait for M2.

## Things a reviewer should check
- **The contract-setting tasks T-004 (DDL), T-006 (event types), T-011 (all route schemas) and
  T-012 (authorization and errors).** Mistakes there ripple into many tasks.
- **The outlines of M2–M5:** the task index fixes each outlined task's dependencies and the §7
  contract it implements (*Implements* column). Approving the plan approves these outlines.
  Detailing each milestone later needs a new approval.
- **T-019** (M2) holds the trickiest concurrency logic: the payment advisory lock, and pending
  refunds applied inside the payment transaction. It has a required 20-iteration race test.
- **Shared files edited in sequence**, ordered by dependencies:
  - `get-vendor-balances.ts`: T-016 → T-040
  - `apply-payment.ts`: T-009 → T-019
  - `src/worker/main.ts`: T-018 → T-033
- **Reserved migration numbers:** 0001 (T-003), 0002 (T-004), 0003 (T-030), 0004 (T-031).
- **Additive refinements to the architecture's signatures** are listed in plan.md.
- **AC-24 and the NFR-1/2/3 load targets aren't provable in CI.** T-037 gives the tooling and
  pass criteria for a perf environment.

## Decisions needed from you
- **D-1, linter and formatter: decided, Biome.** T-001 pins `@biomejs/biome@2.6.9` and owns
  `biome.json`.
- **D-2, D-3 (non-blocking):** T-001 adds `@types/node`. Feature flags are read at startup (a change
  needs a restart) instead of being refreshed from SSM.
- **D-4, infrastructure** (RDS, SQS + DLQ, IAM, ECS, alarms) isn't in this plan, and no IaC tool
  is chosen. It blocks go-live, not the build.
- **D-5, the upstream format (OQ-1):** the default is canonical v1. It blocks go-live.

Live progress: `/delivery:board status --feature balance-service`
