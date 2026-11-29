import { z } from 'zod';
import { FAILURE_REASONS } from '../../ledger/processor-types.ts';
import { cursorIn, errorResponses, idSchema, limitIn, pageOf, timestampOut } from './common.ts';

const failureReason = z.enum(FAILURE_REASONS);

export const schema = {
  querystring: z.strictObject({
    status: z.enum(['failed', 'pending', 'resolved']).default('failed'),
    reason: failureReason.optional(),
    platform_id: idSchema.optional(),
    limit: limitIn,
    cursor: cursorIn,
  }),
  response: {
    200: pageOf(
      z.object({
        event_id: z.string(),
        event_type: z.enum(['payment', 'refund', 'payout', 'unknown']),
        status: z.enum(['failed', 'pending', 'resolved']),
        reason: failureReason,
        reason_text: z.string(),
        detail: z.string().nullable(),
        platform_id: z.string().nullable(),
        payment_id: z.string().nullable(),
        first_received_at: timestampOut,
        last_attempt_at: timestampOut,
        attempts: z.number().int(),
        retry_until: z.string().nullable(),
        payload: z.unknown(),
      }),
    ),
    ...errorResponses,
  },
};
