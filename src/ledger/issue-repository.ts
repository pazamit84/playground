import { type Page, type PageRequest, type Queryable, type Tx, toPage } from '../db/index.ts';
import type { EventTypeOrUnknown } from '../ingestion/index.ts';
import { type FailureReason, MAX_FAILURE_DETAIL_LENGTH } from './processor-types.ts';

export type IssueStatus = 'pending' | 'failed' | 'resolved';

/** An event that couldn't be applied: pending (waiting for its payment), failed, or resolved. */
export interface EventIssue {
  eventId: string;
  eventType: EventTypeOrUnknown;
  status: IssueStatus;
  reason: FailureReason;
  detail: string | null;
  payload: unknown;
  platformId: string | null;
  paymentId: string | null;
  firstReceivedAt: Date;
  lastAttemptAt: Date;
  attempts: number;
  retryUntil: Date | null;
  resolvedAt: Date | null;
  resolvedBy: string | null;
}

/** The keyset position in an issue listing. */
export interface IssueListKey {
  firstReceivedAt: Date;
  eventId: string;
}

interface EventIssueRow {
  event_id: string;
  event_type: EventTypeOrUnknown;
  status: IssueStatus;
  reason: FailureReason;
  detail: string | null;
  payload: unknown;
  platform_id: string | null;
  payment_id: string | null;
  first_received_at: Date;
  last_attempt_at: Date;
  attempts: number;
  retry_until: Date | null;
  resolved_at: Date | null;
  resolved_by: string | null;
}

const ISSUE_COLUMNS = `event_id, event_type, status, reason, detail, payload, platform_id,
  payment_id, first_received_at, last_attempt_at, attempts, retry_until, resolved_at, resolved_by`;

const PENDING_EXPIRED_DETAIL = 'payment not received within 24 h';

function toEventIssue(row: EventIssueRow): EventIssue {
  return {
    eventId: row.event_id,
    eventType: row.event_type,
    status: row.status,
    reason: row.reason,
    detail: row.detail,
    payload: row.payload,
    platformId: row.platform_id,
    paymentId: row.payment_id,
    firstReceivedAt: row.first_received_at,
    lastAttemptAt: row.last_attempt_at,
    attempts: row.attempts,
    retryUntil: row.retry_until,
    resolvedAt: row.resolved_at,
    resolvedBy: row.resolved_by,
  };
}

function storableDetail(detail: string): string {
  return detail.slice(0, MAX_FAILURE_DETAIL_LENGTH);
}

/** Serializes any payload, including a raw message string, as a JSON value for the jsonb column. */
function storablePayload(payload: unknown): string {
  return JSON.stringify(payload ?? null);
}

/** Records a failed event. Does nothing when the event already has an issue. */
export async function insertFailedIssue(
  q: Queryable,
  issue: {
    eventId: string;
    eventType: EventTypeOrUnknown;
    reason: FailureReason;
    detail: string;
    payload: unknown;
    platformId: string | null;
    paymentId: string | null;
    now: Date;
  },
): Promise<void> {
  await q.query(
    `INSERT INTO event_issue (event_id, event_type, status, reason, detail, payload, platform_id,
       payment_id, first_received_at, last_attempt_at, attempts)
     VALUES ($1, $2, 'failed', $3, $4, $5::jsonb, $6, $7, $8, $8, 1)
     ON CONFLICT (event_id) DO NOTHING`,
    [
      issue.eventId,
      issue.eventType,
      issue.reason,
      storableDetail(issue.detail),
      storablePayload(issue.payload),
      issue.platformId,
      issue.paymentId,
      issue.now,
    ],
  );
}

/**
 * Parks a refund whose payment hasn't arrived. It has no platform yet, because a refund names
 * only its payment. Does nothing when the event already has an issue.
 */
export async function insertPendingIssue(
  tx: Tx,
  issue: { eventId: string; payload: unknown; paymentId: string; now: Date; retryUntil: Date },
): Promise<void> {
  await tx.query(
    `INSERT INTO event_issue (event_id, event_type, status, reason, payload, platform_id,
       payment_id, first_received_at, last_attempt_at, attempts, retry_until)
     VALUES ($1, 'refund', 'pending', 'unknown_payment', $2::jsonb, NULL, $3, $4, $4, 1, $5)
     ON CONFLICT (event_id) DO NOTHING`,
    [issue.eventId, storablePayload(issue.payload), issue.paymentId, issue.now, issue.retryUntil],
  );
}

export async function lockIssue(tx: Tx, eventId: string): Promise<EventIssue | null> {
  const result = await tx.query<EventIssueRow>(
    `SELECT ${ISSUE_COLUMNS} FROM event_issue WHERE event_id = $1 FOR UPDATE`,
    [eventId],
  );
  const row = result.rows[0];
  return row ? toEventIssue(row) : null;
}

