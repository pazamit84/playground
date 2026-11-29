import { z } from 'zod';
import {
  errorResponses,
  feeRuleBody,
  feeRuleVersionOut,
  idempotencyHeaders,
  inheritDefaultBody,
  vendorParams,
} from './common.ts';

export const schema = {
  params: vendorParams,
  headers: idempotencyHeaders,
  body: z.union([feeRuleBody, inheritDefaultBody]),
  response: { 201: feeRuleVersionOut, ...errorResponses },
};
