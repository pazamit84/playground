import type { Role } from '../shared/identity.ts';

/** The terms of the rule version that applies to one transaction. */
export interface FeeRule {
  versionId: string;
  ratePpm: number;
  fixedAmounts: Record<string, bigint>;
}

/** One immutable version in a platform's fee-rule history. */
export interface FeeRuleVersion {
  id: string;
  platformId: string;
  vendorId: string | null;
  /** Null only on a vendor override that reverts the vendor to the platform default. */
  ratePpm: number | null;
  /** Currency code → fixed fee in minor units. A missing currency means no fixed fee. */
  fixedAmounts: Record<string, bigint>;
  effectiveFrom: Date;
  createdAt: Date;
  createdBy: string;
  createdByRole: Role;
}

export interface CreateRuleInput {
  platformId: string;
  /** Null for the platform default. */
  vendorId: string | null;
  /** Null only together with a vendor ID: the vendor inherits the platform default again. */
  ratePpm: number | null;
  /** Already converted to minor units by the caller. */
  fixedAmounts: Record<string, bigint>;
  /** Null means now. */
  effectiveFrom: Date | null;
  idempotencyKey: string | null;
  /** SHA-256 of the canonical request, computed by the route. */
  requestHash: string | null;
}

/** Which versions a rule listing includes: platform defaults only, everything, or one vendor's. */
export type RuleVendorFilter =
  | { kind: 'defaults' }
  | { kind: 'all' }
  | { kind: 'vendor'; vendorId: string };

/** The keyset position in a rule listing. */
export interface RuleListKey {
  effectiveFrom: Date;
  createdAt: Date;
  id: string;
}
