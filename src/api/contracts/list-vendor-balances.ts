import { z } from 'zod';
import {
  currencySchema,
  cursorIn,
  errorResponses,
  limitIn,
  moneyOut,
  pageOf,
  platformParams,
  timestampOut,
} from './common.ts';

export const schema = {
  params: platformParams,
  querystring: z.strictObject({
    currency: currencySchema.optional(),
    sort: z.enum(['-balance', 'balance', 'vendor_id']).optional(),
    limit: limitIn,
    cursor: cursorIn,
  }),
  response: {
    200: pageOf(
      z.object({
        vendor_id: z.string(),
        currency: z.string(),
        amount: moneyOut,
        last_applied_at: timestampOut,
      }),
    ),
    ...errorResponses,
  },
};
