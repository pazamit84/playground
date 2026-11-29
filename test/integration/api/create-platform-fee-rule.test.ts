import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlatform } from '../../../src/platforms/index.ts';
import { createTestClock } from '../../../src/shared/clock.ts';
import { OPERATOR } from '../../support/actors.ts';
import { bearer, createTestApi, OPERATOR_CLAIMS, platformAdminClaims } from '../../support/api.ts';
import { createTestDatabase, type TestDatabase } from '../../support/db.ts';

const NOW = new Date('2026-11-25T00:00:00Z');
const ADMIN_P1 = platformAdminClaims('P1');

let database: TestDatabase;
let api: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase();
  for (const platformId of ['P1', 'P2', 'P3']) {
    await createPlatform(database.pool, { platformId, name: platformId }, OPERATOR);
  }
  api = await createTestApi(database.pool, { clock: createTestClock(NOW) });
  // P1 gets a first rule so that later rules for it are not the operator's first-rule exception.
  const first = await postRule('P1', { percentage: '5', effective_from: NOW.toISOString() });
  expect(first.statusCode).toBe(201);
});

afterAll(async () => {
  await api.close();
  await database.drop();
});

function postRule(
  platformId: string,
  payload: object,
  options: { claims?: typeof ADMIN_P1; idempotencyKey?: string } = {},
) {
  return api.inject({
    method: 'POST',
    url: `/v1/platforms/${platformId}/fee-rules`,
    headers: {
      authorization: bearer(options.claims ?? ADMIN_P1),
      ...(options.idempotencyKey === undefined
        ? {}
        : { 'idempotency-key': options.idempotencyKey }),
    },
    payload,
  });
}

async function storedVersion(id: string) {
  const { rows } = await database.pool.query(
    'SELECT rate_ppm, fixed_amounts, created_by FROM fee_rule_version WHERE id = $1',
    [id],
  );
  return rows[0];
}

describe('POST /v1/platforms/{platformId}/fee-rules', () => {
  it('creates_a_version_and_stores_it_in_ppm_and_minor_units', async () => {
    const response = await postRule('P1', {
      percentage: '8',
      fixed_amounts: { USD: '0.30' },
      effective_from: '2026-12-01T00:00:00Z',
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body).toMatchObject({
      platform_id: 'P1',
      vendor_id: null,
      percentage: '8.0000',
      fixed_amounts: { USD: '0.30' },
      inherit_default: false,
      effective_from: '2026-12-01T00:00:00.000Z',
      created_by: ADMIN_P1.sub,
    });
    expect(await storedVersion(body.id)).toEqual({
      rate_ppm: 80_000,
      fixed_amounts: { USD: '30' },
      created_by: ADMIN_P1.sub,
    });
  });

  it('stores_10_percent_as_100000_ppm', async () => {
    const response = await postRule('P1', {
      percentage: '10',
      fixed_amounts: { USD: '0.30' },
      effective_from: '2026-12-02T00:00:00Z',
    });

    expect(response.json()).toMatchObject({
      percentage: '10.0000',
      fixed_amounts: { USD: '0.30' },
    });
    expect(await storedVersion(response.json().id)).toMatchObject({
      rate_ppm: 100_000,
      fixed_amounts: { USD: '30' },
    });
  });

  it('rejects_a_past_effective_time_with_422', async () => {
    const response = await postRule('P1', {
      percentage: '10',
      effective_from: '2026-11-20T00:00:00Z',
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      code: 'effective_from_in_past',
      detail: 'effective time cannot be in the past',
    });
  });

  it('defaults_the_effective_time_to_now', async () => {
    const response = await postRule('P1', { percentage: '7' });

    expect(response.statusCode).toBe(201);
    expect(response.json().effective_from).toBe(NOW.toISOString());
  });

  it.each(['101', '2.90001'])('rejects_percentage_%s', async (percentage) => {
    const response = await postRule('P1', { percentage });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request' });
  });

  it.each([
    ['USD', { USD: '0.305' }],
    ['XXX', { XXX: '1' }],
  ])('rejects_fixed_amounts_naming_%s', async (currency, fixedAmounts) => {
    const response = await postRule('P1', { percentage: '10', fixed_amounts: fixedAmounts });

    expect(response.statusCode).toBe(400);
    expect(response.json().detail).toContain(`fixed_amounts.${currency}`);
  });

  it('replays_the_same_version_for_the_same_key_and_body', async () => {
    const body = { percentage: '9', effective_from: '2026-12-05T00:00:00Z' };

    const first = await postRule('P1', body, { idempotencyKey: 'key-same' });
    const replay = await postRule('P1', body, { idempotencyKey: 'key-same' });

    expect(first.statusCode).toBe(201);
    expect(replay.statusCode).toBe(201);
    expect(replay.json().id).toBe(first.json().id);
    const { rows } = await database.pool.query(
      `SELECT count(*)::int AS count FROM fee_rule_version WHERE idempotency_key = 'key-same'`,
    );
    expect(rows[0].count).toBe(1);
  });

  it('answers_409_when_a_key_is_reused_for_another_body', async () => {
    await postRule('P1', { percentage: '9' }, { idempotencyKey: 'key-reused' });

    const reused = await postRule('P1', { percentage: '11' }, { idempotencyKey: 'key-reused' });

    expect(reused.statusCode).toBe(409);
    expect(reused.json()).toMatchObject({ code: 'idempotency_key_reused' });
  });

  it('answers_404_to_an_operator_posting_for_an_unknown_platform', async () => {
    const response = await postRule('P404', { percentage: '10' }, { claims: OPERATOR_CLAIMS });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'not_found' });
  });

  it('lets_an_operator_back_date_a_platforms_first_rule', async () => {
    const response = await postRule(
      'P2',
      { percentage: '10', effective_from: '2026-01-01T00:00:00Z' },
      { claims: OPERATOR_CLAIMS },
    );

    expect(response.statusCode).toBe(201);
    expect(response.json().effective_from).toBe('2026-01-01T00:00:00.000Z');
  });

  it('refuses_the_same_back_dating_from_a_platform_admin', async () => {
    const response = await postRule(
      'P3',
      { percentage: '10', effective_from: '2026-01-01T00:00:00Z' },
      { claims: platformAdminClaims('P3') },
    );

    expect(response.statusCode).toBe(422);
  });

  it('answers_403_to_an_admin_of_another_platform', async () => {
    const response = await postRule('P2', { percentage: '10' });

    expect(response.statusCode).toBe(403);
  });
});
