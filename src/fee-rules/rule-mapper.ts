import type { Role } from '../shared/identity.ts';
import type { FeeRule, FeeRuleVersion } from './types.ts';

/** A `fee_rule_version` row as `pg` returns it. */
export interface FeeRuleVersionRow {
  id: string;
  platform_id: string;
  vendor_id: string | null;
  rate_ppm: number | null;
  fixed_amounts: Record<string, string>;
  effective_from: Date;
  created_at: Date;
  created_by: string;
  created_by_role: Role;
}

/** The columns to select for a `FeeRuleVersionRow`. */
export const FEE_RULE_VERSION_COLUMNS =
  'id, platform_id, vendor_id, rate_ppm, fixed_amounts, effective_from, created_at, created_by, created_by_role';

/** Converts fixed amounts to the jsonb form, with minor units as strings so no precision is lost. */
export function toStoredFixedAmounts(fixedAmounts: Record<string, bigint>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fixedAmounts).map(([currency, minor]) => [currency, minor.toString()]),
  );
}

function fromStoredFixedAmounts(stored: Record<string, string>): Record<string, bigint> {
  return Object.fromEntries(
    Object.entries(stored).map(([currency, minor]) => [currency, BigInt(minor)]),
  );
}

export function toFeeRuleVersion(row: FeeRuleVersionRow): FeeRuleVersion {
  return {
    id: row.id,
    platformId: row.platform_id,
    vendorId: row.vendor_id,
    ratePpm: row.rate_ppm,
    fixedAmounts: fromStoredFixedAmounts(row.fixed_amounts),
    effectiveFrom: row.effective_from,
    createdAt: row.created_at,
    createdBy: row.created_by,
    createdByRole: row.created_by_role,
  };
}

/** Converts a row with a rate (a default, or an override that sets one) to the terms to apply. */
export function toFeeRule(row: FeeRuleVersionRow & { rate_ppm: number }): FeeRule {
  return {
    versionId: row.id,
    ratePpm: row.rate_ppm,
    fixedAmounts: fromStoredFixedAmounts(row.fixed_amounts),
  };
}
