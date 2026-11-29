import { z } from 'zod';
import {
  cursorIn,
  errorResponses,
  feeRuleVersionOut,
  idSchema,
  limitIn,
  pageOf,
  platformParams,
} from './common.ts';

export const schema = {
  params: platformParams,
  querystring: z.strictObject({
    vendor_id: z.union([idSchema, z.literal('*')]).optional(),
    limit: limitIn,
    cursor: cursorIn,
  }),
  response: { 200: pageOf(feeRuleVersionOut), ...errorResponses },
};
