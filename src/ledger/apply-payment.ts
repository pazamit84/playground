import type { Tx } from '../db/index.ts';
import { calculateFee } from '../domain/index.ts';
import { type FeeRule, findRuleInEffect } from '../fee-rules/index.ts';
import type { PaymentEvent } from '../ingestion/index.ts';
import { platformExists } from '../platforms/index.ts';
import { applyFeeAggregates } from './aggregate-repository.ts';
import type { ApplyFn, ApplyResult } from './apply-types.ts';
import { type AccountKind, lockPayment, postToLedger } from './ledger-repository.ts';
import { insertPayment } from './payment-repository.ts';
import type { FailureReason } from './processor-types.ts';
import { ensureVendor } from './vendor-repository.ts';

interface PaymentAmounts {
  grossMinor: bigint;
  feeMinor: bigint;
  netMinor: bigint;
}

/**
 * Applies a payment: charges the fee rule in effect when it occurred, credits the vendor the
 * net and the platform the fee. Locks are taken in a fixed order (payment, vendor balance,
 * platform-fee balance) so concurrent events can't deadlock.
 */
export const applyPayment: ApplyFn<PaymentEvent> = async (tx, event, ctx) => {
  await lockPayment(tx, event.paymentId);
  const ruleOrRejection = await resolveFeeRule(tx, event);
  if ('kind' in ruleOrRejection) {
    return ruleOrRejection;
  }
  await ensureVendor(tx, event.platformId, event.vendorId, event.eventId);
  const amounts = chargeFee(event, ruleOrRejection);
  const isNewPayment = await recordPayment(tx, event, ruleOrRejection.versionId, amounts);
  if (!isNewPayment) {
    return rejected(
      'duplicate_payment_id',
      `payment ${event.paymentId} already recorded by another event`,
    );
  }
  await postToLedger(tx, paymentPosting(event, 'vendor', amounts), ctx.now);
  await applyFeeAggregates(tx, {
    platformId: event.platformId,
    vendorId: event.vendorId,
    currency: event.currency,
    occurredAt: event.occurredAt,
    deltaMinor: amounts.feeMinor,
  });
  // Refunds parked while waiting for this payment belong here: after the vendor credit and
  // before the platform-fee posting, which must stay the last lock this transaction takes.
  await postToLedger(tx, paymentPosting(event, 'platform_fee', amounts), ctx.now);
  return { kind: 'applied' };
};

async function resolveFeeRule(tx: Tx, event: PaymentEvent): Promise<FeeRule | ApplyResult> {
  if (!(await platformExists(tx, event.platformId))) {
    return rejected('unknown_platform', `platform ${event.platformId} is not registered`);
  }
  const rule = await findRuleInEffect(tx, event.platformId, event.vendorId, event.occurredAt);
  if (!rule) {
    return rejected('no_fee_rule', `no fee rule in effect at ${event.occurredAt.toISOString()}`);
  }
  return rule;
}

function recordPayment(
  tx: Tx,
  event: PaymentEvent,
  feeRuleVersionId: string,
  amounts: PaymentAmounts,
): Promise<boolean> {
  return insertPayment(tx, {
    paymentId: event.paymentId,
    platformId: event.platformId,
    vendorId: event.vendorId,
    currency: event.currency,
    grossMinor: amounts.grossMinor,
    feeMinor: amounts.feeMinor,
    feeRuleVersionId,
    eventId: event.eventId,
    occurredAt: event.occurredAt,
  });
}

function chargeFee(event: PaymentEvent, rule: FeeRule): PaymentAmounts {
  const feeMinor = calculateFee(event.amountMinor, {
    ratePpm: rule.ratePpm,
    fixedMinor: rule.fixedAmounts[event.currency] ?? 0n,
  });
  return { grossMinor: event.amountMinor, feeMinor, netMinor: event.amountMinor - feeMinor };
}

function paymentPosting(event: PaymentEvent, accountKind: AccountKind, amounts: PaymentAmounts) {
  return {
    accountKind,
    platformId: event.platformId,
    vendorId: event.vendorId,
    currency: event.currency,
    entryType: 'payment' as const,
    amountMinor: accountKind === 'vendor' ? amounts.netMinor : amounts.feeMinor,
    ...amounts,
    eventId: event.eventId,
    paymentId: event.paymentId,
    refundId: null,
    payoutId: null,
    occurredAt: event.occurredAt,
  };
}

function rejected(reason: FailureReason, detail: string): ApplyResult {
  return { kind: 'rejected', reason, detail };
}
