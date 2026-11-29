import { describe, expect, it } from 'vitest';
import { startApi } from '../../../src/api/main.ts';
import { ConfigError, loadConfig } from '../../../src/config/env.ts';

const BASE_ENV = { DATABASE_URL: 'postgres://unused' };

describe('startApi configuration', () => {
  it('rejects_a_configuration_without_an_oidc_issuer_naming_the_variable', async () => {
    const config = loadConfig({ ...BASE_ENV, OIDC_JWKS_URL: 'https://idp.example.com/jwks' });

    const error = await startApi(config).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).message).toContain('OIDC_ISSUER');
    expect((error as ConfigError).message).not.toContain('OIDC_JWKS_URL');
  });

  it('names_both_variables_when_both_are_missing', async () => {
    const error = await startApi(loadConfig(BASE_ENV)).catch((thrown: unknown) => thrown);

    expect((error as ConfigError).message).toContain('OIDC_ISSUER and OIDC_JWKS_URL');
  });
});
