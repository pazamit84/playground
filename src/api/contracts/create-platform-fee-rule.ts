import { z } from 'zod';
import {
  errorResponses,
  feeRuleBody,
  feeRuleVersionOut,
  idempotencyHeaders,
  platformParams,
} from './common.ts';

export const schema = {
  params: platformParams,
  headers: idempotencyHeaders,
  body: feeRuleBody,
  response: { 201: feeRuleVersionOut, ...errorResponses },
};
