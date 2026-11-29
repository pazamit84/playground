import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MAX_EVENT_AMOUNT_MINOR, minorUnitExponent, toMinor } from '../domain/index.ts';
import { MAX_FAILURE_DETAIL_LENGTH } from '../ledger/processor-types.ts';

const ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
const AMOUNT_PATTERN = /^\d+(\.\d+)?$/;
const MAX_EVENT_ID_LENGTH = 128;
const MAX_ENTITY_ID_LENGTH = 64;
const MAX_REPORTED_ISSUES = 3;
const EVENT_TYPES = ['payment', 'refund', 'payout'] as const;

/** How far in the future `occurred_at` may be before the event is rejected as invalid. */
export const MAX_OCCURRED_AT_SKEW_MS = 3_600_000;

function identifier(maxLength: number) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .regex(ID_PATTERN, { error: 'may contain only letters, digits and . _ : -' });
}

const eventIdSchema = identifier(MAX_EVENT_ID_LENGTH);
const entityId = identifier(MAX_ENTITY_ID_LENGTH);
const amount = z
  .string()
  .regex(AMOUNT_PATTERN, { error: 'must be a decimal string like "100.00"' });
const currency = z.string();

function envelope<T extends (typeof EVENT_TYPES)[number], D extends z.ZodRawShape>(
  eventType: T,
  data: D,
) {
  return z.strictObject({
    schema_version: z.literal(1, { error: 'expected 1' }),
    event_id: eventIdSchema,
    event_type: z.literal(eventType),
    occurred_at: z.iso.datetime({ offset: true, error: 'must be an RFC 3339 time with an offset' }),
    data: z.strictObject(data),
  });
}

/** The canonical event v1 wire format: strict at every level, so unknown keys are rejected. */
export const canonicalEventWireSchema = z.discriminatedUnion('event_type', [
  envelope('payment', {
    platform_id: entityId,
    vendor_id: entityId,
    payment_id: entityId,
    amount,
    currency,
  }),
  envelope('refund', { refund_id: entityId, payment_id: entityId, amount, currency }),
  envelope('payout', {
    platform_id: entityId,
    vendor_id: entityId,
    payout_id: entityId,
    amount,
    currency,
  }),
]);

type WireEvent = z.output<typeof canonicalEventWireSchema>;

interface BaseEvent {
  eventId: string;
  occurredAt: Date;
  amountMinor: bigint;
  currency: string;
  /** The candidate exactly as received, stored so the event can be reprocessed. */
  payload: unknown;
}

export interface PaymentEvent extends BaseEvent {
  eventType: 'payment';
  platformId: string;
  vendorId: string;
  paymentId: string;
}

export interface RefundEvent extends BaseEvent {
  eventType: 'refund';
  refundId: string;
  paymentId: string;
}

export interface PayoutEvent extends BaseEvent {
  eventType: 'payout';
  platformId: string;
  vendorId: string;
  payoutId: string;
}

export type CanonicalEvent = PaymentEvent | RefundEvent | PayoutEvent;

export type EventTypeOrUnknown = 'payment' | 'refund' | 'payout' | 'unknown';

export type ParseResult =
  | { ok: true; event: CanonicalEvent }
  | {
      ok: false;
      eventId: string;
      eventType: EventTypeOrUnknown;
      reason: 'invalid_data';
      detail: string;
      payload: unknown;
    };

type InvalidResult = Extract<ParseResult, { ok: false }>;

/**
 * Validates a candidate against canonical event v1 and converts its amount to minor units.
 * Never throws: anything invalid, whatever its shape, becomes an `invalid_data` result with an
 * event ID that is stable for identical messages.
 */
export function parseCanonicalEvent(candidate: unknown, now: Date = new Date()): ParseResult {
  if (typeof candidate === 'string') {
    return invalid(candidate, 'body is not valid JSON');
  }
  const parsed = canonicalEventWireSchema.safeParse(candidate);
  if (!parsed.success) {
    return invalid(candidate, describeIssues(parsed.error));
  }
  const problem = findSemanticProblem(parsed.data, now);
  if (problem !== null) {
    return invalid(candidate, problem);
  }
  return { ok: true, event: toCanonicalEvent(parsed.data, candidate) };
}

