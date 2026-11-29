import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type ParseResult, parseCanonicalEvent } from '../../../src/ingestion/index.ts';
import {
  OCCURRED_AT,
  paymentCandidate,
  payoutCandidate,
  refundCandidate,
} from '../../support/events.ts';

const NOW = new Date(OCCURRED_AT);
const MINUTE_MS = 60_000;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function expectInvalid(result: ParseResult): Extract<ParseResult, { ok: false }> {
  if (result.ok) {
    throw new Error(`expected an invalid result, got ${result.event.eventType}`);
  }
  expect(result.reason).toBe('invalid_data');
  return result;
}

function expectEvent(result: ParseResult) {
  if (!result.ok) {
    throw new Error(`expected a valid event, got: ${result.detail}`);
  }
  return result.event;
}

describe('parseCanonicalEvent: valid events', () => {
  it('maps_every_payment_field_and_converts_100_00_usd_to_10000_minor', () => {
    const candidate = paymentCandidate();

    const event = expectEvent(parseCanonicalEvent(candidate, NOW));

    expect(event).toEqual({
      eventType: 'payment',
      eventId: 'evt-pay-1',
      occurredAt: new Date(OCCURRED_AT),
      amountMinor: 10000n,
      currency: 'USD',
      platformId: 'P1',
      vendorId: 'V1',
      paymentId: 'PAY-1',
      payload: candidate,
    });
    expect(event.payload).toBe(candidate);
  });

  it('parses_a_refund_of_50_00_usd', () => {
    const event = expectEvent(parseCanonicalEvent(refundCandidate(), NOW));

    expect(event).toMatchObject({
      eventType: 'refund',
      refundId: 'REF-1',
      paymentId: 'PAY-1',
      amountMinor: 5000n,
    });
  });

  it('parses_a_payout_of_80_00_usd', () => {
    const event = expectEvent(parseCanonicalEvent(payoutCandidate(), NOW));

    expect(event).toMatchObject({ eventType: 'payout', payoutId: 'OUT-1', amountMinor: 8000n });
  });

  it.each([
    ['1500', 'JPY'],
    ['1.500', 'BHD'],
  ])('converts_%s_%s_to_1500_minor', (amount, currency) => {
    const event = expectEvent(parseCanonicalEvent(paymentCandidate({ amount, currency }), NOW));

    expect(event.amountMinor).toBe(1500n);
  });

  it('accepts_an_amount_exactly_at_the_per_event_limit', () => {
    const candidate = paymentCandidate({ amount: '10000000000000.00' });

    expect(expectEvent(parseCanonicalEvent(candidate, NOW)).amountMinor).toBe(10n ** 15n);
  });

  it('accepts_an_occurred_at_59_minutes_ahead', () => {
    const occurredAt = new Date(NOW.getTime() + 59 * MINUTE_MS).toISOString();
    const candidate = { ...paymentCandidate(), occurred_at: occurredAt };

    expect(parseCanonicalEvent(candidate, NOW).ok).toBe(true);
  });

  it('accepts_an_explicit_numeric_offset', () => {
    const candidate = { ...paymentCandidate(), occurred_at: '2026-11-25T12:00:00+02:00' };

    expect(expectEvent(parseCanonicalEvent(candidate, NOW)).occurredAt).toEqual(NOW);
  });
});

