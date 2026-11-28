import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../../src/config/env.ts';

const MINIMAL_ENV = { DATABASE_URL: 'postgres://x' };

function configErrorMessage(env: NodeJS.ProcessEnv): string {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).message;
  }
  throw new Error('expected loadConfig to throw a ConfigError');
}

describe('loadConfig', () => {
  it('returns_every_default_when_only_DATABASE_URL_is_set', () => {
    const config = loadConfig(MINIMAL_ENV);

    expect(config).toEqual({
      databaseUrl: 'postgres://x',
      dbPoolSize: 20,
      awsRegion: 'us-east-1',
      sqsQueueUrl: null,
      sqsEndpoint: null,
      workerConcurrency: 16,
      ingestionEnabled: false,
      readApiPlatforms: new Set(),
      httpPort: 8080,
      metricsPort: 9464,
      logLevel: 'info',
      oidc: {
        issuer: null,
        audience: 'balance-service',
        jwksUrl: null,
        claimRole: 'role',
        claimPlatformId: 'platform_id',
        claimVendorId: 'vendor_id',
      },
    });
  });

  it('reads_every_variable_when_all_are_set', () => {
    const config = loadConfig({
      DATABASE_URL: 'postgres://db/balances',
      DB_POOL_SIZE: '5',
      AWS_REGION: 'eu-west-1',
      SQS_QUEUE_URL: 'https://sqs.eu-west-1.amazonaws.com/123/events',
      SQS_ENDPOINT: 'http://localhost:4566',
      WORKER_CONCURRENCY: '4',
      INGESTION_ENABLED: 'TRUE',
      PORT: '3000',
      METRICS_PORT: '3001',
      LOG_LEVEL: 'debug',
      OIDC_ISSUER: 'https://issuer.example',
      OIDC_AUDIENCE: 'balances',
      OIDC_JWKS_URL: 'https://issuer.example/jwks',
      JWT_CLAIM_ROLE: 'r',
      JWT_CLAIM_PLATFORM_ID: 'p',
      JWT_CLAIM_VENDOR_ID: 'v',
    });

    expect(config).toMatchObject({
      dbPoolSize: 5,
      awsRegion: 'eu-west-1',
      sqsQueueUrl: 'https://sqs.eu-west-1.amazonaws.com/123/events',
      sqsEndpoint: 'http://localhost:4566',
      workerConcurrency: 4,
      ingestionEnabled: true,
      httpPort: 3000,
      metricsPort: 3001,
      logLevel: 'debug',
      oidc: {
        issuer: 'https://issuer.example',
        audience: 'balances',
        jwksUrl: 'https://issuer.example/jwks',
        claimRole: 'r',
        claimPlatformId: 'p',
        claimVendorId: 'v',
      },
    });
  });

  it('opens_the_read_api_to_all_platforms_when_READ_API_PLATFORMS_is_a_star', () => {
    const config = loadConfig({ ...MINIMAL_ENV, READ_API_PLATFORMS: '*' });

    expect(config.readApiPlatforms).toBe('*');
  });

  it('parses_a_trimmed_comma_separated_platform_allowlist', () => {
    const config = loadConfig({ ...MINIMAL_ENV, READ_API_PLATFORMS: ' P1, P2 ' });

    expect(config.readApiPlatforms).toEqual(new Set(['P1', 'P2']));
  });

  it('ignores_empty_entries_in_the_platform_allowlist', () => {
    const config = loadConfig({ ...MINIMAL_ENV, READ_API_PLATFORMS: 'P1,,P2,' });

    expect(config.readApiPlatforms).toEqual(new Set(['P1', 'P2']));
  });

  it('treats_empty_optional_urls_as_not_configured', () => {
    const config = loadConfig({ ...MINIMAL_ENV, SQS_ENDPOINT: '', OIDC_JWKS_URL: '' });

    expect(config.sqsEndpoint).toBeNull();
    expect(config.oidc.jwksUrl).toBeNull();
  });

  it('accepts_false_in_any_case', () => {
    const config = loadConfig({ ...MINIMAL_ENV, INGESTION_ENABLED: 'False' });

    expect(config.ingestionEnabled).toBe(false);
  });

  it('throws_a_ConfigError_naming_DATABASE_URL_when_it_is_missing', () => {
    expect(configErrorMessage({})).toContain('DATABASE_URL is required');
  });

  it('rejects_a_boolean_other_than_true_or_false', () => {
    const message = configErrorMessage({ ...MINIMAL_ENV, INGESTION_ENABLED: 'yes' });

    expect(message).toContain('INGESTION_ENABLED must be true or false');
  });

  it('lists_every_invalid_variable_in_one_error', () => {
    const message = configErrorMessage({ DB_POOL_SIZE: '0' });

    expect(message).toBe(
      'Invalid configuration: DATABASE_URL is required; DB_POOL_SIZE must be an integer between 1 and 100',
    );
  });

  it.each([
    ['DB_POOL_SIZE', '101', 'must be an integer between 1 and 100'],
    ['DB_POOL_SIZE', '2.5', 'must be an integer between 1 and 100'],
    ['WORKER_CONCURRENCY', '65', 'must be an integer between 1 and 64'],
    ['PORT', 'http', 'must be an integer between 1 and 65535'],
    ['METRICS_PORT', '', 'must be an integer between 1 and 65535'],
    ['LOG_LEVEL', 'verbose', 'must be one of fatal, error, warn, info, debug, trace'],
    ['SQS_QUEUE_URL', 'not a url', 'must be a valid URL'],
    ['AWS_REGION', '', 'must not be empty'],
  ])('rejects_%s_set_to_%j', (variable, invalidValue, expectedProblem) => {
    const message = configErrorMessage({ ...MINIMAL_ENV, [variable]: invalidValue });

    expect(message).toBe(`Invalid configuration: ${variable} ${expectedProblem}`);
  });
});
