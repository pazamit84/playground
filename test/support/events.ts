/** Canonical event v1 wire candidates for tests, with any `data` field overridden. */

export const OCCURRED_AT = '2026-11-25T10:00:00.000Z';

type DataOverrides = Record<string, unknown>;

export function paymentCandidate(data: DataOverrides = {}, eventId = 'evt-pay-1') {
  return {
    schema_version: 1,
    event_id: eventId,
    event_type: 'payment',
    occurred_at: OCCURRED_AT,
    data: {
      platform_id: 'P1',
      vendor_id: 'V1',
      payment_id: 'PAY-1',
      amount: '100.00',
      currency: 'USD',
      ...data,
    },
  };
}

export function refundCandidate(data: DataOverrides = {}, eventId = 'evt-ref-1') {
  return {
    schema_version: 1,
    event_id: eventId,
    event_type: 'refund',
    occurred_at: OCCURRED_AT,
    data: { refund_id: 'REF-1', payment_id: 'PAY-1', amount: '50.00', currency: 'USD', ...data },
  };
}

export function payoutCandidate(data: DataOverrides = {}, eventId = 'evt-out-1') {
  return {
    schema_version: 1,
    event_id: eventId,
    event_type: 'payout',
    occurred_at: OCCURRED_AT,
    data: {
      platform_id: 'P1',
      vendor_id: 'V1',
      payout_id: 'OUT-1',
      amount: '80.00',
      currency: 'USD',
      ...data,
    },
  };
}
