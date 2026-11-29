import type { Tx } from '../db/index.ts';

/**
 * Registers a vendor the first time an event names it. Vendors need no sign-up: an existing
 * vendor keeps the first event ID it was registered with.
 */
export async function ensureVendor(
  tx: Tx,
  platformId: string,
  vendorId: string,
  firstEventId: string | null,
): Promise<void> {
  await tx.query(
    `INSERT INTO vendor (platform_id, vendor_id, first_event_id) VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [platformId, vendorId, firstEventId],
  );
}
