import { ApiError } from '../api-error.ts';
import type { schema } from '../contracts/list-negative-balances.ts';
import type { RouteHandler } from '../types.ts';

export const handler: RouteHandler<typeof schema> = async () => {
  throw new ApiError(501, 'not_implemented', 'list-negative-balances is not implemented yet');
};
