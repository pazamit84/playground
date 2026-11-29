import { z } from 'zod';
import { FAILURE_REASONS } from '../../ledger/processor-types.ts';
import { errorResponses, eventIdSchema } from './common.ts';

const MAX_EVENT_IDS = 100;

export const schema = {
  body: z
    .strictObject({ event_ids: z.array(eventIdSchema).min(1).max(MAX_EVENT_IDS) })
    .refine((body) => new Set(body.event_ids).size === body.event_ids.length, {
      error: 'event_ids must be unique',
      path: ['event_ids'],
    }),
  response: {
    200: z.object({
      results: z.array(
        z.object({
          event_id: z.string(),
          outcome: z.enum(['applied', 'failed', 'pending', 'not_found', 'already_applied']),
          reason: z.enum(FAILURE_REASONS).nullable(),
        }),
      ),
    }),
    ...errorResponses,
  },
};
