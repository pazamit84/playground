import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { errorResponses } from '../../../src/api/contracts/common.ts';
import { FORBIDDEN_BODY } from '../../../src/api/errors.ts';
import { routeTable } from '../../../src/api/route-table.ts';
import { defineRoute, type RouteDefinition } from '../../../src/api/types.ts';
import { loadConfig } from '../../../src/config/env.ts';
import { createPool } from '../../../src/db/index.ts';
import {
  bearer,
  createTestApi,
  OPERATOR_CLAIMS,
  platformAdminClaims,
  vendorAdminClaims,
} from '../../support/api.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';

let database: TestDatabase;
let api: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase();
  api = await createTestApi(database.pool);
});

afterAll(async () => {
  await api.close();
  await database.drop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const VENDOR_BALANCES = (platformId: string, vendorId: string) =>
  `/v1/platforms/${platformId}/vendors/${vendorId}/balances`;

function samplePath(route: RouteDefinition): string {
  const path = route.url.replace('{platformId}', 'P1').replace('{vendorId}', 'V1');
  return route.id === 'get-fee-report' ? `${path}?from=2026-11-01&to=2026-11-30` : path;
}

describe('authentication', () => {
  it.each([
    ['no header', undefined],
    ['a garbage token', 'Bearer garbage'],
  ])('answers_401_for_%s', async (_case, authorization) => {
    const response = await api.inject({
      method: 'GET',
      url: VENDOR_BALANCES('P1', 'V1'),
      headers: authorization === undefined ? {} : { authorization },
    });

    expect(response.statusCode).toBe(401);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ status: 401, code: 'unauthenticated' });
  });
});

describe('route registration', () => {
  it.each(routeTable.map((route) => [route.id, route]))(
    'serves_%s_to_an_operator',
    async (_id, route) => {
      const response = await api.inject({
        method: route.method,
        url: samplePath(route),
        headers: { authorization: bearer(OPERATOR_CLAIMS) },
        ...(route.method === 'POST' ? { payload: validBodyFor(route) } : {}),
      });

      expect([401, 403, 500]).not.toContain(response.statusCode);
      expect(response.json().detail).not.toBe('route not found');
    },
  );
});

describe('tenant authorization', () => {
  it('gives_an_identical_403_for_existing_and_missing_vendors_without_querying', async () => {
    await database.pool.query(
      `INSERT INTO platform (platform_id, name, created_by) VALUES ('P1', 'P1', 't')
         ON CONFLICT DO NOTHING;
       INSERT INTO vendor (platform_id, vendor_id) VALUES ('P1', 'V2') ON CONFLICT DO NOTHING`,
    );
    const querySpy = vi.spyOn(database.pool, 'query');
    const caller = { authorization: bearer(vendorAdminClaims('P1', 'V1')) };

    const existing = await api.inject({ url: VENDOR_BALANCES('P1', 'V2'), headers: caller });
    const missing = await api.inject({ url: VENDOR_BALANCES('P1', 'V404'), headers: caller });

    expect(existing.statusCode).toBe(403);
    expect(existing.body).toBe(JSON.stringify(FORBIDDEN_BODY));
    expect(missing.body).toBe(existing.body);
    expect(querySpy).not.toHaveBeenCalled();
  });

  it('gives_the_same_403_to_a_platform_admin_on_another_platform', async () => {
    const response = await api.inject({
      url: '/v1/platforms/P2/balances',
      headers: { authorization: bearer(platformAdminClaims('P1')) },
    });

    expect(response.statusCode).toBe(403);
    expect(response.body).toBe(JSON.stringify(FORBIDDEN_BODY));
  });

  it('denies_admins_of_platforms_outside_the_allowlist_but_not_operators', async () => {
    const restricted = await createTestApi(database.pool, {
      config: configWithAllowlist('P1'),
    });
    try {
      const admin = await restricted.inject({
        url: '/v1/platforms/P2/balances',
        headers: { authorization: bearer(platformAdminClaims('P2')) },
      });
      const operator = await restricted.inject({
        url: '/v1/platforms/P2/balances',
        headers: { authorization: bearer(OPERATOR_CLAIMS) },
      });

      expect(admin.statusCode).toBe(403);
      expect(operator.statusCode).not.toBe(403);
    } finally {
      await restricted.close();
    }
  });
});