describe('parseCanonicalEvent: invalid data', () => {
  it('rejects_a_negative_amount_naming_the_amount', () => {
    const result = expectInvalid(parseCanonicalEvent(paymentCandidate({ amount: '-1.00' }), NOW));

    expect(result.detail).toContain('amount');
  });

  it('rejects_a_zero_amount', () => {
    const result = expectInvalid(parseCanonicalEvent(paymentCandidate({ amount: '0.00' }), NOW));

    expect(result.detail).toBe('amount must be greater than 0');
  });

  it.each(['XXX', 'usd'])('rejects_the_unsupported_currency_%s', (currency) => {
    const result = expectInvalid(parseCanonicalEvent(paymentCandidate({ currency }), NOW));

    expect(result.detail).toBe(`data.currency: unsupported ${currency}`);
  });

  it.each([
    ['10.255', 'USD', 'data.amount: excess scale for USD (max 2 decimals)'],
    ['1.0', 'JPY', 'data.amount: excess scale for JPY (max 0 decimals)'],
  ])('rejects_the_excess_scale_of_%s_%s', (amount, currency, detail) => {
    const result = expectInvalid(parseCanonicalEvent(paymentCandidate({ amount, currency }), NOW));

    expect(result.detail).toBe(detail);
  });

  it('rejects_an_amount_above_the_per_event_limit', () => {
    const candidate = paymentCandidate({ amount: '10000000000000.01' });

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).detail).toBe(
      'amount exceeds the per-event limit',
    );
  });

  it('rejects_an_occurred_at_61_minutes_ahead', () => {
    const occurredAt = new Date(NOW.getTime() + 61 * MINUTE_MS).toISOString();
    const candidate = { ...paymentCandidate(), occurred_at: occurredAt };

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).detail).toBe(
      'occurred_at is more than 1 h in the future',
    );
  });

  it('rejects_an_occurred_at_without_an_offset', () => {
    const candidate = { ...paymentCandidate(), occurred_at: '2026-11-25T10:00:00' };

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).detail).toContain('occurred_at');
  });

  it.each([2, '1', undefined])('rejects_schema_version_%j', (schemaVersion) => {
    const candidate = { ...paymentCandidate(), schema_version: schemaVersion };

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).detail).toContain(
      'schema_version: expected 1',
    );
  });

  it('rejects_an_unknown_data_key_naming_it', () => {
    const candidate = paymentCandidate({ card_number: '4111' });

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).detail).toBe(
      "data: unrecognized key 'card_number'",
    );
  });

  it('rejects_an_unknown_top_level_key_naming_it', () => {
    const candidate = { ...paymentCandidate(), foo: 1 };

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).detail).toBe(
      "unrecognized key 'foo'",
    );
  });

  it('rejects_an_entity_id_longer_than_64_characters', () => {
    const candidate = paymentCandidate({ payment_id: 'p'.repeat(65) });

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).detail).toContain('data.payment_id');
  });

  it('keeps_the_candidate_as_the_payload', () => {
    const candidate = paymentCandidate({ amount: '0' });

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).payload).toBe(candidate);
  });

  it('keeps_a_usable_event_id_and_type_from_the_candidate', () => {
    const result = expectInvalid(parseCanonicalEvent(refundCandidate({ amount: '0' }), NOW));

    expect(result.eventId).toBe('evt-ref-1');
    expect(result.eventType).toBe('refund');
  });

  it('hashes_the_candidate_when_its_event_id_is_unusable', () => {
    const candidate = paymentCandidate({}, 'evt with space');

    const result = expectInvalid(parseCanonicalEvent(candidate, NOW));

    expect(result.eventId).toBe(`invalid:${sha256(JSON.stringify(candidate))}`);
    expect(result.eventType).toBe('payment');
  });

  it('caps_the_detail_at_1000_characters', () => {
    const candidate = { ...paymentCandidate(), [`k${'x'.repeat(2000)}`]: 1 };

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).detail.length).toBe(1000);
  });

  it.each([
    ['null', null],
    ['a number', 42],
    ['an array', []],
    ['an empty object', {}],
    ['undefined', undefined],
    ['a deep object', { a: { b: { c: { d: [1, { e: null }] } } } }],
  ])('returns_invalid_without_throwing_for_%s', (_case, candidate) => {
    const result = expectInvalid(parseCanonicalEvent(candidate, NOW));

    expect(result.eventId).toMatch(/^invalid:[0-9a-f]{64}$/);
    expect(result.eventType).toBe('unknown');
  });

  it('reports_an_unknown_event_type_as_unknown', () => {
    const candidate = { ...paymentCandidate(), event_type: 'chargeback' };

    const result = expectInvalid(parseCanonicalEvent(candidate, NOW));

    expect(result.eventId).toBe('evt-pay-1');
    expect(result.eventType).toBe('unknown');
  });

  it('rejects_a_non_object_data', () => {
    const candidate = { ...paymentCandidate(), data: 'x' };

    expect(expectInvalid(parseCanonicalEvent(candidate, NOW)).detail).toContain('data');
  });

  it('gives_identical_bad_messages_the_same_event_id', () => {
    const first = expectInvalid(parseCanonicalEvent({ broken: true }, NOW));
    const second = expectInvalid(parseCanonicalEvent({ broken: true }, NOW));

    expect(first.eventId).toBe(second.eventId);
  });
});
