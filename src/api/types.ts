import type { Pool } from 'pg';
import type { z } from 'zod';
import type { Config } from '../config/env.ts';
import type { EventProcessor } from '../ledger/processor-types.ts';
import type { Clock } from '../shared/clock.ts';
import type { Role } from '../shared/identity.ts';
import type { Logger } from '../shared/logger.ts';

/** What an authenticated token says about its caller. */
export interface Claims {
  sub: string;
  role: Role;
  platformId: string | null;
  vendorId: string | null;
}

export interface Authenticator {
  /** @throws {UnauthenticatedError} for a missing or invalid token. */
  authenticate(authorizationHeader: string | undefined): Promise<Claims>;
}

export interface ApiDeps {
  db: Pool;
  clock: Clock;
  logger: Logger;
  processor: EventProcessor;
  config: Config;
}

/**
 * Which tenant a route belongs to. `none`: operator-only routes. `platform`: `{platformId}` must
 * be the caller's platform. `platform_vendor`: as `platform`, and a vendor admin's `{vendorId}`
 * must be its own vendor.
 */
export type TenantScope = 'none' | 'platform' | 'platform_vendor';

export interface RouteSchema {
  params?: z.ZodType;
  querystring?: z.ZodType;
  body?: z.ZodType;
  headers?: z.ZodType;
  response: Record<number, z.ZodType>;
}

type Infer<T> = T extends z.ZodType ? z.infer<T> : undefined;

/** The validated request a handler receives. */
export interface HandlerContext<S extends RouteSchema> {
  params: Infer<S['params']>;
  query: Infer<S['querystring']>;
  body: Infer<S['body']>;
  headers: Infer<S['headers']>;
  claims: Claims;
  deps: ApiDeps;
  now: Date;
}

export interface HandlerResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

export type RouteHandler<S extends RouteSchema> = (
  ctx: HandlerContext<S>,
) => Promise<HandlerResult>;

export type RouteId =
  | 'get-vendor-balances'
  | 'list-vendor-transactions'
  | 'list-vendor-balances'
  | 'get-platform-balances'
  | 'get-fee-report'
  | 'create-platform-fee-rule'
  | 'create-vendor-fee-rule'
  | 'list-fee-rules'
  | 'get-vendor-fee-rule'
  | 'create-platform'
  | 'list-failed-events'
  | 'reprocess-failed-events'
  | 'list-negative-balances';

export interface RouteDefinition<S extends RouteSchema = RouteSchema> {
  id: RouteId;
  method: 'GET' | 'POST';
  /** Uses `{param}` syntax, for example `/v1/platforms/{platformId}/balances`. */
  url: string;
  summary: string;
  roles: readonly Role[];
  tenant: TenantScope;
  schema: S;
  handler: RouteHandler<S>;
}

/**
 * Checks a route's handler against its own schema, then widens it for the route table. The
 * server validates every request against `schema` before calling `handler`, which is what makes
 * the widening safe.
 */
export function defineRoute<S extends RouteSchema>(def: RouteDefinition<S>): RouteDefinition {
  return def as unknown as RouteDefinition;
}
