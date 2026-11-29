import type { Pool } from 'pg';
import type { LedgerPosting } from '../../src/ledger/ledger-repository.ts';

/** Registers platform P1 and vendors V1 and V2 directly, for tests below the platform module. */
export async function seedPlatformAndVendors(pool: Pool): Promise<void> {
  await pool.query(`INSERT INTO platform (platform_id, name, created_by) VALUES ('P1', 'P1', 't')`);
  await pool.query(`INSERT INTO vendor (platform_id, vendor_id) VALUES ('P1', 'V1'), ('P1', 'V2')`);
}

/** A vendor payment posting for P1/V1 in USD with the given signed amount. */
export function vendorPosting(amountMinor: bigint, overrides: Partial<LedgerPosting> = {}) {
  const posting: LedgerPosting = {
    accountKind: 'vendor',
    platformId: 'P1',
    vendorId: 'V1',
    currency: 'USD',
    entryType: 'payment',
    amountMinor,
    grossMinor: amountMinor,
    feeMinor: 0n,
    netMinor: amountMinor,
    eventId: 'evt-1',
    paymentId: 'PAY-1',
    refundId: null,
    payoutId: null,
    occurredAt: new Date('2026-11-25T10:00:00Z'),
    ...overrides,
  };
  return posting;
}
