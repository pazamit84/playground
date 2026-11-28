---
id: T-008
title: Implement the event_issue repository for pending and failed events
milestone: M1
status: todo
depends_on: [T-004, T-006]
size: M
---

# T-008: Implement the event_issue repository for pending and failed events

## Context
Events that can't be applied are kept in `event_issue`. A refund whose payment hasn't arrived is
**pending** for up to 24 h. Any other rejection is **failed**, and operators can list and
reprocess failed events. When an issue is finally applied it becomes **resolved**, and the row is
kept for audit. This task provides every query on that table, so the processor (T-009), the
pending-refund logic (T-019), reprocessing (T-021), the sweeper (T-022), the ops API (T-023) and
the gauges (T-034) can work in parallel without editing a shared file.

## Objective
`src/ledger/issue-repository.ts` implements the full contract below against the real table.

## Scope
**In scope**
- `src/ledger/issue-repository.ts` and its integration test.

**Out of scope** (handled elsewhere: do not implement)
- Deciding when to create, resolve or expire issues → T-009, T-019, T-021, T-022
- HTTP serialization → T-023

## Inputs from dependencies
- T-004: table `event_issue(event_id PK, event_type, status IN ('pending','failed','resolved'), reason (FailureReason values), detail ≤ 1000 chars, payload jsonb, platform_id, payment_id, first_received_at, last_attempt_at, attempts int default 1, retry_until, resolved_at, resolved_by)`,
  index `ix_issue_status_age (status, first_received_at, event_id)`, partial index
  `ix_issue_pending_payment (payment_id) WHERE status='pending'`. Table `payment(payment_id PK, …)`.
- T-006: `FailureReason` from `src/ledger/processor-types.ts`; `EventTypeOrUnknown` from
  `src/ingestion/index.ts`.
- T-003: `Queryable`, `Tx`, `PageRequest`, `Page`, `toPage` from `src/db/index.ts`; `createTestDatabase()`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/ledger/issue-repository.ts` | |
| create | `test/integration/ledger/issue-repository.test.ts` | |

**Follow the pattern in:** `src/ledger/ledger-repository.ts` (T-007) if merged, otherwise
`src/db/transaction.ts` (T-003).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `pg@^8.23.1` | queries | no (already present) |

**Contracts to implement** (do not change)
```ts
export type IssueStatus = 'pending' | 'failed' | 'resolved';
export interface EventIssue {
  eventId: string; eventType: EventTypeOrUnknown; status: IssueStatus; reason: FailureReason;
  detail: string | null; payload: unknown; platformId: string | null; paymentId: string | null;
  firstReceivedAt: Date; lastAttemptAt: Date; attempts: number; retryUntil: Date | null;
  resolvedAt: Date | null; resolvedBy: string | null;
}
export interface IssueListKey { firstReceivedAt: Date; eventId: string }

