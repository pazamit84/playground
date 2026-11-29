import { ApiError } from '../api-error.ts';
import type { schema } from '../contracts/reprocess-failed-events.ts';
import type { RouteHandler } from '../types.ts';

export const handler: RouteHandler<typeof schema> = async () => {
  throw new ApiError(501, 'not_implemented', 'reprocess-failed-events is not implemented yet');
};
