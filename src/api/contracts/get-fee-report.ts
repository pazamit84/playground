import { z } from 'zod';
import {
  currencySchema,
  cursorIn,
  dayIn,
  errorResponses,
  limitIn,
  moneyOut,
  platformParams,
} from './common.ts';

export const schema = {
  params: platformParams,
  querystring: z.strictObject({
    from: dayIn,
    to: dayIn,
    currency: currencySchema.optional(),
    limit: limitIn,
    cursor: cursorIn,
  }),
  response: {
    200: z.object({
      platform_id: z.string(),
      from: z.string(),
      to: z.string(),
      totals: z.array(z.object({ currency: z.string(), fees: moneyOut })),
      data: z.array(z.object({ vendor_id: z.string(), currency: z.string(), fees: moneyOut })),
      next_cursor: z.string().nullable(),
    }),
    ...errorResponses,
  },
};
