import { z } from 'zod';
import {
  currencySchema,
  cursorIn,
  errorResponses,
  limitIn,
  moneyOut,
  pageOf,
  timestampIn,
  timestampOut,
  vendorParams,
} from './common.ts';

const transactionType = z.enum(['payment', 'refund', 'payout']);

export const schema = {
  params: vendorParams,
  querystring: z.strictObject({
    from: timestampIn.optional(),
    to: timestampIn.optional(),
    type: transactionType.optional(),
    currency: currencySchema.optional(),
    limit: limitIn,
    cursor: cursorIn,
  }),
  response: {
    200: pageOf(
      z.object({
        id: z.string(),
        type: transactionType,
        currency: z.string(),
        gross: moneyOut,
        fee: moneyOut,
        net: moneyOut,
        balance_after: moneyOut,
        occurred_at: timestampOut,
        recorded_at: timestampOut,
        event_id: z.string(),
        payment_id: z.string().nullable(),
        refund_id: z.string().nullable(),
        payout_id: z.string().nullable(),
      }),
    ),
    ...errorResponses,
  },
};
