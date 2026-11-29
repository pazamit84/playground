import type { Queryable } from '../db/index.ts';
import { FEE_RULE_VERSION_COLUMNS, type FeeRuleVersionRow, toFeeRule } from './rule-mapper.ts';
import type { FeeRule } from './types.ts';

// Among versions with the same effective_from, the one created last wins.
const LATEST_OVERRIDE_SQL = `
  SELECT ${FEE_RULE_VERSION_COLUMNS} FROM fee_rule_version
  WHERE platform_id = $1 AND vendor_id = $2 AND effective_from <= $3
  ORDER BY effective_from DESC, created_at DESC LIMIT 1`;

const LATEST_DEFAULT_SQL = `
  SELECT ${FEE_RULE_VERSION_COLUMNS} FROM fee_rule_version
  WHERE platform_id = $1 AND vendor_id IS NULL AND effective_from <= $2
  ORDER BY effective_from DESC, created_at DESC LIMIT 1`;

/**
 * Finds the fee rule that applies to a vendor's transaction at `at`: the vendor's override if one
 * is in effect and sets a rate, otherwise the platform default. Null when neither exists.
 */
export async function findRuleInEffect(
  tx: Queryable,
  platformId: string,
  vendorId: string,
  at: Date,
): Promise<FeeRule | null> {
  const override = await tx.query<FeeRuleVersionRow>(LATEST_OVERRIDE_SQL, [
    platformId,
    vendorId,
    at,
  ]);
  const overrideRow = override.rows[0];
  if (overrideRow && hasRate(overrideRow)) {
    return toFeeRule(overrideRow);
  }
  const platformDefault = await tx.query<FeeRuleVersionRow>(LATEST_DEFAULT_SQL, [platformId, at]);
  const defaultRow = platformDefault.rows[0];
  return defaultRow && hasRate(defaultRow) ? toFeeRule(defaultRow) : null;
}

function hasRate(row: FeeRuleVersionRow): row is FeeRuleVersionRow & { rate_ppm: number } {
  return row.rate_ppm !== null;
}
