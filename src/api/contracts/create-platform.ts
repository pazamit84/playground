import { z } from 'zod';
import { errorResponses, idSchema, timestampOut } from './common.ts';

export const schema = {
  body: z.strictObject({ platform_id: idSchema, name: z.string().min(1).max(200) }),
  response: {
    201: z.object({ platform_id: z.string(), name: z.string(), created_at: timestampOut }),
    ...errorResponses,
  },
};
