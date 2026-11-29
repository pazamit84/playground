import { ApiError } from '../api-error.ts';
import type { schema } from '../contracts/create-platform-fee-rule.ts';
import type { RouteHandler } from '../types.ts';

export const handler: RouteHandler<typeof schema> = async () => {
  throw new ApiError(501, 'not_implemented', 'create-platform-fee-rule is not implemented yet');
};
