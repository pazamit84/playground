---
id: T-021
title: Implement EventProcessor.reprocess for failed and pending events
milestone: M2
status: todo
depends_on: [T-009]
size: M
---

# T-021: Implement EventProcessor.reprocess for failed and pending events

## Context
Operators fix the cause of a failed event (for example, by creating the missing fee rule) and then
trigger reprocessing (FR-16, AC-13). The pending-refund sweeper also reprocesses pending refunds
whose payment now exists (T-022). Reprocessing re-runs the same apply steps from the stored
payload, in one transaction, skipping the `processed_event` insert because the row already exists.

## Objective
`processor.reprocess(eventId, actor)` applies a fixable event and resolves its issue, keeps
unfixable ones failed with an updated reason and attempt count, and is idempotent.

## Scope
**In scope**
- `src/ledger/event-processor.ts`: replace the `reprocess` stub only.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- The HTTP route → T-023. The sweeper job → T-022
- Refund and payout apply logic → T-019, T-020 (reprocess dispatches to them through `applyFnFor`)

## Inputs from dependencies
- T-009: `createEventProcessor` with the `reprocess` stub in `src/ledger/event-processor.ts`;
  `applyFnFor(event)`; `ApplyResult`; `PENDING_RETRY_WINDOW_MS`; `withTransaction` usage pattern;
  helpers in `test/support/ledger.ts`.
- T-008: `lockIssue(tx, eventId) → EventIssue | null`, `markIssueResolved(tx, eventId, resolvedBy, now)`,
  `recordFailedAttempt(q, eventId, { status, reason, detail, now })`.
- T-006: `parseCanonicalEvent(payload, now)`, `ProcessOutcome`.
- T-005: `createRuleVersion` (tests: operator back-dates P2's first rule).

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/ledger/event-processor.ts` | the `reprocess` method only |
| create | `test/integration/ledger/reprocess.test.ts` | |

**Follow the pattern in:** `process()` in `src/ledger/event-processor.ts` (T-009).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement** (from `src/ledger/processor-types.ts`; do not change)
```ts
reprocess(eventId: string, actor: string): Promise<ProcessOutcome | { status: 'not_found' }>;
// already resolved → { status: 'duplicate' } (the API shows it as "already_applied")
```

**Behavior and rules**
1. `withTransaction`: `issue = lockIssue(tx, eventId)`. Missing → `{ status: 'not_found' }`.
   `resolved` → `{ status: 'duplicate' }`.
2. `parsed = parseCanonicalEvent(issue.payload, now)`. Not ok → after the transaction,
   `recordFailedAttempt(eventId, { status: 'failed', reason: 'invalid_data', detail })` →
   `{ status: 'failed', reason: 'invalid_data', detail }`.
3. `result = applyFnFor(parsed.event)(tx, parsed.event, { now })`. **Don't** insert
   `processed_event` (it exists).
   - `applied` → `markIssueResolved(tx, eventId, actor, now)`, commit → `{ status: 'applied' }`.
   - `pending` (the refund's payment is still unknown):
     - Issue `pending` → `recordFailedAttempt(tx, eventId, { status: 'pending', reason: 'unknown_payment', detail: 'payment not received yet', now })`,
       commit → `{ status: 'pending', reason: 'unknown_payment', retryUntil: issue.retryUntil }`.
     - Issue `failed` → keep it failed: `recordFailedAttempt(… { status: 'failed', reason: 'unknown_payment', detail: 'payment not received' })`
       → `{ status: 'failed', reason: 'unknown_payment', detail }`.
   - `rejected` → roll back, then in a short transaction
     `recordFailedAttempt(eventId, { status: 'failed', reason, detail, now })` →
     `{ status: 'failed', reason, detail }`. A pending issue that is rejected becomes failed.
4. Unexpected errors propagate (the caller decides; the route returns 500/503).
- Concurrent reprocess calls for the same ID serialize on the issue row lock. The second sees
  `resolved` and returns `duplicate`.

## Provides
- A working `reprocess` on the processor returned by `createEventProcessor`.

## Acceptance criteria
- [ ] AC-13 (processor level): a P2 payment fails with `no_fee_rule`. An operator creates P2's first rule back-dated before the payment. `reprocess(E, 'operator-sub')` → `applied`, balances updated, the issue `resolved` with `resolved_by 'operator-sub'`.
- [ ] Reprocessing again → `duplicate`. An unknown ID → `not_found`.
- [ ] Reprocessing while still unfixable → `failed`, attempts incremented, reason updated.
- [ ] The `pending` branches (step 3) are implemented as specified. Their tests need real refunds
      (T-019) and live in T-022, so this task tests payment events only. That keeps T-021
      parallel with T-019 and T-020.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-13 | as stated | `applied`, V balance credited, issue resolved |
| integration | idempotent | reprocess twice | `applied`, then `duplicate` |
| integration | concurrent | `Promise.all` of two reprocess calls | one `applied`, one `duplicate`, a single effect |
| integration | not found | `reprocess('nope')` | `not_found` |
| integration | still failing | no rule created | `failed no_fee_rule`, attempts 2 |
| integration | reason changes | a payment for unregistered P3 (`failed unknown_platform`), then P3 registered without a rule, then reprocess | `failed no_fee_rule`, attempts 2 |
| integration | invalid payload | an issue from `recordInvalid` | `failed invalid_data`, attempts 2 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
