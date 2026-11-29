import type { Tx } from '../db/index.ts';

export interface FeeAggregateChange {
  platformId: string;
  vendorId: string;
  currency: string;
  occurredAt: Date;
  /** Signed: a payment's fee, or a refund's negative fee reversal. */
  deltaMinor: bigint;
}

const ADD_TO_FEE_DAILY_SQL = `
  INSERT INTO fee_daily (platform_id, currency, day, vendor_id, fee_minor)
  VALUES ($1, $2, ($3::timestamptz AT TIME ZONE 'UTC')::date, $4, $5)
  ON CONFLICT (platform_id, currency, day, vendor_id) DO UPDATE SET
    fee_minor = fee_daily.fee_minor + EXCLUDED.fee_minor`;

const ADD_TO_FEE_MONTHLY_SQL = `
  INSERT INTO fee_monthly (platform_id, currency, month, vendor_id, fee_minor)
  VALUES ($1, $2, date_trunc('month', $3::timestamptz AT TIME ZONE 'UTC')::date, $4, $5)
  ON CONFLICT (platform_id, currency, month, vendor_id) DO UPDATE SET
    fee_minor = fee_monthly.fee_minor + EXCLUDED.fee_minor`;

/**
 * Adds a fee change to the UTC day and month of its transaction. A zero change is still written,
 * so the vendor appears in fee reports.
 */
export async function applyFeeAggregates(tx: Tx, change: FeeAggregateChange): Promise<void> {
  const parameters = [
    change.platformId,
    change.currency,
    change.occurredAt,
    change.vendorId,
    change.deltaMinor,
  ];
  await tx.query(ADD_TO_FEE_DAILY_SQL, parameters);
  await tx.query(ADD_TO_FEE_MONTHLY_SQL, parameters);
}
