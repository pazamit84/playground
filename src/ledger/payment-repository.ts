import type { Tx } from '../db/index.ts';

/** A recorded payment with what has been refunded of it so far. */
export interface PaymentRow {
  paymentId: string;
  platformId: string;
  vendorId: string;
  currency: string;
  grossMinor: bigint;
  feeMinor: bigint;
  refundedMinor: bigint;
  refundedFeeMinor: bigint;
  feeRuleVersionId: string;
  eventId: string;
  occurredAt: Date;
}

interface PaymentDbRow {
  payment_id: string;
  platform_id: string;
  vendor_id: string;
  currency: string;
  gross_minor: bigint;
  fee_minor: bigint;
  refunded_minor: bigint;
  refunded_fee_minor: bigint;
  fee_rule_version_id: string;
  event_id: string;
  occurred_at: Date;
}

function toPaymentRow(row: PaymentDbRow): PaymentRow {
  return {
    paymentId: row.payment_id,
    platformId: row.platform_id,
    vendorId: row.vendor_id,
    currency: row.currency,
    grossMinor: row.gross_minor,
    feeMinor: row.fee_minor,
    refundedMinor: row.refunded_minor,
    refundedFeeMinor: row.refunded_fee_minor,
    feeRuleVersionId: row.fee_rule_version_id,
    eventId: row.event_id,
    occurredAt: row.occurred_at,
  };
}

/** Records a payment. Returns false when the payment ID is already recorded. */
export async function insertPayment(
  tx: Tx,
  row: Omit<PaymentRow, 'refundedMinor' | 'refundedFeeMinor'>,
): Promise<boolean> {
  const result = await tx.query(
    `INSERT INTO payment (payment_id, platform_id, vendor_id, currency, gross_minor, fee_minor,
       fee_rule_version_id, event_id, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (payment_id) DO NOTHING`,
    [
      row.paymentId,
      row.platformId,
      row.vendorId,
      row.currency,
      row.grossMinor,
      row.feeMinor,
      row.feeRuleVersionId,
      row.eventId,
      row.occurredAt,
    ],
  );
  return result.rowCount === 1;
}

export async function findPaymentForUpdate(tx: Tx, paymentId: string): Promise<PaymentRow | null> {
  const result = await tx.query<PaymentDbRow>(
    `SELECT payment_id, platform_id, vendor_id, currency, gross_minor, fee_minor, refunded_minor,
       refunded_fee_minor, fee_rule_version_id, event_id, occurred_at
     FROM payment WHERE payment_id = $1 FOR UPDATE`,
    [paymentId],
  );
  const row = result.rows[0];
  return row ? toPaymentRow(row) : null;
}
