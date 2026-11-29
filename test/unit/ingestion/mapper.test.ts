import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { identityMapper, parseCanonicalEvent } from '../../../src/ingestion/index.ts';
import { FAILURE_REASON_TEXT, FAILURE_REASONS } from '../../../src/ledger/processor-types.ts';
import { paymentCandidate } from '../../support/events.ts';

describe('identityMapper', () => {
  it('parses_a_json_body', () => {
    const candidate = paymentCandidate();

    expect(identityMapper.toCanonical(JSON.stringify(candidate))).toEqual(candidate);
  });

  it('returns_a_body_that_is_not_json_as_the_raw_string', () => {
    expect(identityMapper.toCanonical('{oops')).toBe('{oops');
  });

  it('turns_a_non_json_body_into_a_stable_invalid_event', () => {
    const result = parseCanonicalEvent(identityMapper.toCanonical('{oops'));

    expect(result).toEqual({
      ok: false,
      eventId: `invalid:${createHash('sha256').update('{oops').digest('hex')}`,
      eventType: 'unknown',
      reason: 'invalid_data',
      detail: 'body is not valid JSON',
      payload: '{oops',
    });
  });
});

describe('failure reasons', () => {
  it('has_display_text_for_exceeds_refundable_amount', () => {
    expect(FAILURE_REASON_TEXT.exceeds_refundable_amount).toBe('exceeds refundable amount');
  });

  it('lists_every_reason_the_event_issue_table_accepts', () => {
    expect([...FAILURE_REASONS].sort()).toEqual([
      'currency_mismatch',
      'duplicate_payment_id',
      'duplicate_payout_id',
      'duplicate_refund_id',
      'exceeds_refundable_amount',
      'invalid_data',
      'no_fee_rule',
      'unknown_payment',
      'unknown_platform',
    ]);
  });
});
