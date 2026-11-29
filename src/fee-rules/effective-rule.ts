import type { Queryable } from '../db/index.ts';
import { NotImplementedError } from '../shared/errors.ts';
import type { FeeRuleVersion } from './types.ts';

export interface EffectiveRule {
  source: 'vendor_override' | 'platform_default';
  rule: FeeRuleVersion;
  nextScheduled: FeeRuleVersion | null;
}

/** Explains which rule applies to a vendor at `at`, where it comes from, and what is scheduled next. */
export async function getEffectiveRule(
  _db: Queryable,
  _platformId: string,
  _vendorId: string,
  _at: Date,
): Promise<EffectiveRule | null> {
  throw new NotImplementedError('getEffectiveRule');
}
