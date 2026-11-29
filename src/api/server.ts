import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import { z } from 'zod';
import type { Role } from '../shared/identity.ts';
import { ApiError, UnauthenticatedError } from './api-error.ts';
import { authorize } from './authorize.ts';
import {
  FORBIDDEN_BODY,
  PROBLEM_CONTENT_TYPE,
  problemBody,
  sendProblem,
  toProblem,
} from './errors.ts';
import { registerHealthRoutes } from './health.ts';
import { routeTable } from './route-table.ts';
import type {
  ApiDeps,
  Authenticator,
  Claims,
  HandlerContext,
  RouteDefinition,
  RouteId,
  RouteSchema,
  TenantScope,
} from './types.ts';
import { createZodSerializerCompiler, zodValidatorCompiler } from './zod-compilers.ts';

type AuthzDenial = 'role' | 'tenant' | 'allowlist';

/** Receives every response, for metrics. */
export interface HttpObserver {
  onResponse(info: {
    routeId: string;
    method: string;
    statusCode: number;
    durationMs: number;
    authzDenied: AuthzDenial | null;
  }): void;
}

export interface ServerOptions {
  deps: ApiDeps;
  authenticator: Authenticator;
  routes?: readonly RouteDefinition[];
  httpObserver?: HttpObserver;
  rateLimit?: { max: number; timeWindowMs: number };
}

declare module 'fastify' {
  interface FastifyRequest {
    claims: Claims | null;
    authzDenied: AuthzDenial | null;
  }
  interface FastifyContextConfig {
    routeId?: RouteId;
    roles?: readonly Role[];
    tenant?: TenantScope;
  }
}

const BODY_LIMIT_BYTES = 16_384;
// About 20 requests per second per caller and instance, with bursts of up to 40.
const DEFAULT_RATE_LIMIT = { max: 40, timeWindowMs: 2000 };
const UNMATCHED_ROUTE_ID = 'unmatched';

/** Builds the API server with every route, validation, authorization and error handling. */
export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: BODY_LIMIT_BYTES,
    // pino satisfies Fastify's logger interface; the cast keeps the default instance type.
    loggerInstance: options.deps.logger as FastifyBaseLogger,
    trustProxy: true,
  });
  app.decorateRequest('claims', null);
  app.decorateRequest('authzDenied', null);
  app.setValidatorCompiler(zodValidatorCompiler);
  app.setSerializerCompiler(createZodSerializerCompiler(process.env.NODE_ENV !== 'production'));
  app.setErrorHandler((error: FastifyError, request, reply) =>
    sendProblem(reply, toProblem(error, request)),
  );
  app.setNotFoundHandler((_request, reply) =>
    sendProblem(reply, problemBody(404, 'not_found', 'route not found')),
  );
  observeResponses(app, options.httpObserver);
  await registerOpenApi(app);
  await registerRateLimit(app);
  registerHealthRoutes(app, options.deps.db);
  const limits = options.rateLimit ?? DEFAULT_RATE_LIMIT;
  for (const route of options.routes ?? routeTable) {
    registerRoute(app, route, { ...options, rateLimit: limits });
  }
  return app;
}

function observeResponses(app: FastifyInstance, observer: HttpObserver | undefined): void {
  if (!observer) {
    return;
  }
  app.addHook('onResponse', async (request, reply) => {
    observer.onResponse({
      routeId: request.routeOptions.config.routeId ?? UNMATCHED_ROUTE_ID,
      method: request.method,
      statusCode: reply.statusCode,
      durationMs: reply.elapsedTime,
      authzDenied: request.authzDenied,
    });
  });
}

async function registerRateLimit(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    hook: 'preHandler',
    keyGenerator: (request) => request.claims?.sub ?? request.ip,
    errorResponseBuilder: (_request, context) =>
      new ApiError(429, 'rate_limited', `rate limit exceeded, retry in ${context.after}`),
  });
}

async function registerOpenApi(app: FastifyInstance): Promise<void> {
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'balance-service', version: '1' },
      components: {
        securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
      security: [{ bearer: [] }],
    },
    transform: ({ schema, url }) => ({ schema: toJsonSchemas(schema), url }),
  });
  app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());
}

/** Converts each zod part of a route schema to JSON Schema for the OpenAPI document. */
function toJsonSchemas<S extends object>(schema: S): S {
  return Object.fromEntries(
    Object.entries(schema).map(([part, partSchema]) => [part, toJsonSchemaPart(part, partSchema)]),
  ) as S;
}

function toJsonSchemaPart(part: string, partSchema: unknown): unknown {
  if (partSchema instanceof z.ZodType) {
    return toJsonSchema(partSchema, 'input');
  }
  if (part === 'response' && typeof partSchema === 'object' && partSchema !== null) {
    return Object.fromEntries(
      Object.entries(partSchema).map(([status, responseSchema]) => [
        status,
        responseSchema instanceof z.ZodType
          ? toJsonSchema(responseSchema, 'output')
          : responseSchema,
      ]),
    );
  }
  return partSchema;
}

function toJsonSchema(schema: z.ZodType, io: 'input' | 'output'): Record<string, unknown> {
  const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io,
    unrepresentable: 'any',
  });
  return jsonSchema;
}

function registerRoute(
  app: FastifyInstance,
  route: RouteDefinition,
  options: ServerOptions & { rateLimit: { max: number; timeWindowMs: number } },
): void {
  app.route({
    method: route.method,
    url: route.url.replaceAll(/\{(\w+)\}/g, ':$1'),
    schema: route.schema,
    config: {
      routeId: route.id,
      roles: route.roles,
      tenant: route.tenant,
      rateLimit: { max: options.rateLimit.max, timeWindow: options.rateLimit.timeWindowMs },
    },
    onRequest: (request) => authenticate(request, options.authenticator),
    preValidation: (request, reply) =>
      authorizeRequest(request, reply, { route, deps: options.deps }),
    handler: (request, reply) => runHandler(request, reply, { route, deps: options.deps }),
  });
}

async function authenticate(request: FastifyRequest, authenticator: Authenticator): Promise<void> {
  try {
    request.claims = await authenticator.authenticate(request.headers.authorization);
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      throw new ApiError(401, 'unauthenticated', 'missing or invalid bearer token');
    }
    throw error;
  }
}

/** Runs on the raw params, before validation and before any query. */
async function authorizeRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  context: { route: RouteDefinition; deps: ApiDeps },
): Promise<void> {
  const claims = requireClaims(request);
  const decision = authorize(
    context.route,
    claims,
    request.params as { platformId?: string; vendorId?: string },
    context.deps.config.readApiPlatforms,
  );
  if (decision.allowed) {
    return;
  }
  request.authzDenied = decision.reason;
  await reply.code(403).type(PROBLEM_CONTENT_TYPE).send(FORBIDDEN_BODY);
}

async function runHandler(
  request: FastifyRequest,
  reply: FastifyReply,
  context: { route: RouteDefinition; deps: ApiDeps },
): Promise<unknown> {
  const handlerContext = {
    params: request.params,
    query: request.query,
    body: request.body,
    headers: request.headers,
    claims: requireClaims(request),
    deps: context.deps,
    now: context.deps.clock.now(),
  } as HandlerContext<RouteSchema>;
  const result = await context.route.handler(handlerContext);
  reply.code(result.status).headers(result.headers ?? {});
  return result.body;
}

function requireClaims(request: FastifyRequest): Claims {
  if (request.claims === null) {
    throw new Error(`Route ${request.url} ran without authenticated claims`);
  }
  return request.claims;
}
