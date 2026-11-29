import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { UnauthenticatedError } from '../../src/api/api-error.ts';
import { buildServer } from '../../src/api/server.ts';
import type { ApiDeps, Authenticator, Claims, RouteDefinition } from '../../src/api/types.ts';
import { loadConfig } from '../../src/config/env.ts';
import type { EventProcessor } from '../../src/ledger/processor-types.ts';
import { createTestClock } from '../../src/shared/clock.ts';
import { ROLES } from '../../src/shared/identity.ts';
import { createLogger } from '../../src/shared/logger.ts';

export const API_TEST_NOW = new Date('2026-11-25T12:00:00Z');

const BEARER_PREFIX = 'Bearer ';

const claimsSchema = z.object({
  sub: z.string(),
  role: z.enum(ROLES as ['platform_admin', 'vendor_admin', 'operator']),
  platformId: z.string().nullable(),
  vendorId: z.string().nullable(),
});

/** An Authorization header carrying the claims in clear, for `fakeAuthenticator`. */
export function bearer(claims: Claims): string {
  return BEARER_PREFIX + Buffer.from(JSON.stringify(claims)).toString('base64url');
}

/** Trusts any header made by `bearer`, and rejects everything else. */
export const fakeAuthenticator: Authenticator = {
  async authenticate(authorizationHeader) {
    if (!authorizationHeader?.startsWith(BEARER_PREFIX)) {
      throw new UnauthenticatedError('missing bearer token');
    }
    try {
      const encoded = authorizationHeader.slice(BEARER_PREFIX.length);
      return claimsSchema.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')));
    } catch {
      throw new UnauthenticatedError('malformed test token');
    }
  },
};

export const OPERATOR_CLAIMS: Claims = {
  sub: 'operator-1',
  role: 'operator',
  platformId: null,
  vendorId: null,
};

export function platformAdminClaims(platformId: string): Claims {
  return { sub: `admin-${platformId}`, role: 'platform_admin', platformId, vendorId: null };
}

export function vendorAdminClaims(platformId: string, vendorId: string): Claims {
  return { sub: `vendor-${platformId}-${vendorId}`, role: 'vendor_admin', platformId, vendorId };
}

const unusedProcessor: EventProcessor = {
  process: () => Promise.reject(new Error('the test processor is not configured')),
  recordInvalid: () => Promise.reject(new Error('the test processor is not configured')),
  reprocess: () => Promise.reject(new Error('the test processor is not configured')),
};

/**
 * Builds the API on a test database with the fake authenticator, a fixed clock, a silent
 * logger, a processor that throws unless overridden, and the read API open to every platform.
 */
export function createTestApi(
  pool: Pool,
  overrides: Partial<ApiDeps> & { routes?: readonly RouteDefinition[] } = {},
): Promise<FastifyInstance> {
  const { routes, ...depOverrides } = overrides;
  const deps: ApiDeps = {
    db: pool,
    clock: createTestClock(API_TEST_NOW),
    logger: createLogger({ level: 'silent', name: 'test-api' }),
    processor: unusedProcessor,
    config: loadConfig({ DATABASE_URL: 'postgres://unused', READ_API_PLATFORMS: '*' }),
    ...depOverrides,
  };
  return buildServer({ deps, authenticator: fakeAuthenticator, routes });
}
