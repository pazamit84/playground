---
id: T-037
title: Add the SQS event publisher, the read-mix load script and the performance test runbook
milestone: M4
status: todo
depends_on: [T-018]
size: M
---

# T-037: Add the SQS event publisher, the read-mix load script and the performance test runbook

## Context
Several requirements can only be verified under load in a performance environment:
- NFR-1 / AC-24: p95 ≤ 5 s from publish to visible balance at 100 events/s for 1 h
- NFR-3: 500 events/s, with 30% of the traffic on one platform
- NFR-2: p95 ≤ 300 ms for reads at 200 requests/s, and ≤ 2 s for a 1-year fee report
- AC-23: reconciliation over a day of 1M events
- NFR-5 / NFR-6: failover and catch-up

This task provides the tooling and a written procedure with pass criteria. `k6` was rejected
(AGPL), so HTTP load uses `autocannon` and events use a small SQS publisher script.

## Objective
The scripts generate valid canonical events at a set rate and a realistic read mix, and the
runbook says exactly how to run each scenario and judge pass or fail.

## Scope
**In scope**
- `scripts/load/event-generator.ts` (pure, testable), `scripts/load/publish-events.ts`,
  `scripts/load/read-mix.mjs`, and `docs/features/balance-service/load-test.md`.
- Unit tests for the generator.

**Out of scope** (handled elsewhere: do not implement)
- Provisioning the performance environment: infrastructure. `package.json` scripts (T-033 owns
  `package.json` in M4): the runbook uses `node scripts/load/…` directly.

## Inputs from dependencies
- T-018: runnable roles (`start:api`, `start:worker`), the Docker image, and the README's
  environment variables.
- T-006: `parseCanonicalEvent` (`src/ingestion/index.ts`), used in tests to prove that the
  generated events are valid.
- T-010: `test/support/localstack.ts` `startSqs()`, for a smoke test of the publisher.
- T-033: `event_apply_lag_seconds` and `http_request_duration_seconds` on `/metrics`, if merged.
  Otherwise the runbook still names them, because they are the pass criteria.
- T-001: `@aws-sdk/client-sqs@^3.1178.0` (`SendMessageBatchCommand`), `autocannon@^9.0.0` (dev).

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `scripts/load/event-generator.ts` | |
| create | `scripts/load/publish-events.ts` | CLI |
| create | `scripts/load/read-mix.mjs` | plain JS with JSDoc. autocannon has no bundled types |
| create | `docs/features/balance-service/load-test.md` | the runbook |
| create | `test/unit/load/event-generator.test.ts` | |
| create | `test/integration/load/publish-events.test.ts` | LocalStack smoke test |

**Follow the pattern in:** `test/support/ledger.ts` (T-009) event builders.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `@aws-sdk/client-sqs@^3.1178.0` | `SendMessageBatchCommand` (10 per batch) | no (already present) |
| `autocannon@^9.0.0` | programmatic HTTP load with a `requests` array | no (already present) |

**Contracts to implement**
```ts
// scripts/load/event-generator.ts
export interface GeneratorOptions {
  seed: number; platforms: number; vendorsPerPlatform: number;
  hotPlatformShare: number;          // e.g. 0.3 → 30% of events on platform P0001
  mix: { payment: number; refund: number; payout: number };   // e.g. 0.85 / 0.10 / 0.05
  currency: string;                  // 'USD'
}
export function createEventGenerator(o: GeneratorOptions): { next(now: Date): object };   // canonical v1 JSON objects
// scripts/load/publish-events.ts CLI:
//   node scripts/load/publish-events.ts --queue-url <url> --rate 100 --duration 3600 [--hot-share 0.3] [--platforms 250] [--vendors 400] [--seed 1] [--endpoint <localstack>]
```

**Behavior and rules**
- **Generator** (deterministic for a seed; a small seeded PRNG like mulberry32 is fine, with no
  library):
  - Refunds only target payments it already generated, and never exceed the remaining refundable
    amount.
  - Payouts never exceed what it credited, so balances stay mostly positive.
  - IDs are unique per run (prefix with the seed).
  - `occurred_at = now`.
  - Platform IDs look like `P0001`, and vendors like `P0001-V0001`.
- **Publisher:** paces with `SendMessageBatch` of 10 messages every `10 / rate` seconds, logs the
  achieved rate every 10 s, and exits after `duration`.
- **Read mix** (`read-mix.mjs`): env `BASE_URL`, `TOKENS_FILE` (JSON with tokens per role),
  `RPS` (default 200), `DURATION`. Requests are weighted 50% vendor balances, 30% vendor
  transactions (page 100), 15% vendor-balances list, 5% fee report (1 year). It prints autocannon's
  latency percentiles.
- **Runbook** (`load-test.md`): environment prerequisites (deployed roles, migrated DB, platforms
  and rules seeded with a SQL snippet that the runbook provides, the metrics endpoint scraped),
  then one section per scenario with the exact commands, duration and **pass criterion**:
  - AC-24: 100 events/s for 1 h → `event_apply_lag_seconds` p95 ≤ 5 s and p99 ≤ 30 s
  - NFR-3: 500 events/s for 30 min at 30% skew → lag p95 ≤ 5 s, no DLQ messages
  - NFR-2: 200 RPS read mix for 15 min concurrent with 100 events/s → balance and history
    p95 ≤ 300 ms, fee report p95 ≤ 2 s
  - AC-23: 1M events over a day (or compressed), then run reconciliation → 0 discrepancies
  - NFR-5/6: RDS failover during load, and the worker stopped for 1 h then resumed → no loss
    (reconciliation 0), catch-up time recorded

  End with a results-table template.

## Provides
- The load tooling and the runbook that the verification of AC-24, NFR-1, NFR-2, NFR-3, NFR-5 and NFR-6 relies on.

## Acceptance criteria
- [ ] 10,000 generated events all pass `parseCanonicalEvent` (with `now` = their `occurred_at`).
- [ ] With `hotPlatformShare 0.3`, between 28% and 32% of 10,000 events target `P0001`.
- [ ] No generated refund exceeds its payment's remaining refundable amount.
- [ ] The publisher sends 100 messages to a LocalStack queue at `--rate 50 --duration 2`.
- [ ] The runbook names the command, duration and pass criterion for every scenario above.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | validity | 10k events | all `ok: true` |
| unit | determinism | the same seed twice | identical sequences |
| unit | skew | share 0.3 | 28–32% on P0001 |
| unit | refund bound | 10k events with mix 0.6 / 0.3 / 0.1 | refunded ≤ gross per payment |
| integration | publisher | LocalStack, rate 50 for 2 s | ~100 messages in the queue (± 10) |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