function findSemanticProblem(wire: WireEvent, now: Date): string | null {
  const { amount: decimalAmount, currency: currencyCode } = wire.data;
  const exponent = tryMinorUnitExponent(currencyCode);
  if (exponent === null) {
    return `data.currency: unsupported ${currencyCode}`;
  }
  const fractionDigits = decimalAmount.split('.')[1]?.length ?? 0;
  if (fractionDigits > exponent) {
    return `data.amount: excess scale for ${currencyCode} (max ${exponent} decimals)`;
  }
  const amountMinor = toMinor(decimalAmount, currencyCode);
  if (amountMinor <= 0n) {
    return 'amount must be greater than 0';
  }
  if (amountMinor > MAX_EVENT_AMOUNT_MINOR) {
    return 'amount exceeds the per-event limit';
  }
  if (Date.parse(wire.occurred_at) > now.getTime() + MAX_OCCURRED_AT_SKEW_MS) {
    return 'occurred_at is more than 1 h in the future';
  }
  return null;
}

function tryMinorUnitExponent(currencyCode: string): number | null {
  try {
    return minorUnitExponent(currencyCode);
  } catch {
    return null;
  }
}

function toCanonicalEvent(wire: WireEvent, payload: unknown): CanonicalEvent {
  const base = {
    eventId: wire.event_id,
    occurredAt: new Date(wire.occurred_at),
    amountMinor: toMinor(wire.data.amount, wire.data.currency),
    currency: wire.data.currency,
    payload,
  };
  switch (wire.event_type) {
    case 'payment':
      return {
        ...base,
        eventType: 'payment',
        platformId: wire.data.platform_id,
        vendorId: wire.data.vendor_id,
        paymentId: wire.data.payment_id,
      };
    case 'refund':
      return {
        ...base,
        eventType: 'refund',
        refundId: wire.data.refund_id,
        paymentId: wire.data.payment_id,
      };
    case 'payout':
      return {
        ...base,
        eventType: 'payout',
        platformId: wire.data.platform_id,
        vendorId: wire.data.vendor_id,
        payoutId: wire.data.payout_id,
      };
  }
}

function invalid(candidate: unknown, detail: string): InvalidResult {
  return {
    ok: false,
    eventId: failureEventId(candidate),
    eventType: failureEventType(candidate),
    reason: 'invalid_data',
    detail: detail.slice(0, MAX_FAILURE_DETAIL_LENGTH),
    payload: candidate,
  };
}

function readField(candidate: unknown, key: string): unknown {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
    return undefined;
  }
  return (candidate as Record<string, unknown>)[key];
}

/** The candidate's own event ID when usable, otherwise a hash so identical bad messages deduplicate. */
function failureEventId(candidate: unknown): string {
  const eventId = readField(candidate, 'event_id');
  if (typeof eventId === 'string' && eventIdSchema.safeParse(eventId).success) {
    return eventId;
  }
  return `invalid:${createHash('sha256').update(fingerprint(candidate)).digest('hex')}`;
}

function fingerprint(candidate: unknown): string {
  if (typeof candidate === 'string') {
    return candidate;
  }
  try {
    return JSON.stringify(candidate) ?? String(candidate);
  } catch {
    // Values JSON can't represent (cycles, bigint) never come from a message body.
    return String(candidate);
  }
}

function failureEventType(candidate: unknown): EventTypeOrUnknown {
  const eventType = readField(candidate, 'event_type');
  return EVENT_TYPES.find((knownType) => knownType === eventType) ?? 'unknown';
}

function describeIssues(error: z.ZodError): string {
  return error.issues.slice(0, MAX_REPORTED_ISSUES).map(describeIssue).join('; ');
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const message =
    issue.code === 'unrecognized_keys'
      ? `unrecognized key ${issue.keys.map((key) => `'${key}'`).join(', ')}`
      : issue.message;
  const path = issue.path.map(String).join('.');
  return path === '' ? message : `${path}: ${message}`;
}
