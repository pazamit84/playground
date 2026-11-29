import { describe, expect, it } from 'vitest';
import { calculateFee, fromMinor, refundFeeReversal } from '../../../src/domain/index.ts';

describe('calculateFee', () => {
  it('charges_10_percent_plus_0_30_on_100_00_usd', () => {
    expect(calculateFee(10000n, { ratePpm: 100000, fixedMinor: 30n })).toBe(1030n);
  });

  it('rounds_29_725_cents_half_up_to_30', () => {
    expect(calculateFee(1025n, { ratePpm: 29000, fixedMinor: 0n })).toBe(30n);
  });

  it('caps_the_fee_at_the_gross', () => {
    expect(calculateFee(20n, { ratePpm: 100000, fixedMinor: 30n })).toBe(20n);
  });

  it('charges_10_percent_plus_0_25_on_50_00_eur_leaving_44_75_net', () => {
    const fee = calculateFee(5000n, { ratePpm: 100000, fixedMinor: 25n });

    expect(fee).toBe(525n);
    expect(fromMinor(5000n - fee, 'EUR')).toBe('44.75');
  });

  it('charges_a_5_percent_override_on_100_00', () => {
    expect(calculateFee(10000n, { ratePpm: 50000, fixedMinor: 0n })).toBe(500n);
  });

  it('charges_nothing_on_a_zero_rule', () => {
    expect(calculateFee(10000n, { ratePpm: 0, fixedMinor: 0n })).toBe(0n);
  });

  it('caps_a_100_percent_rule_with_a_fixed_fee_at_the_gross', () => {
    expect(calculateFee(10000n, { ratePpm: 1_000_000, fixedMinor: 1n })).toBe(10000n);
  });

  it('computes_exactly_at_the_event_limit', () => {
    expect(calculateFee(10n ** 15n, { ratePpm: 29000, fixedMinor: 30n })).toBe(29_000_000_000_030n);
  });
});

describe('refundFeeReversal', () => {
  const payment = { grossMinor: 10000n, feeMinor: 1030n, refundedMinor: 0n, refundedFeeMinor: 0n };

  it('reverses_half_the_fee_for_a_half_refund', () => {
    expect(refundFeeReversal(payment, 5000n)).toBe(515n);
  });

  it('reverses_the_remainder_on_the_refund_that_completes_the_payment', () => {
    const afterFirstHalf = { ...payment, refundedMinor: 5000n, refundedFeeMinor: 515n };

    expect(refundFeeReversal(afterFirstHalf, 5000n)).toBe(1030n - 515n);
  });

  it('reverses_the_whole_fee_on_a_full_refund_taking_9_70_to_minus_80_00', () => {
    const reversal = refundFeeReversal(payment, 10000n);
    const vendorDelta = -(10000n - reversal);

    expect(reversal).toBe(1030n);
    expect(vendorDelta).toBe(-8970n);
    expect(fromMinor(970n + vendorDelta, 'USD')).toBe('-80.00');
  });

  it('adds_up_to_the_fee_over_three_uneven_refunds_without_drift', () => {
    let state = { grossMinor: 1000n, feeMinor: 101n, refundedMinor: 0n, refundedFeeMinor: 0n };
    const reversals: bigint[] = [];

    for (const refundMinor of [333n, 333n, 334n]) {
      const reversal = refundFeeReversal(state, refundMinor);
      reversals.push(reversal);
      state = {
        ...state,
        refundedMinor: state.refundedMinor + refundMinor,
        refundedFeeMinor: state.refundedFeeMinor + reversal,
      };
    }

    expect(reversals).toEqual([34n, 34n, 33n]);
    expect(state.refundedFeeMinor).toBe(101n);
  });
});
