import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createTestApi, OPERATOR_CLAIMS, platformAdminClaims } from '../../support/api.ts';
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

function postPlatform(payload: object, claims = OPERATOR_CLAIMS) {
  return api.inject({
    method: 'POST',
    url: '/v1/platforms',
    headers: { authorization: bearer(claims) },
    payload,
  });
}

describe('POST /v1/platforms', () => {
  it('creates_a_platform_recording_who_created_it', async () => {
    const response = await postPlatform({ platform_id: 'P2', name: 'Acme Market' });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body).toMatchObject({ platform_id: 'P2', name: 'Acme Market' });
    expect(new Date(body.created_at).toISOString()).toBe(body.created_at);
    const { rows } = await database.pool.query(
      `SELECT name, created_by FROM platform WHERE platform_id = 'P2'`,
    );
    expect(rows).toEqual([{ name: 'Acme Market', created_by: OPERATOR_CLAIMS.sub }]);
  });

  it('answers_409_to_a_repeat_without_changing_the_platform', async () => {
    await postPlatform({ platform_id: 'P3', name: 'First' });

    const repeat = await postPlatform({ platform_id: 'P3', name: 'Second' });

    expect(repeat.statusCode).toBe(409);
    expect(repeat.json()).toMatchObject({
      code: 'already_exists',
      detail: 'platform P3 already exists',
    });
    const { rows } = await database.pool.query(
      `SELECT name FROM platform WHERE platform_id = 'P3'`,
    );
    expect(rows).toEqual([{ name: 'First' }]);
  });

  it('answers_400_to_an_invalid_platform_id', async () => {
    const response = await postPlatform({ platform_id: 'bad id', name: 'Bad' });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request' });
  });

  it('answers_403_to_a_platform_admin', async () => {
    const response = await postPlatform(
      { platform_id: 'P4', name: 'P4' },
      platformAdminClaims('P4'),
    );

    expect(response.statusCode).toBe(403);
    const { rows } = await database.pool.query(`SELECT 1 FROM platform WHERE platform_id = 'P4'`);
    expect(rows).toHaveLength(0);
  });
});
