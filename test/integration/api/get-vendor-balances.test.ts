import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FORBIDDEN_BODY } from '../../../src/api/errors.ts';
import type { Claims } from '../../../src/api/types.ts';
import {
  bearer,
  createTestApi,
  OPERATOR_CLAIMS,
  platformAdminClaims,
  vendorAdminClaims,
} from '../../support/api.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';

const APPLIED_AT = '2026-11-25T10:00:01.000Z';
const OCCURRED_AT = '2026-11-25T10:00:00.000Z';

let database: TestDatabase;
let api: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.pool.query(
    `INSERT INTO platform (platform_id, name, created_by) VALUES ('P1', 'P1', 't')`,
  );
  await database.pool.query(
    `INSERT INTO vendor (platform_id, vendor_id) VALUES ('P1', 'V1'), ('P1', 'V2'), ('P1', 'V3'), ('P1', 'V4')`,
  );
  await database.pool.query(
    `INSERT INTO vendor_balance
       (platform_id, vendor_id, currency, balance_minor, last_entry_id, last_applied_at, last_occurred_at)
     VALUES ('P1', 'V1', 'USD', 8970, 2, $1, $2),
            ('P1', 'V1', 'EUR', 4475, 1, $1, $2),
            ('P1', 'V2', 'USD', 100, 3, $1, $2),
            ('P1', 'V4', 'USD', -8000, 4, $1, $2)`,
    [APPLIED_AT, OCCURRED_AT],
  );
  api = await createTestApi(database.pool);
});

afterAll(async () => {
  await api.close();
  await database.drop();
});

function getBalances(vendorId: string, claims: Claims, query = '') {
  return api.inject({
    url: `/v1/platforms/P1/vendors/${vendorId}/balances${query}`,
    headers: { authorization: bearer(claims) },
  });
}

describe('GET /v1/platforms/{platformId}/vendors/{vendorId}/balances', () => {
  it('returns_balances_sorted_by_currency_with_iso_timestamps', async () => {
    const response = await getBalances('V1', vendorAdminClaims('P1', 'V1'));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      platform_id: 'P1',
      vendor_id: 'V1',
      as_of: null,
      balances: [
        {
          currency: 'EUR',
          amount: '44.75',
          last_applied_at: APPLIED_AT,
          last_occurred_at: OCCURRED_AT,
        },
        {
          currency: 'USD',
          amount: '89.70',
          last_applied_at: APPLIED_AT,
          last_occurred_at: OCCURRED_AT,
        },
      ],
    });
  });

  it('gives_a_vendor_admin_the_constant_403_for_another_vendor', async () => {
    const response = await getBalances('V2', vendorAdminClaims('P1', 'V1'));

    expect(response.statusCode).toBe(403);
    expect(response.body).toBe(JSON.stringify(FORBIDDEN_BODY));
  });

  it('returns_no_balances_for_an_existing_vendor_without_any', async () => {
    const response = await getBalances('V3', platformAdminClaims('P1'));

    expect(response.statusCode).toBe(200);
    expect(response.json().balances).toEqual([]);
  });

  it.each([
    ['a platform admin', platformAdminClaims('P1')],
    ['an operator', OPERATOR_CLAIMS],
  ])('answers_404_to_%s_for_an_unknown_vendor', async (_case, claims) => {
    const response = await getBalances('V9', claims);

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      code: 'not_found',
      detail: 'vendor V9 not found on platform P1',
    });
  });

  it('returns_no_balances_to_a_vendor_admin_whose_vendor_is_unknown', async () => {
    const response = await getBalances('V9', vendorAdminClaims('P1', 'V9'));

    expect(response.statusCode).toBe(200);
    expect(response.json().balances).toEqual([]);
  });

  it('formats_a_negative_balance', async () => {
    const response = await getBalances('V4', OPERATOR_CLAIMS);

    expect(response.json().balances).toMatchObject([{ currency: 'USD', amount: '-80.00' }]);
  });

  it('rejects_as_of_for_now', async () => {
    const response = await getBalances('V1', OPERATOR_CLAIMS, '?as_of=2026-11-10T23:59:00Z');

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'invalid_request',
      detail: 'as_of is not supported yet',
    });
  });
});
