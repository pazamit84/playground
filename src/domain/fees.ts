import { roundHalfUpDiv } from './money.ts';

const PPM_DENOMINATOR = 1_000_000n;

/** A fee rule's terms: a percentage of the gross in parts per million plus a fixed amount. */
export interface FeeTerms {
  ratePpm: number;
  fixedMinor: bigint;
}

/** What has been charged and refunded so far on one payment, in minor units. */
export interface PaymentRefundState {
  grossMinor: bigint;
  feeMinor: bigint;
  refundedMinor: bigint;
  refundedFeeMinor: bigint;
}

/**
 * Computes the platform fee on a gross amount: the percentage rounded half up, plus the fixed
 * amount, capped at the gross so a vendor is never charged more than it earned.
 */
export function calculateFee(grossMinor: bigint, rule: FeeTerms): bigint {
  const percentageFee = roundHalfUpDiv(grossMinor * BigInt(rule.ratePpm), PPM_DENOMINATOR);
  const fee = percentageFee + rule.fixedMinor;
  if (fee > grossMinor) {
    return grossMinor;
  }
  return fee < 0n ? 0n : fee;
}

/**
 * Computes the share of a payment's fee that a refund gives back, proportional to the refunded
 * amount. The refund that completes the payment gets the unrefunded remainder instead, so the
 * reversals of a fully refunded payment always add up to its fee with no rounding drift.
 */
export function refundFeeReversal(payment: PaymentRefundState, refundMinor: bigint): bigint {
  if (payment.refundedMinor + refundMinor === payment.grossMinor) {
    return payment.feeMinor - payment.refundedFeeMinor;
  }
  return roundHalfUpDiv(payment.feeMinor * refundMinor, payment.grossMinor);
}
