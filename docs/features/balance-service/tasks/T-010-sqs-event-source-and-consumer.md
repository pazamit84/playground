---
id: T-010
title: Implement the EventSource port, the SQS adapter and the consumer loop with ack-after-commit
milestone: M1
status: done
depends_on: [T-006]
size: M
---

# T-010: Implement the EventSource port, the SQS adapter and the consumer loop with ack-after-commit

## Context
Events arrive on the standard SQS queue `balance-events`. The ingestion layer is
**channel-agnostic**: the consumer loop talks to an `EventSource` port, and SQS is just its first
adapter, so Kafka, HTTP push or a backfill file replay need only a new adapter. A message is
deleted (**acked**) only after its outcome is committed in Postgres. A transient error
**releases** it with backoff for redelivery, and after 10 receives SQS moves it to the DLQ. The
consumer has no business logic.

## Objective
`runConsumer` pulls messages through an `EventSource`, maps, parses and processes each one, and
acks or releases it as below. `createSqsEventSource` implements the port against SQS (verified on
LocalStack).

## Scope
**In scope**
- `src/ingestion/event-source.ts`, `src/ingestion/sqs-event-source.ts`, `src/ingestion/consumer.ts`.
- Adding their exports to `src/ingestion/index.ts`.
- Unit tests with fakes, and integration tests of the adapter on LocalStack.

**Out of scope** (handled elsewhere: do not implement)
- The real `EventProcessor` → T-009 (tests here use a fake)
- `src/worker/main.ts` wiring, shutdown signals and `INGESTION_ENABLED` → T-018
- Metric instruments → T-033 (they are recorded through the `observer` hook defined here)
- Queue, DLQ and redrive provisioning → infrastructure (outside this plan)

## Inputs from dependencies
| From | Module path | Names used |
|------|-------------|------------|
| T-006 | `src/ingestion/index.ts` | `parseCanonicalEvent`, `EventMapper`, `identityMapper`, `ParseResult` |
| T-006 | `src/ledger/processor-types.ts` | `EventProcessor` (`process`, `recordInvalid`), `ProcessOutcome` |
| T-001 | `src/shared/clock.ts`, `src/shared/logger.ts` | `Clock`, `Logger` |
| T-001 | `package.json` | `@aws-sdk/client-sqs`, `@testcontainers/localstack` (installed) |

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ingestion/event-source.ts` | the port |
| create | `src/ingestion/sqs-event-source.ts` | |
| create | `src/ingestion/consumer.ts` | |
| modify | `src/ingestion/index.ts` | add this task's exports |
| create | `test/unit/ingestion/consumer.test.ts` | fake source and processor |
| create | `test/integration/ingestion/sqs-event-source.test.ts` | LocalStack |
| create | `test/support/localstack.ts` | `startSqs()` helper, reused by T-018 and T-037 |

**Follow the pattern in:** `src/ingestion/canonical-event.ts` (T-006).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `@aws-sdk/client-sqs@^3.1178.0` | `SQSClient`, `ReceiveMessageCommand`, `DeleteMessageCommand`, `ChangeMessageVisibilityCommand`. Use the SDK's built-in standard retry mode; add no retry library | no (already present) |
| `@testcontainers/localstack@^12.2.2` (dev) | SQS in tests | no (already present) |

**Contracts to implement** (copied from the architecture; do not change)
```ts
// src/ingestion/event-source.ts
export interface InboundMessage {
  readonly body: string;
  readonly sourceMessageId: string;      // SQS MessageId; used only in logs
  readonly receiveCount: number;          // SQS ApproximateReceiveCount
  readonly publishedAt: Date;             // SQS SentTimestamp; for NFR-1 lag metric
}
export interface EventSource {
  receive(maxMessages: number, signal?: AbortSignal): Promise<InboundMessage[]>; // long poll; [] when idle
  ack(message: InboundMessage): Promise<void>;                        // delete from source
  release(message: InboundMessage, delaySeconds: number): Promise<void>; // make visible again
}

// src/ingestion/sqs-event-source.ts
export interface SqsEventSourceConfig {
  queueUrl: string; region: string; endpoint: string | null;  // endpoint only for LocalStack
  waitTimeSeconds?: number;                                    // default 20
}
export function createSqsEventSource(config: SqsEventSourceConfig): EventSource;

