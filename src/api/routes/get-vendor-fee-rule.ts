import { ApiError } from '../api-error.ts';
import type { schema } from '../contracts/get-vendor-fee-rule.ts';
import type { RouteHandler } from '../types.ts';

export const handler: RouteHandler<typeof schema> = async () => {
  throw new ApiError(501, 'not_implemented', 'get-vendor-fee-rule is not implemented yet');
};
