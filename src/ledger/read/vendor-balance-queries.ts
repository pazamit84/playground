import type { Queryable } from '../../db/index.ts';

/** A vendor's current balance in one currency. */
export interface VendorBalanceRow {
  currency: string;
  balanceMinor: bigint;
  lastAppliedAt: Date;
  lastOccurredAt: Date;
}

interface BalanceRecord {
  currency: string;
  balance_minor: bigint;
  last_applied_at: Date;
  last_occurred_at: Date;
}

/** The vendor's current balances, one per currency, sorted by currency. */
export async function getVendorBalances(
  db: Queryable,
  platformId: string,
  vendorId: string,
): Promise<VendorBalanceRow[]> {
  const result = await db.query<BalanceRecord>(
    `SELECT currency, balance_minor, last_applied_at, last_occurred_at
       FROM vendor_balance
      WHERE platform_id = $1 AND vendor_id = $2
      ORDER BY currency`,
    [platformId, vendorId],
  );
  return result.rows.map((row) => ({
    currency: row.currency,
    balanceMinor: row.balance_minor,
    lastAppliedAt: row.last_applied_at,
    lastOccurredAt: row.last_occurred_at,
  }));
}

export async function vendorExists(
  db: Queryable,
  platformId: string,
  vendorId: string,
): Promise<boolean> {
  const result = await db.query('SELECT 1 FROM vendor WHERE platform_id = $1 AND vendor_id = $2', [
    platformId,
    vendorId,
  ]);
  return result.rowCount === 1;
}
