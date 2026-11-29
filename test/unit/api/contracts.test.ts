import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../src/api/api-error.ts';
import { schema as createPlatformFeeRule } from '../../../src/api/contracts/create-platform-fee-rule.ts';
import { schema as createVendorFeeRule } from '../../../src/api/contracts/create-vendor-fee-rule.ts';
import { schema as getVendorBalances } from '../../../src/api/contracts/get-vendor-balances.ts';
import { schema as listFailedEvents } from '../../../src/api/contracts/list-failed-events.ts';
import { schema as listVendorTransactions } from '../../../src/api/contracts/list-vendor-transactions.ts';
import { schema as reprocessFailedEvents } from '../../../src/api/contracts/reprocess-failed-events.ts';
import { routeTable } from '../../../src/api/route-table.ts';
import type { ApiDeps, HandlerContext, RouteSchema } from '../../../src/api/types.ts';
import { ROLES } from '../../../src/shared/identity.ts';

const EXPECTED_ROUTES = [
  [
    'get-vendor-balances',
    'GET',
    '/v1/platforms/{platformId}/vendors/{vendorId}/balances',
    3,
    'platform_vendor',
  ],
  [
    'list-vendor-transactions',
    'GET',
    '/v1/platforms/{platformId}/vendors/{vendorId}/transactions',
    3,
    'platform_vendor',
  ],
  ['list-vendor-balances', 'GET', '/v1/platforms/{platformId}/vendor-balances', 2, 'platform'],
  ['get-platform-balances', 'GET', '/v1/platforms/{platformId}/balances', 2, 'platform'],
  ['get-fee-report', 'GET', '/v1/platforms/{platformId}/fees', 2, 'platform'],
  ['create-platform-fee-rule', 'POST', '/v1/platforms/{platformId}/fee-rules', 2, 'platform'],
  [
    'create-vendor-fee-rule',
    'POST',
    '/v1/platforms/{platformId}/vendors/{vendorId}/fee-rules',
    2,
    'platform_vendor',
  ],
  ['list-fee-rules', 'GET', '/v1/platforms/{platformId}/fee-rules', 2, 'platform'],
  [
    'get-vendor-fee-rule',
    'GET',
    '/v1/platforms/{platformId}/vendors/{vendorId}/fee-rule',
    3,
    'platform_vendor',
  ],
  ['create-platform', 'POST', '/v1/platforms', 1, 'none'],
  ['list-failed-events', 'GET', '/v1/ops/failed-events', 1, 'none'],
  ['reprocess-failed-events', 'POST', '/v1/ops/failed-events/reprocess', 1, 'none'],
  ['list-negative-balances', 'GET', '/v1/ops/negative-balances', 1, 'none'],
] as const;

describe('routeTable', () => {
  it('lists_the_13_routes_in_contract_order', () => {
    expect(
      routeTable.map((route) => [
        route.id,
        route.method,
        route.url,
        route.roles.length,
        route.tenant,
      ]),
    ).toEqual(EXPECTED_ROUTES);
  });

  it('has_unique_ids_v1_urls_and_known_roles', () => {
    expect(new Set(routeTable.map((route) => route.id)).size).toBe(13);
    for (const route of routeTable) {
      expect(route.url.startsWith('/v1/')).toBe(true);
      expect(route.roles.every((role) => ROLES.includes(role))).toBe(true);
    }
  });

  it('keeps_platform_creation_and_ops_routes_operator_only', () => {
    for (const route of routeTable.slice(9)) {
      expect(route.roles).toEqual(['operator']);
      expect(route.tenant).toBe('none');
    }
  });

  it('allows_vendor_admins_only_on_vendor_read_routes', () => {
    const vendorAdminRoutes = routeTable
      .filter((route) => route.roles.includes('vendor_admin'))
      .map((route) => route.id);

    expect(vendorAdminRoutes).toEqual([
      'get-vendor-balances',
      'list-vendor-transactions',
      'get-vendor-fee-rule',
    ]);
  });

  // Routes with real handlers are covered by their own integration tests.
  const implementedRoutes = new Set([
    'create-platform',
    'create-platform-fee-rule',
    'get-vendor-balances',
  ]);

  it.each(
    routeTable
      .filter((route) => !implementedRoutes.has(route.id))
      .map((route) => [route.id, route]),
  )('answers_501_from_the_%s_stub', async (_id, route) => {
    const context = { deps: {} as ApiDeps } as HandlerContext<RouteSchema>;

    const error = await route.handler(context).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 501, code: 'not_implemented' });
  });
});

describe('query schemas', () => {
  const query = listVendorTransactions.querystring;

  it.each(['0', '101', '1.5', 'abc'])('rejects_limit_%s', (limit) => {
    expect(query.safeParse({ limit }).success).toBe(false);
  });

  it('accepts_a_limit_of_100', () => {
    expect(query.parse({ limit: '100' }).limit).toBe(100);
  });

  it('defaults_the_limit_to_50', () => {
    expect(query.parse({}).limit).toBe(50);
  });

  it('rejects_unknown_query_parameters', () => {
    expect(getVendorBalances.querystring.safeParse({ foo: '1' }).success).toBe(false);
  });

  it('defaults_the_failed_events_status_to_failed', () => {
    expect(listFailedEvents.querystring.parse({})).toEqual({ status: 'failed', limit: 50 });
  });
});

describe('fee rule bodies', () => {
  it('accepts_a_percentage_with_fixed_amounts', () => {
    const body = { percentage: '10', fixed_amounts: { USD: '0.30' } };

    expect(createPlatformFeeRule.body.safeParse(body).success).toBe(true);
  });

  it('leaves_the_percentage_range_to_the_handler', () => {
    expect(createPlatformFeeRule.body.safeParse({ percentage: '101.5' }).success).toBe(true);
  });

  it.each([
    [{ percentage: '10', extra: 1 }],
    [{ percentage: '10', fixed_amounts: { usd: '0.30' } }],
    [{ percentage: '10.12345' }],
    [{ percentage: '10', effective_from: '2026-12-01T00:00:00' }],
  ])('rejects_%j', (body) => {
    expect(createPlatformFeeRule.body.safeParse(body).success).toBe(false);
  });

  it('accepts_inherit_default_only_on_vendor_rules', () => {
    expect(createVendorFeeRule.body.safeParse({ inherit_default: true }).success).toBe(true);
    expect(createPlatformFeeRule.body.safeParse({ inherit_default: true }).success).toBe(false);
  });

  it('accepts_other_headers_next_to_an_idempotency_key', () => {
    const headers = { 'idempotency-key': 'K1', 'content-type': 'application/json' };

    expect(createPlatformFeeRule.headers.parse(headers)).toEqual({ 'idempotency-key': 'K1' });
  });
});

describe('reprocess body', () => {
  const ids = (count: number) => Array.from({ length: count }, (_unused, index) => `E${index}`);

  it.each([
    ['no ids', []],
    ['101 ids', ids(101)],
    ['duplicate ids', ['E1', 'E1']],
  ])('rejects_%s', (_case, eventIds) => {
    expect(reprocessFailedEvents.body.safeParse({ event_ids: eventIds }).success).toBe(false);
  });

  it('accepts_unique_ids', () => {
    expect(reprocessFailedEvents.body.safeParse({ event_ids: ['E1', 'E2'] }).success).toBe(true);
  });
});
