---
id: T-023
title: Implement the operator failed-events list and reprocess routes, plus the failed-events runbook
milestone: M2
status: todo
depends_on: [T-012, T-021]
size: M
---

# T-023: Implement the operator failed-events list and reprocess routes, plus the failed-events runbook

## Context
Operators need to see events that couldn't be applied, with the reason, and to trigger
reprocessing of one or more of them after fixing the cause (FR-15, FR-16, US-8). The product
brief also names an operator runbook for failed events as a launch dependency. Both route
contracts and stubs exist (T-011), and the processor's `reprocess` exists (T-021).

## Objective
`GET /v1/ops/failed-events` lists issues with filters and keyset pagination.
`POST /v1/ops/failed-events/reprocess` reprocesses up to 100 IDs and reports each outcome.
AC-13 passes over HTTP.

## Scope
**In scope**
- The handler bodies in `src/api/routes/list-failed-events.ts` and `src/api/routes/reprocess-failed-events.ts`.
- `docs/runbooks/failed-events.md`.
- Integration tests.

**Out of scope** (handled elsewhere: do not implement)
- The negative-balances route → T-024. The DLQ redrive tooling (the SQS console or API, described in the runbook only)

## Inputs from dependencies
- T-011 schemas:
  - `src/api/contracts/list-failed-events.ts`: query `{ status: 'failed'|'pending'|'resolved' (default 'failed'), reason?: FailureReason, platform_id?: id, limit (1–100, default 50), cursor? }`.
    200 `{ data: [{ event_id, event_type, status, reason, reason_text, detail|null, platform_id|null, payment_id|null, first_received_at, last_attempt_at, attempts, retry_until|null, payload }], next_cursor }`.
  - `src/api/contracts/reprocess-failed-events.ts`: body `{ event_ids: string[] }` (1–100 unique).
    200 `{ results: [{ event_id, outcome: 'applied'|'failed'|'pending'|'not_found'|'already_applied', reason: FailureReason|null }] }`.
  - Both are operator-only (enforced by the server).
- T-008: `listIssues(q, { status, reason, platformId }, { limit, after }) → Page<EventIssue, IssueListKey>`, with `IssueListKey { firstReceivedAt, eventId }`.
- T-021: `deps.processor.reprocess(eventId, actor)`.
- T-006: `FAILURE_REASON_TEXT` (`src/ledger/processor-types.ts`).
- T-012: `encodeCursor`, `decodeCursor` (`src/api/pagination.ts`); `createTestApi(pool, { processor })`, `bearer`.
- T-009, T-005: `createEventProcessor`, `createRuleVersion`, and `test/support/ledger.ts` for the AC-13 scenario.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| modify | `src/api/routes/list-failed-events.ts` | the handler body |
| modify | `src/api/routes/reprocess-failed-events.ts` | the handler body |
| create | `docs/runbooks/failed-events.md` | |
| create | `test/integration/api/ops-failed-events.test.ts` | |

**Follow the pattern in:** `src/api/routes/get-vendor-balances.ts` (T-016).

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| none new | | no |

**Contracts to implement**
```http
GET /v1/ops/failed-events?status=failed&reason=no_fee_rule&platform_id=P2&limit=50
→ 200 { "data": [ { "event_id": "evt_1", "event_type": "payment", "status": "failed", "reason": "no_fee_rule",
        "reason_text": "no fee rule", "detail": "no fee rule in effect at 2026-11-25T10:00:00.000Z", "platform_id": "P2",
        "payment_id": "PAY-1", "first_received_at": "…", "last_attempt_at": "…", "attempts": 1, "retry_until": null,
        "payload": { … } } ], "next_cursor": null }

POST /v1/ops/failed-events/reprocess   { "event_ids": ["evt_1", "evt_2"] }
→ 200 { "results": [ { "event_id": "evt_1", "outcome": "applied", "reason": null },
                     { "event_id": "evt_2", "outcome": "failed", "reason": "no_fee_rule" } ] }
```

**Behavior and rules**
- **List:** the cursor key is `{ t: firstReceivedAt ISO, id: eventId }`, bound to the filters
  `{ status, reason, platform_id }`. Map `EventIssue` → item, with `reason_text = FAILURE_REASON_TEXT[reason]`
  and timestamps as ISO. Order `first_received_at ASC, event_id ASC`.
- **Reprocess:** IDs are processed **sequentially**, each in its own transaction (inside
  `reprocess`), synchronously. The results keep request order. Outcome mapping:
  `applied → applied, reason null`; `failed → failed, reason`; `pending → pending, reason 'unknown_payment'`;
  `not_found → not_found, null`; `duplicate → already_applied, null`. `actor = claims.sub`.
  A thrown error for one ID aborts the request with 500/503 (the IDs already handled stay
  applied, and re-sending is safe because reprocess is idempotent).
- **Runbook** (`docs/runbooks/failed-events.md`):
  - What each reason means and how to fix it: `no_fee_rule` → create the rule (back-date the
    first rule if needed); `unknown_platform` → register the platform; `invalid_data` → fix
    upstream and republish, since the payload can't be edited; `unknown_payment` → confirm with
    upstream, then reprocess after the payment arrives; `exceeds_refundable_amount`,
    `currency_mismatch` and `duplicate_*` → investigate upstream.
  - How to list and reprocess (curl examples), the 1 h oldest-failed alert, and DLQ handling
    (inspect, fix, redrive with the SQS console or `aws sqs start-message-move-task`).

## Provides
- Working ops failed-events routes, and the runbook.

## Acceptance criteria
- [ ] AC-13 over HTTP: a P2 payment fails `no_fee_rule`. An operator creates P2's first rule back-dated. `POST …/reprocess` → `applied`. `GET …/failed-events` (status failed) no longer lists it, and `status=resolved` does.
- [ ] AC-6, AC-8, AC-12, AC-25: the list shows `reason_text` "exceeds refundable amount", "unknown payment", "no fee rule", "invalid data" for such events.
- [ ] Pagination across 120 failed events with `limit 50` returns 50, 50, 20, without duplicates.
- [ ] Reprocessing an already-applied ID → `already_applied`. An unknown ID → `not_found`.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | AC-13 | as stated, real processor via `createTestApi(pool, { processor })` | as stated |
| integration | filters | failed issues across P1 and P2 and two reasons | `platform_id`, `reason` and `status` filters |
| integration | paging | 120 issues | 3 pages. A cursor reused with another filter → 400 `invalid_cursor` |
| integration | reason text | issues with each reason | the matching `reason_text` |
| integration | mixed batch | `[applied-able, still-failing, unknown, resolved]` | `applied`, `failed` + reason, `not_found`, `already_applied` in order |
| integration | role | platform_admin token | 403 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