// src/ingestion/consumer.ts
export interface ConsumerObserver {                            // hook for T-033 metrics
  onProcessed(info: { eventType: string; outcome: ProcessOutcome['status'] | 'error';
    reason: string | null; publishedAt: Date; committedAt: Date; durationMs: number }): void;
}
export interface ConsumerDeps {
  source: EventSource; mapper: EventMapper; processor: EventProcessor;
  concurrency: number; signal: AbortSignal;
  clock: Clock; logger: Logger; observer?: ConsumerObserver;   // additions to the architecture's deps
}
export function releaseDelaySeconds(receiveCount: number): number; // min(2 ** receiveCount, 300)
export function runConsumer(deps: ConsumerDeps): Promise<void>;     // resolves after every loop stopped
```

**Behavior and rules**
- **runConsumer** starts `concurrency` independent loops. Each loop repeats until `signal.aborted`:
  1. `messages = await source.receive(10, signal)`. On a receive error, log it and back off
     1 s, 2 s, 4 s … capped at 30 s (reset after a successful receive). The wait is abortable.
  2. For each message, **one at a time**:
     - `candidate = mapper.toCanonical(message.body)`.
     - `parsed = parseCanonicalEvent(candidate, clock.now())`.
     - `outcome = parsed.ok ? await processor.process(parsed.event) : await processor.recordInvalid(parsed)`.
     - **Ack** on every outcome (`applied`, `duplicate`, `pending`, `failed`), because each is durably
       recorded in Postgres. An ack error is logged only (redelivery will be a duplicate no-op).
     - **On a thrown error:** `release(message, releaseDelaySeconds(message.receiveCount))`. A
       release error is logged only (the message reappears after the visibility timeout).
     - Call `observer?.onProcessed(...)` with `committedAt = clock.now()` after the outcome, and
       `outcome: 'error'` on a throw.
     - Log one line per message: `event_id`, `event_type`, `outcome`, `reason`, `source_message_id`.
  3. On abort, finish the message in hand, don't start another receive, and exit the loop.
- **SQS adapter:**
  - `new SQSClient({ region, endpoint ?? undefined, maxAttempts: 3, retryMode: 'standard', requestHandler: { requestTimeout: 25_000, connectionTimeout: 3_000 } })`.
  - `receive`: `ReceiveMessageCommand { QueueUrl, MaxNumberOfMessages: min(max, 10), WaitTimeSeconds: 20, MessageSystemAttributeNames: ['ApproximateReceiveCount', 'SentTimestamp'] }`,
    sent with `{ abortSignal: signal }`. An abort returns `[]`.
  - The receipt handle isn't part of `InboundMessage`. Keep it in a private
    `WeakMap<InboundMessage, string>` inside the adapter.
  - `ack`: `DeleteMessageCommand`. `release`: `ChangeMessageVisibilityCommand { VisibilityTimeout: delaySeconds }`.
  - `receiveCount` = `Number(ApproximateReceiveCount)`, `publishedAt` = `new Date(Number(SentTimestamp))`.
- Queue settings that infrastructure must apply (recorded in the module comment): visibility
  timeout 60 s, retention 14 days, redrive to `balance-events-dlq` after `maxReceiveCount = 10`,
  SSE-KMS.
- `test/support/localstack.ts`: `startSqs(): Promise<{ endpoint: string; region: string; createQueue(name): Promise<string>; stop(): Promise<void> }>`,
  using `LocalstackContainer` with the SQS service, started in `beforeAll` of each test file that needs it.

## Provides
- `InboundMessage`, `EventSource`, `SqsEventSourceConfig`, `createSqsEventSource`,
  `ConsumerObserver`, `ConsumerDeps`, `releaseDelaySeconds`, `runConsumer` from `src/ingestion/index.ts`.
- `test/support/localstack.ts` `startSqs()`.

## Acceptance criteria
- [ ] Each outcome (`applied`, `duplicate`, `pending`, `failed`) is acked exactly once, and a thrown processor error releases with `min(2^receiveCount, 300)` s.
- [ ] An unparsable body goes to `recordInvalid`, not to `process`.
- [ ] Aborting the signal makes `runConsumer` resolve after the in-flight message finishes.
- [ ] On LocalStack: a sent message is received with `receiveCount 1` and a `publishedAt`, `ack` deletes it, and `release(m, 0)` makes it receivable again with `receiveCount 2`.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | ack per outcome | fake processor returning each status | `ack` called once per message, `release` never |
| unit | release on throw | processor throws, receiveCount 3 | `release(m, 8)`, no ack |
| unit | backoff cap | `releaseDelaySeconds(1)`, `(8)`, `(9)`, `(20)` | 2, 256, 300, 300 |
| unit | invalid body | body `'{oops'` | `recordInvalid` with `eventId 'invalid:<sha256>'`, ack |
| unit | concurrency | concurrency 3, a source that counts concurrent `receive` calls | 3 loops polling |
| unit | receive error | the source throws twice then returns messages | the loop continues and processes the messages |
| unit | abort | abort while processing | `runConsumer` resolves after the current message is acked, no new receive |
| unit | observer | an applied message with SentTimestamp t0 | `onProcessed({ outcome: 'applied', publishedAt: t0, … })` |
| integration | adapter round-trip | LocalStack queue, `SendMessage` | receive → fields mapped, ack → queue empty |
| integration | release | receive, `release(m, 0)`, receive | same body, `receiveCount 2` |
| integration | idle | empty queue, `waitTimeSeconds 1` | `[]` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
