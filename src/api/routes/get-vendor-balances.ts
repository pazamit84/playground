import { fromMinor } from '../../domain/index.ts';
import {
  getVendorBalances,
  type VendorBalanceRow,
  vendorExists,
} from '../../ledger/read/vendor-balance-queries.ts';
import { ApiError } from '../api-error.ts';
import type { schema } from '../contracts/get-vendor-balances.ts';
import type { RouteHandler } from '../types.ts';

export const handler: RouteHandler<typeof schema> = async ({ params, query, claims, deps }) => {
  if (query.as_of !== undefined) {
    throw new ApiError(400, 'invalid_request', 'as_of is not supported yet');
  }
  const { platformId, vendorId } = params;
  const balances = await getVendorBalances(deps.db, platformId, vendorId);
  // A vendor admin's own vendor may not exist yet, before its first event arrives, so only
  // admins and operators, who name arbitrary vendors, learn that a vendor is unknown.
  if (
    balances.length === 0 &&
    claims.role !== 'vendor_admin' &&
    !(await vendorExists(deps.db, platformId, vendorId))
  ) {
    throw new ApiError(404, 'not_found', `vendor ${vendorId} not found on platform ${platformId}`);
  }
  return {
    status: 200,
    body: {
      platform_id: platformId,
      vendor_id: vendorId,
      as_of: null,
      balances: balances.map(serializeBalance),
    },
  };
};

function serializeBalance(balance: VendorBalanceRow) {
  return {
    currency: balance.currency,
    amount: fromMinor(balance.balanceMinor, balance.currency),
    last_applied_at: balance.lastAppliedAt.toISOString(),
    last_occurred_at: balance.lastOccurredAt.toISOString(),
  };
}