describe('request validation', () => {
  it('answers_400_for_a_limit_above_100', async () => {
    const response = await api.inject({
      url: '/v1/platforms/P1/vendors/V1/transactions?limit=500',
      headers: { authorization: bearer(OPERATOR_CLAIMS) },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request' });
    expect(response.json().detail).toContain('querystring.limit');
  });

  it('answers_413_for_a_body_over_16_kb', async () => {
    const response = await api.inject({
      method: 'POST',
      url: '/v1/platforms',
      headers: { authorization: bearer(OPERATOR_CLAIMS), 'content-type': 'application/json' },
      payload: JSON.stringify({ platform_id: 'P1', name: 'x'.repeat(20_000) }),
    });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({
      code: 'payload_too_large',
      title: 'Payload Too Large',
    });
  });

  it('answers_404_problem_for_an_unknown_route', async () => {
    const response = await api.inject({ url: '/v1/nothing-here' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'not_found', title: 'Not Found' });
  });
});

describe('rate limiting', () => {
  it('answers_429_with_retry_after_on_the_41st_request_in_2_seconds', async () => {
    const caller = { authorization: bearer({ ...OPERATOR_CLAIMS, sub: 'rate-limited-operator' }) };
    const statuses: number[] = [];

    for (let request = 0; request < 40; request += 1) {
      statuses.push(
        (await api.inject({ url: '/v1/ops/negative-balances', headers: caller })).statusCode,
      );
    }
    const limited = await api.inject({ url: '/v1/ops/negative-balances', headers: caller });

    expect(statuses.every((status) => status === 501)).toBe(true);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.json()).toMatchObject({ code: 'rate_limited' });
  });
});

describe('error mapping', () => {
  const testRoute = (handler: RouteDefinition['handler']) =>
    defineRoute({
      id: 'create-platform',
      method: 'GET',
      url: '/v1/test-route',
      summary: 'test',
      roles: ['operator'],
      tenant: 'none',
      schema: { response: { 200: z.object({ name: z.string() }), ...errorResponses } },
      handler,
    });

  async function callTestRoute(handler: RouteDefinition['handler']) {
    const testApi = await createTestApi(database.pool, { routes: [testRoute(handler)] });
    try {
      return await testApi.inject({
        url: '/v1/test-route',
        headers: { authorization: bearer(OPERATOR_CLAIMS) },
      });
    } finally {
      await testApi.close();
    }
  }

  it('answers_500_without_leaking_the_error_message', async () => {
    const response = await callTestRoute(async () => {
      throw new Error('secret');
    });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: 'internal', detail: 'internal error' });
    expect(response.body).not.toContain('secret');
  });

  it('answers_500_when_a_response_drifts_from_its_schema', async () => {
    const response = await callTestRoute(async () => ({ status: 200, body: {} }));

    expect(response.statusCode).toBe(500);
  });

  it('sends_a_response_that_matches_its_schema', async () => {
    const response = await callTestRoute(async () => ({ status: 200, body: { name: 'ok' } }));

    expect(response.json()).toEqual({ name: 'ok' });
  });
});

describe('health', () => {
  it('answers_healthz_and_readyz_without_auth', async () => {
    expect((await api.inject({ url: '/healthz' })).json()).toEqual({ status: 'ok' });
    expect((await api.inject({ url: '/readyz' })).json()).toEqual({ status: 'ready' });
  });

  it('answers_503_from_readyz_when_the_database_is_unreachable', async () => {
    const unreachable = createPool({
      databaseUrl: 'postgres://user:pass@127.0.0.1:1/none',
      poolSize: 1,
      connectTimeoutMs: 500,
    });
    const isolated = await createTestApi(database.pool, { db: unreachable });
    try {
      const response = await isolated.inject({ url: '/readyz' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: 'unavailable' });
    } finally {
      await isolated.close();
      await unreachable.end();
    }
  });
});

describe('openapi', () => {
  it('lists_all_13_v1_paths', async () => {
    const response = await api.inject({ url: '/openapi.json' });
    const paths = Object.keys(response.json().paths).filter((path) => path.startsWith('/v1/'));

    expect(response.json().openapi).toBe('3.1.0');
    expect(new Set(paths)).toEqual(new Set(routeTable.map((route) => route.url)));
  });
});

function validBodyFor(route: RouteDefinition): object {
  if (route.id === 'create-platform') {
    return { platform_id: 'P1', name: 'P1' };
  }
  if (route.id === 'reprocess-failed-events') {
    return { event_ids: ['E1'] };
  }
  return { percentage: '10' };
}

function configWithAllowlist(platformIds: string) {
  return loadConfig({ DATABASE_URL: 'postgres://unused', READ_API_PLATFORMS: platformIds });
}
