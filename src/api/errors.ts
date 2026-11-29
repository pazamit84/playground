import { STATUS_CODES } from 'node:http';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ApiError, type ApiErrorCode } from './api-error.ts';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
}

/**
 * The one body every authorization denial gets, whatever the reason and whether the resource
 * exists, so a denial reveals nothing about other tenants.
 */
export const FORBIDDEN_BODY = Object.freeze({
  type: 'about:blank',
  title: 'Forbidden',
  status: 403,
  code: 'forbidden',
  detail: 'You do not have access to this resource.',
} as const);

/** Builds an RFC 9457 problem body whose title is the status's reason phrase. */
export function problemBody(status: number, code: ApiErrorCode, detail: string): ProblemBody {
  return { type: 'about:blank', title: STATUS_CODES[status] ?? 'Error', status, code, detail };
}

export function sendProblem(reply: FastifyReply, problem: ProblemBody): FastifyReply {
  return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
}

// Postgres "admin shutdown" and "cannot connect now", plus every connection-exception code (08xxx).
const UNAVAILABLE_SQLSTATES = new Set(['57P01', '57P03']);
const CONNECTION_EXCEPTION_CLASS = '08';
const UNAVAILABLE_NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND']);
const POOL_CONNECT_TIMEOUT_MESSAGE = 'timeout exceeded when trying to connect';

function isDatabaseUnavailable(error: { code?: unknown; message?: unknown }): boolean {
  const code = typeof error.code === 'string' ? error.code : '';
  return (
    UNAVAILABLE_SQLSTATES.has(code) ||
    (code.length === 5 && code.startsWith(CONNECTION_EXCEPTION_CLASS)) ||
    UNAVAILABLE_NETWORK_CODES.has(code) ||
    (typeof error.message === 'string' && error.message.includes(POOL_CONNECT_TIMEOUT_MESSAGE))
  );
}

function describeValidationError(error: FastifyError): string {
  const context = error.validationContext ?? 'request';
  if (!(error instanceof z.ZodError)) {
    return `${context}: ${error.message}`;
  }
  const [issue] = error.issues;
  const path = [context, ...(issue?.path.map(String) ?? [])].join('.');
  return `${path}: ${issue?.message ?? 'is invalid'}`;
}

/** Maps any error a request raises to a problem body. Unexpected errors never leak their message. */
export function toProblem(error: FastifyError, request: FastifyRequest): ProblemBody {
  if (error instanceof ApiError) {
    return problemBody(error.status, error.code, error.detail);
  }
  if (error.code === 'FST_ERR_VALIDATION') {
    return problemBody(400, 'invalid_request', describeValidationError(error));
  }
  if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    return problemBody(413, 'payload_too_large', 'request body is too large');
  }
  if (isDatabaseUnavailable(error)) {
    request.log.error({ err: error, trace_id: request.id }, 'database unavailable');
    return problemBody(503, 'unavailable', 'the service is temporarily unavailable');
  }
  if (error.code?.startsWith('FST_') && error.statusCode !== undefined && error.statusCode < 500) {
    // Fastify's own client errors (malformed JSON, unsupported media type) are safe to describe.
    return problemBody(400, 'invalid_request', error.message);
  }
  request.log.error({ err: error, trace_id: request.id }, 'unhandled error');
  return problemBody(500, 'internal', 'internal error');
}
