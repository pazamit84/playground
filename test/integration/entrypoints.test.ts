import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApi } from '../../src/api/main.ts';
import { ConfigError, loadConfig } from '../../src/config/env.ts';
import { startWorker } from '../../src/worker/main.ts';
import { createTestDatabase, type TestDatabase } from '../support/db.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

function configFor(env: Record<string, string> = {}) {
  return loadConfig({ DATABASE_URL: database.url, DB_POOL_SIZE: '2', LOG_LEVEL: 'fatal', ...env });
}

describe('startWorker', () => {
  it('starts_with_ingestion_disabled_and_stops', async () => {
    const worker = await startWorker(configFor({ INGESTION_ENABLED: 'false' }));

    await expect(worker.stop()).resolves.toBeUndefined();
  });

  it('refuses_to_start_ingestion_without_a_queue_url', async () => {
    await expect(startWorker(configFor({ INGESTION_ENABLED: 'true' }))).rejects.toThrow(
      ConfigError,
    );
  });
});

describe('startApi', () => {
  it('serves_healthz_at_its_address_and_stops', async () => {
    const config = {
      ...configFor({
        OIDC_ISSUER: 'https://idp.example.com/',
        OIDC_JWKS_URL: 'https://idp.example.com/.well-known/jwks.json',
      }),
      httpPort: 0,
    };
    const api = await startApi(config);
    try {
      const response = await fetch(`${api.address}/healthz`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'ok' });
    } finally {
      await api.stop();
    }
  });
});
