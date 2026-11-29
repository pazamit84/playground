import pg from 'pg';
import { type Db, type Tx, withTransaction } from '../db/index.ts';
import type { Actor } from '../shared/identity.ts';
import {
  EffectiveFromInPastError,
  IdempotencyConflictError,
  InvalidFeeRuleError,
  PlatformNotFoundError,
} from './errors.ts';
import {
  FEE_RULE_VERSION_COLUMNS,
  type FeeRuleVersionRow,
  toFeeRuleVersion,
  toStoredFixedAmounts,
} from './rule-mapper.ts';
import type { CreateRuleInput, FeeRuleVersion } from './types.ts';

/** How far in the past `effectiveFrom` may be, to absorb clock skew between client and server. */
export const EFFECTIVE_FROM_TOLERANCE_MS = 5_000;

const UNIQUE_VIOLATION = '23505';
const IDEMPOTENCY_INDEX = 'ux_fee_rule_idem';

interface RuleCreation {
  input: CreateRuleInput;
  actor: Actor;
  now: Date;
}

/**
 * Appends a fee rule version. Versions are never edited: a change is a new version that takes
 * effect at `effectiveFrom`. Replaying the same idempotency key and request returns the version
 * the first call created.
 *
 * @throws {InvalidFeeRuleError} for a platform default without a rate.
 * @throws {PlatformNotFoundError} when the platform isn't registered.
 * @throws {IdempotencyConflictError} when the key was used for a different request.
 * @throws {EffectiveFromInPastError} when the rule would take effect in the past.
 */
export async function createRuleVersion(
  db: Db,
  input: CreateRuleInput,
  actor: Actor,
  now: Date,
): Promise<FeeRuleVersion> {
  if (input.ratePpm === null && input.vendorId === null) {
    throw new InvalidFeeRuleError('A platform default rule needs a rate');
  }
  const creation = { input, actor, now };
  try {
    return await withTransaction(db, (tx) => createInTransaction(tx, creation));
  } catch (error) {
    if (!isIdempotencyKeyRace(error)) {
      throw error;
    }
    // A concurrent request with the same key committed first: the retry finds its version.
    return withTransaction(db, (tx) => createInTransaction(tx, creation));
  }
}

async function createInTransaction(tx: Tx, creation: RuleCreation): Promise<FeeRuleVersion> {
  const { input } = creation;
  await lockPlatform(tx, input.platformId);
  const replayed = await findIdempotentReplay(tx, input);
  if (replayed) {
    return replayed;
  }
  const effectiveFrom = input.effectiveFrom ?? creation.now;
  await assertEffectiveFromAllowed(tx, creation, effectiveFrom);
  if (input.vendorId !== null) {
    await ensureVendorExists(tx, input.platformId, input.vendorId);
  }
  return insertVersion(tx, creation, effectiveFrom);
}

/** Locks the platform row, which serializes rule creation per platform. */
async function lockPlatform(tx: Tx, platformId: string): Promise<void> {
  const result = await tx.query('SELECT 1 FROM platform WHERE platform_id = $1 FOR UPDATE', [
    platformId,
  ]);
  if (result.rowCount !== 1) {
    throw new PlatformNotFoundError(platformId);
  }
}

async function findIdempotentReplay(
  tx: Tx,
  input: CreateRuleInput,
): Promise<FeeRuleVersion | null> {
  if (input.idempotencyKey === null) {
    return null;
  }
  const result = await tx.query<FeeRuleVersionRow & { request_hash: string | null }>(
    `SELECT ${FEE_RULE_VERSION_COLUMNS}, request_hash FROM fee_rule_version
     WHERE platform_id = $1 AND idempotency_key = $2`,
    [input.platformId, input.idempotencyKey],
  );
  const existing = result.rows[0];
  if (!existing) {
    return null;
  }
  if (existing.request_hash !== input.requestHash) {
    throw new IdempotencyConflictError(
      `Idempotency key ${input.idempotencyKey} was already used for a different request`,
    );
  }
  return toFeeRuleVersion(existing);
}

/**
 * Rejects a rule that would take effect in the past, because it would change fees already
 * applied. The one exception is an operator back-dating a platform's very first default rule,
 * which no applied fee can depend on.
 */
async function assertEffectiveFromAllowed(
  tx: Tx,
  creation: RuleCreation,
  effectiveFrom: Date,
): Promise<void> {
  const earliestAllowedMs = creation.now.getTime() - EFFECTIVE_FROM_TOLERANCE_MS;
  if (effectiveFrom.getTime() >= earliestAllowedMs) {
    return;
  }
  const isFirstDefaultByOperator =
    creation.actor.role === 'operator' &&
    creation.input.vendorId === null &&
    !(await platformHasRuleVersions(tx, creation.input.platformId));
  if (!isFirstDefaultByOperator) {
    throw new EffectiveFromInPastError();
  }
}

async function platformHasRuleVersions(tx: Tx, platformId: string): Promise<boolean> {
  const result = await tx.query('SELECT 1 FROM fee_rule_version WHERE platform_id = $1 LIMIT 1', [
    platformId,
  ]);
  return result.rowCount === 1;
}

/** Overrides may name vendors with no events yet, so the vendor row the foreign key needs is created. */
async function ensureVendorExists(tx: Tx, platformId: string, vendorId: string): Promise<void> {
  await tx.query(
    `INSERT INTO vendor (platform_id, vendor_id, first_event_id) VALUES ($1, $2, NULL)
     ON CONFLICT DO NOTHING`,
    [platformId, vendorId],
  );
}

async function insertVersion(
  tx: Tx,
  creation: RuleCreation,
  effectiveFrom: Date,
): Promise<FeeRuleVersion> {
  const { input, actor, now } = creation;
  const result = await tx.query<FeeRuleVersionRow>(
    `INSERT INTO fee_rule_version (platform_id, vendor_id, rate_ppm, fixed_amounts, effective_from,
       created_at, created_by, created_by_role, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING ${FEE_RULE_VERSION_COLUMNS}`,
    [
      input.platformId,
      input.vendorId,
      input.ratePpm,
      toStoredFixedAmounts(input.fixedAmounts),
      effectiveFrom,
      now,
      actor.sub,
      actor.role,
      input.idempotencyKey,
      input.requestHash,
    ],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error(
      `Inserting a fee rule version for platform ${input.platformId} returned no row`,
    );
  }
  return toFeeRuleVersion(row);
}

function isIdempotencyKeyRace(error: unknown): boolean {
  return (
    error instanceof pg.DatabaseError &&
    error.code === UNIQUE_VIOLATION &&
    error.constraint === IDEMPOTENCY_INDEX
  );
}
