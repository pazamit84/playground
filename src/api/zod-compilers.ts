import type { FastifySchemaCompiler, FastifySerializerCompiler } from 'fastify';
import type { z } from 'zod';

/** Validates a request part with its zod schema. Fastify answers a failure with a 400. */
export const zodValidatorCompiler: FastifySchemaCompiler<z.ZodType> =
  ({ schema }) =>
  (data) => {
    const result = schema.safeParse(data);
    return result.success ? { value: result.data } : { error: result.error };
  };

/** Thrown when a handler's response doesn't match its route's response schema. */
export class ResponseContractError extends Error {
  override name = 'ResponseContractError';
}

/**
 * Serializes responses as JSON. With `checkResponses`, it first validates each response against
 * the route's schema for its status, so tests catch handlers that drift from the contract.
 */
export function createZodSerializerCompiler(
  checkResponses: boolean,
): FastifySerializerCompiler<z.ZodType> {
  return ({ schema, url, httpStatus }) =>
    (data) => {
      if (checkResponses) {
        const result = schema.safeParse(data);
        if (!result.success) {
          throw new ResponseContractError(
            `Response ${httpStatus} of ${url} does not match its schema: ${result.error.message}`,
          );
        }
      }
      return JSON.stringify(data);
    };
}