export function insertFailedIssue(q: Queryable, i: {
  eventId: string; eventType: EventTypeOrUnknown; reason: FailureReason; detail: string;
  payload: unknown; platformId: string | null; paymentId: string | null; now: Date;
}): Promise<void>;                                   // ON CONFLICT (event_id) DO NOTHING
export function insertPendingIssue(tx: Tx, i: {
  eventId: string; payload: unknown; paymentId: string; now: Date; retryUntil: Date;
}): Promise<void>;                                   // event_type 'refund', reason 'unknown_payment', ON CONFLICT DO NOTHING
export function lockIssue(tx: Tx, eventId: string): Promise<EventIssue | null>;            // SELECT … FOR UPDATE
export function lockPendingIssuesForPayment(tx: Tx, paymentId: string): Promise<EventIssue[]>;
// status='pending' AND payment_id=$1, FOR UPDATE, ORDER BY first_received_at, event_id
export function markIssueResolved(tx: Tx, eventId: string, resolvedBy: string, now: Date): Promise<void>;
export function recordFailedAttempt(q: Queryable, eventId: string, a: {
  status: 'pending' | 'failed'; reason: FailureReason; detail: string; now: Date;
}): Promise<void>;                                   // attempts+1, last_attempt_at=now, status, reason, detail
export function expirePendingIssues(q: Queryable, now: Date): Promise<string[]>;
// pending AND retry_until < now → status 'failed', reason 'unknown_payment', detail 'payment not received within 24 h'; returns the event IDs
export function listPendingIssuesWithPayment(q: Queryable, limit: number): Promise<string[]>;
// event IDs of pending issues whose payment_id now exists in payment, oldest first
export function listIssues(q: Queryable, filter: {
  status: IssueStatus; reason: FailureReason | null; platformId: string | null;
}, page: PageRequest<IssueListKey>): Promise<Page<EventIssue, IssueListKey>>;
// ORDER BY first_received_at ASC, event_id ASC; keyset (first_received_at, event_id) > ($1, $2)
export function countOpenIssues(q: Queryable): Promise<{
  failedOpen: number; oldestFailedAt: Date | null; pendingOpen: number;
}>;
```

**Behavior and rules**
- `detail` is truncated to 1,000 characters before every write (the column checks ≤ 1000).
- `payload` is written with `JSON.stringify(payload)` cast to `jsonb`. A raw-string payload becomes
  a JSON string value. It is read back as parsed JSON.
- `insertFailedIssue` sets `status 'failed'`, `first_received_at = last_attempt_at = now`,
  `attempts 1`. It does nothing if the event already has an issue.
- `insertPendingIssue` sets `status 'pending'`, `platform_id NULL` (a refund has no platform until
  its payment is known) and `retry_until`.
- `markIssueResolved`: `status 'resolved'`, `resolved_at = now`, `resolved_by`. It doesn't change
  `reason` (kept for audit).
- `listIssues` fetches `limit + 1` rows and uses `toPage`. Filtering by `reason` and `platform_id`
  is optional (`null` = no filter). All SQL uses the `ix_issue_status_age` order.
- `countOpenIssues`: `failedOpen` = count where `status='failed'`, `oldestFailedAt` = min
  `first_received_at` of failed, `pendingOpen` = count of pending.

## Provides
- Every export above from `src/ledger/issue-repository.ts`, imported by path.

## Acceptance criteria
- [ ] Every function in the contract is implemented and covered by a test.
- [ ] `expirePendingIssues` fails exactly the pending issues with `retry_until < now` and leaves the others.
- [ ] `listIssues` pages through 7 failed issues with `limit 3` in 3 pages, in `first_received_at, event_id` order, with no duplicates.
- [ ] A 1,500-character detail is stored as 1,000 characters.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | insert failed | eventId E1, reason `no_fee_rule` | row with status failed, attempts 1 |
| integration | failed twice | same E1 again | still one row, unchanged |
| integration | pending | E2, payment PAY-9, retryUntil now+24h | status pending, platform_id NULL, event_type 'refund' |
| integration | lock pending by payment | E2, E3 pending for PAY-9, E4 for PAY-8 | `[E2, E3]` in first_received_at order |
| integration | resolve | `markIssueResolved(E2, 'system', now)` | status resolved, resolved_by 'system', reason unchanged |
| integration | failed attempt | `recordFailedAttempt(E1, { status: 'failed', reason: 'unknown_platform', … })` | attempts 2, reason updated, last_attempt_at = now |
| integration | expire | pending with retry_until now−1s and now+1s | only the first becomes failed `unknown_payment`, ID returned |
| integration | pending with payment | pending E5 for PAY-5, insert a payment row PAY-5 | `listPendingIssuesWithPayment` returns `['E5']` |
| integration | list filters | failed issues across 2 platforms and 2 reasons | each filter returns the matching subset |
| integration | paging | 7 failed, limit 3 | pages of 3, 3, 1; last `nextKey null` |
| integration | counts | 2 failed (oldest t0), 1 pending, 1 resolved | `{ failedOpen: 2, oldestFailedAt: t0, pendingOpen: 1 }` |
| integration | raw payload | payload `'{oops'` (string) | read back as the string `'{oops'` |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