/** Locks the refunds waiting on a payment, oldest first. */
export async function lockPendingIssuesForPayment(
  tx: Tx,
  paymentId: string,
): Promise<EventIssue[]> {
  const result = await tx.query<EventIssueRow>(
    `SELECT ${ISSUE_COLUMNS} FROM event_issue
     WHERE status = 'pending' AND payment_id = $1
     ORDER BY first_received_at, event_id
     FOR UPDATE`,
    [paymentId],
  );
  return result.rows.map(toEventIssue);
}

/** Marks an issue as applied. Its reason is kept for the audit trail. */
export async function markIssueResolved(
  tx: Tx,
  eventId: string,
  resolvedBy: string,
  now: Date,
): Promise<void> {
  await tx.query(
    `UPDATE event_issue SET status = 'resolved', resolved_at = $2, resolved_by = $3
     WHERE event_id = $1`,
    [eventId, now, resolvedBy],
  );
}

/** Records another attempt that didn't apply the event, with its latest outcome. */
export async function recordFailedAttempt(
  q: Queryable,
  eventId: string,
  attempt: { status: 'pending' | 'failed'; reason: FailureReason; detail: string; now: Date },
): Promise<void> {
  await q.query(
    `UPDATE event_issue
     SET attempts = attempts + 1, last_attempt_at = $2, status = $3, reason = $4, detail = $5
     WHERE event_id = $1`,
    [eventId, attempt.now, attempt.status, attempt.reason, storableDetail(attempt.detail)],
  );
}

/** Fails every pending refund whose wait for its payment has run out, and returns their IDs. */
export async function expirePendingIssues(q: Queryable, now: Date): Promise<string[]> {
  const result = await q.query<{ event_id: string }>(
    `UPDATE event_issue
     SET status = 'failed', reason = 'unknown_payment', detail = $2
     WHERE status = 'pending' AND retry_until < $1
     RETURNING event_id`,
    [now, PENDING_EXPIRED_DETAIL],
  );
  return result.rows.map((row) => row.event_id);
}

/** Returns pending refunds whose payment has arrived since, oldest first. */
export async function listPendingIssuesWithPayment(q: Queryable, limit: number): Promise<string[]> {
  const result = await q.query<{ event_id: string }>(
    `SELECT issue.event_id FROM event_issue issue
     WHERE issue.status = 'pending'
       AND EXISTS (SELECT 1 FROM payment WHERE payment.payment_id = issue.payment_id)
     ORDER BY issue.first_received_at, issue.event_id
     LIMIT $1`,
    [limit],
  );
  return result.rows.map((row) => row.event_id);
}

/** Lists issues of one status, oldest first, optionally filtered by reason and platform. */
export async function listIssues(
  q: Queryable,
  filter: { status: IssueStatus; reason: FailureReason | null; platformId: string | null },
  page: PageRequest<IssueListKey>,
): Promise<Page<EventIssue, IssueListKey>> {
  const result = await q.query<EventIssueRow>(
    `SELECT ${ISSUE_COLUMNS} FROM event_issue
     WHERE status = $1
       AND ($2::text IS NULL OR reason = $2)
       AND ($3::text IS NULL OR platform_id = $3)
       AND ($4::timestamptz IS NULL OR (first_received_at, event_id) > ($4, $5::text))
     ORDER BY first_received_at, event_id
     LIMIT $6`,
    [
      filter.status,
      filter.reason,
      filter.platformId,
      page.after?.firstReceivedAt ?? null,
      page.after?.eventId ?? null,
      page.limit + 1,
    ],
  );
  return toPage(result.rows.map(toEventIssue), page.limit, (issue) => ({
    firstReceivedAt: issue.firstReceivedAt,
    eventId: issue.eventId,
  }));
}

/** Counts the open issues, for monitoring. */
export async function countOpenIssues(
  q: Queryable,
): Promise<{ failedOpen: number; oldestFailedAt: Date | null; pendingOpen: number }> {
  const result = await q.query<{
    failed_open: number;
    oldest_failed_at: Date | null;
    pending_open: number;
  }>(
    `SELECT count(*) FILTER (WHERE status = 'failed')::integer AS failed_open,
            min(first_received_at) FILTER (WHERE status = 'failed') AS oldest_failed_at,
            count(*) FILTER (WHERE status = 'pending')::integer AS pending_open
     FROM event_issue
     WHERE status IN ('failed', 'pending')`,
  );
  const counts = result.rows[0];
  return {
    failedOpen: counts?.failed_open ?? 0,
    oldestFailedAt: counts?.oldest_failed_at ?? null,
    pendingOpen: counts?.pending_open ?? 0,
  };
}
