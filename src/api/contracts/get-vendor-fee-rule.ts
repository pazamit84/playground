import { z } from 'zod';
import { errorResponses, feeRuleVersionOut, vendorParams } from './common.ts';

export const schema = {
  params: vendorParams,
  response: {
    200: z.object({
      source: z.enum(['vendor_override', 'platform_default']),
      rule: feeRuleVersionOut,
      next_scheduled: feeRuleVersionOut.nullable(),
    }),
    ...errorResponses,
  },
};
