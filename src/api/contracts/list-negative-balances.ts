import { z } from 'zod';
import {
  cursorIn,
  errorResponses,
  idSchema,
  limitIn,
  moneyOut,
  pageOf,
  timestampOut,
} from './common.ts';

export const schema = {
  querystring: z.strictObject({
    platform_id: idSchema.optional(),
    limit: limitIn,
    cursor: cursorIn,
  }),
  response: {
    200: pageOf(
      z.object({
        platform_id: z.string(),
        vendor_id: z.string(),
        currency: z.string(),
        amount: moneyOut,
        negative_since: timestampOut,
      }),
    ),
    ...errorResponses,
  },
};
