import type { Tx } from '../db/index.ts';

export type AccountKind = 'vendor' | 'platform_fee';
export type EntryType = 'payment' | 'refund' | 'payout';

/** One signed balance change to post, with the transaction figures it came from. */
export interface LedgerPosting {
  accountKind: AccountKind;
  platformId: string;
  vendorId: string;
  currency: string;
  entryType: EntryType;
  /** The signed effect on this account's balance. */
  amountMinor: bigint;
  /** Signed, from the vendor's view: a payment is +gross, a refund −refund, a payout −amount. */
  grossMinor: bigint;
  /** Signed: a payment is +fee, a refund −reversal, a payout 0. */
  feeMinor: bigint;
  /** Signed: gross − fee. */
  netMinor: bigint;
  eventId: string;
  paymentId: string | null;
  refundId: string | null;
  payoutId: string | null;
  occurredAt: Date;
}

// The additive upsert takes the balance row lock, so concurrent postings to one account serialize
// and each entry's balance_after_minor follows application order.
const UPSERT_VENDOR_BALANCE_SQL = `
  INSERT INTO vendor_balance (platform_id, vendor_id, currency, balance_minor, last_entry_id,
    last_applied_at, last_occurred_at, negative_since)
  VALUES ($1, $2, $3, $4::bigint, $5, $6::timestamptz, $7,
    CASE WHEN $4::bigint < 0 THEN $6::timestamptz END)
  ON CONFLICT (platform_id, vendor_id, currency) DO UPDATE SET
    balance_minor = vendor_balance.balance_minor + EXCLUDED.balance_minor,
    last_entry_id = EXCLUDED.last_entry_id,
    last_applied_at = EXCLUDED.last_applied_at,
    last_occurred_at = GREATEST(vendor_balance.last_occurred_at, EXCLUDED.last_occurred_at),
    negative_since = CASE WHEN vendor_balance.balance_minor + EXCLUDED.balance_minor < 0
                          THEN COALESCE(vendor_balance.negative_since, EXCLUDED.last_applied_at) END
  RETURNING balance_minor`;

const UPSERT_PLATFORM_FEE_BALANCE_SQL = `
  INSERT INTO platform_fee_balance (platform_id, currency, balance_minor, last_entry_id,
    last_applied_at, last_occurred_at)
  VALUES ($1, $2, $3::bigint, $4, $5::timestamptz, $6)
  ON CONFLICT (platform_id, currency) DO UPDATE SET
    balance_minor = platform_fee_balance.balance_minor + EXCLUDED.balance_minor,
    last_entry_id = EXCLUDED.last_entry_id,
    last_applied_at = EXCLUDED.last_applied_at,
    last_occurred_at = GREATEST(platform_fee_balance.last_occurred_at, EXCLUDED.last_occurred_at)
  RETURNING balance_minor`;

const INSERT_LEDGER_ENTRY_SQL = `
  INSERT INTO ledger_entry (id, account_kind, platform_id, vendor_id, currency, entry_type,
    amount_minor, gross_minor, fee_minor, net_minor, balance_after_minor, event_id, payment_id,
    refund_id, payout_id, occurred_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`;

/**
 * Appends a ledger entry and applies its amount to the account's materialized balance, inside
 * the caller's transaction. Post vendor entries before the platform-fee entry, so a platform's
 * fee balance, the most contended row, is locked last.
 */
export async function postToLedger(
  tx: Tx,
  posting: LedgerPosting,
  appliedAt: Date,
): Promise<{ entryId: bigint; balanceAfterMinor: bigint }> {
  const entryId = await reserveEntryId(tx);
  const balanceAfterMinor = await applyToBalance(tx, { posting, entryId, appliedAt });
  await insertEntry(tx, { posting, entryId, balanceAfterMinor });
  return { entryId, balanceAfterMinor };
}

/**
 * Serializes work on one payment (its refunds, and the payment arriving) for the rest of the
 * transaction, including for a payment that has no row yet.
 */
export async function lockPayment(tx: Tx, paymentId: string): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext('payment:' || $1))`, [paymentId]);
}

async function reserveEntryId(tx: Tx): Promise<bigint> {
  const result = await tx.query<{ id: bigint }>(`SELECT nextval('ledger_entry_id_seq') AS id`);
  return requireRow(result.rows, 'nextval(ledger_entry_id_seq)').id;
}

async function applyToBalance(
  tx: Tx,
  change: { posting: LedgerPosting; entryId: bigint; appliedAt: Date },
): Promise<bigint> {
  const { posting, entryId, appliedAt } = change;
  const result =
    posting.accountKind === 'vendor'
      ? await tx.query<{ balance_minor: bigint }>(UPSERT_VENDOR_BALANCE_SQL, [
          posting.platformId,
          posting.vendorId,
          posting.currency,
          posting.amountMinor,
          entryId,
          appliedAt,
          posting.occurredAt,
        ])
      : await tx.query<{ balance_minor: bigint }>(UPSERT_PLATFORM_FEE_BALANCE_SQL, [
          posting.platformId,
          posting.currency,
          posting.amountMinor,
          entryId,
          appliedAt,
          posting.occurredAt,
        ]);
  return requireRow(result.rows, `${posting.accountKind} balance upsert`).balance_minor;
}

async function insertEntry(
  tx: Tx,
  entry: { posting: LedgerPosting; entryId: bigint; balanceAfterMinor: bigint },
): Promise<void> {
  const { posting } = entry;
  await tx.query(INSERT_LEDGER_ENTRY_SQL, [
    entry.entryId,
    posting.accountKind,
    posting.platformId,
    posting.vendorId,
    posting.currency,
    posting.entryType,
    posting.amountMinor,
    posting.grossMinor,
    posting.feeMinor,
    posting.netMinor,
    entry.balanceAfterMinor,
    posting.eventId,
    posting.paymentId,
    posting.refundId,
    posting.payoutId,
    posting.occurredAt,
  ]);
}

function requireRow<T>(rows: T[], statement: string): T {
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`${statement} returned no row`);
  }
  return row;
}
