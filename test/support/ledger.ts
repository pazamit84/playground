import type { Pool } from 'pg';
import { createRuleVersion } from '../../src/fee-rules/index.ts';
import {
  type CanonicalEvent,
  type PaymentEvent,
  type PayoutEvent,
  parseCanonicalEvent,
  type RefundEvent,
} from '../../src/ingestion/index.ts';
import { createEventProcessor } from '../../src/ledger/index.ts';
import type { LedgerPosting } from '../../src/ledger/ledger-repository.ts';
import { createPlatform } from '../../src/platforms/index.ts';
import { createTestClock } from '../../src/shared/clock.ts';
import { createLogger } from '../../src/shared/logger.ts';
import { OPERATOR } from './actors.ts';
import { OCCURRED_AT, paymentCandidate, payoutCandidate, refundCandidate } from './events.ts';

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

const RULES_EFFECTIVE_FROM = new Date('2024-01-01T00:00:00Z');

/**
 * Registers a platform and its first default rule, effective (by default) from 2024-01-01 so it
 * covers every test event. The rule is created at its effective time, so it is never back-dated.
 */
export async function seedPlatformWithRule(
  pool: Pool,
  rule: {
    platformId?: string;
    ratePpm: number;
    fixedAmounts?: Record<string, bigint>;
    effectiveFrom?: Date;
  },
): Promise<string> {
  const platformId = rule.platformId ?? 'P1';
  await createPlatform(pool, { platformId, name: platformId }, OPERATOR);
  const effectiveFrom = rule.effectiveFrom ?? RULES_EFFECTIVE_FROM;
  const version = await createRuleVersion(
    pool,
    {
      platformId,
      vendorId: null,
      ratePpm: rule.ratePpm,
      fixedAmounts: rule.fixedAmounts ?? {},
      effectiveFrom,
      idempotencyKey: null,
      requestHash: null,
    },
    OPERATOR,
    effectiveFrom,
  );
  return version.id;
}

interface EventOverrides {
  eventId?: string;
  occurredAt?: string;
  platformId?: string;
  vendorId?: string;
  paymentId?: string;
  refundId?: string;
  payoutId?: string;
  amount?: string;
  currency?: string;
}

let eventSequence = 0;

function nextId(prefix: string): string {
  eventSequence += 1;
  return `${prefix}-${eventSequence}`;
}

function definedDataFields(overrides: EventOverrides): Record<string, string> {
  const fields: Record<string, string | undefined> = {
    platform_id: overrides.platformId,
    vendor_id: overrides.vendorId,
    payment_id: overrides.paymentId,
    refund_id: overrides.refundId,
    payout_id: overrides.payoutId,
    amount: overrides.amount,
    currency: overrides.currency,
  };
  return Object.fromEntries(
    Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/** Parses a candidate with `now` at its own occurred_at, so fixed test dates are never "future". */
function parseValid<E extends CanonicalEvent>(candidate: { occurred_at: string }): E {
  const result = parseCanonicalEvent(candidate, new Date(candidate.occurred_at));
  if (!result.ok) {
    throw new Error(`test event is invalid: ${result.detail}`);
  }
  return result.event as E;
}

/** A valid payment event: 100.00 USD from P1/V1, with unique event and payment IDs by default. */
export function paymentEvent(overrides: EventOverrides = {}): PaymentEvent {
  const candidate = paymentCandidate(
    { payment_id: nextId('PAY'), ...definedDataFields(overrides) },
    overrides.eventId ?? nextId('evt-pay'),
  );
  return parseValid({ ...candidate, occurred_at: overrides.occurredAt ?? OCCURRED_AT });
}

/** A valid refund event: 50.00 USD of PAY-1, with unique event and refund IDs by default. */
export function refundEvent(overrides: EventOverrides = {}): RefundEvent {
  const candidate = refundCandidate(
    { refund_id: nextId('REF'), ...definedDataFields(overrides) },
    overrides.eventId ?? nextId('evt-ref'),
  );
  return parseValid({ ...candidate, occurred_at: overrides.occurredAt ?? OCCURRED_AT });
}

/** A valid payout event: 80.00 USD to P1/V1, with unique event and payout IDs by default. */
export function payoutEvent(overrides: EventOverrides = {}): PayoutEvent {
  const candidate = payoutCandidate(
    { payout_id: nextId('OUT'), ...definedDataFields(overrides) },
    overrides.eventId ?? nextId('evt-out'),
  );
  return parseValid({ ...candidate, occurred_at: overrides.occurredAt ?? OCCURRED_AT });
}

/** A processor on the test database with a fixed clock and a silent logger. */
export function createTestProcessor(pool: Pool, now = new Date('2026-11-25T12:00:00Z')) {
  return createEventProcessor({
    db: pool,
    clock: createTestClock(now),
    logger: createLogger({ level: 'silent', name: 'test' }),
  });
}

/** The vendor balance, or null when the vendor has no balance in that currency. */
export async function vendorBalanceMinor(
  pool: Pool,
  account: { platformId?: string; vendorId?: string; currency?: string } = {},
): Promise<bigint | null> {
  const result = await pool.query<{ balance_minor: bigint }>(
    `SELECT balance_minor FROM vendor_balance
     WHERE platform_id = $1 AND vendor_id = $2 AND currency = $3`,
    [account.platformId ?? 'P1', account.vendorId ?? 'V1', account.currency ?? 'USD'],
  );
  return result.rows[0]?.balance_minor ?? null;
}

export async function platformFeeBalanceMinor(
  pool: Pool,
  account: { platformId?: string; currency?: string } = {},
): Promise<bigint | null> {
  const result = await pool.query<{ balance_minor: bigint }>(
    'SELECT balance_minor FROM platform_fee_balance WHERE platform_id = $1 AND currency = $2',
    [account.platformId ?? 'P1', account.currency ?? 'USD'],
  );
  return result.rows[0]?.balance_minor ?? null;
}

export async function countRows(pool: Pool, table: string): Promise<number> {
  const result = await pool.query<{ count: number }>(
    `SELECT count(*)::integer AS count FROM ${table}`,
  );
  return result.rows[0]?.count ?? 0;
}
