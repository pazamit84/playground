import type { Page, PageRequest, Queryable } from '../db/index.ts';
import { NotImplementedError } from '../shared/errors.ts';
import type { FeeRuleVersion, RuleListKey, RuleVendorFilter } from './types.ts';

/** Lists a platform's rule versions, newest effective first, filtered by vendor. */
export async function listRuleVersions(
  _db: Queryable,
  _platformId: string,
  _vendors: RuleVendorFilter,
  _page: PageRequest<RuleListKey>,
): Promise<Page<FeeRuleVersion, RuleListKey>> {
  throw new NotImplementedError('listRuleVersions');
}
