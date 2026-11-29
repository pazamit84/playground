import { z } from 'zod';
import { balanceOut, errorResponses, timestampIn, vendorParams } from './common.ts';

export const schema = {
  params: vendorParams,
  querystring: z.strictObject({ as_of: timestampIn.optional() }),
  response: {
    200: z.object({
      platform_id: z.string(),
      vendor_id: z.string(),
      as_of: z.string().nullable(),
      balances: z.array(balanceOut),
    }),
    ...errorResponses,
  },
};
