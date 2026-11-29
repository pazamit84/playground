import { z } from 'zod';
import { balanceOut, errorResponses, platformParams, timestampIn } from './common.ts';

export const schema = {
  params: platformParams,
  querystring: z.strictObject({ as_of: timestampIn.optional() }),
  response: {
    200: z.object({
      platform_id: z.string(),
      as_of: z.string().nullable(),
      balances: z.array(balanceOut),
    }),
    ...errorResponses,
  },
};
