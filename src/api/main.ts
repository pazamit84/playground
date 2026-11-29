import { type Config, ConfigError } from '../config/env.ts';
import { createPool } from '../db/index.ts';
import { createEventProcessor } from '../ledger/index.ts';
import { systemClock } from '../shared/clock.ts';
import { createLogger } from '../shared/logger.ts';
import { type RunningService, runService } from '../shared/service-runner.ts';
import { createJwtAuthenticator } from './auth.ts';
import { buildServer } from './server.ts';

const LISTEN_HOST = '0.0.0.0';

/**
 * Starts the api role and listens on the configured port. `stop()` drains in-flight requests
 * before closing the pool.
 *
 * @throws {ConfigError} when the OIDC issuer or JWKS URL is not configured.
 */
export async function startApi(config: Config): Promise<RunningService & { address: string }> {
  const { issuer, jwksUrl } = config.oidc;
  if (issuer === null || jwksUrl === null) {
    const missing = Object.entries({ OIDC_ISSUER: issuer, OIDC_JWKS_URL: jwksUrl })
      .filter(([, value]) => value === null)
      .map(([name]) => name);
    throw new ConfigError(`Invalid configuration: the api role needs ${missing.join(' and ')}`);
  }
  const logger = createLogger({ level: config.logLevel, name: 'api' });
  const pool = createPool({ databaseUrl: config.databaseUrl, poolSize: config.dbPoolSize, logger });
  const authenticator = createJwtAuthenticator({
    issuer,
    audience: config.oidc.audience,
    jwksUrl,
    claimNames: {
      role: config.oidc.claimRole,
      platformId: config.oidc.claimPlatformId,
      vendorId: config.oidc.claimVendorId,
    },
  });
  const app = await buildServer({
    deps: {
      db: pool,
      clock: systemClock,
      logger,
      // The operator reprocess route applies failed events again through the processor.
      processor: createEventProcessor({ db: pool, clock: systemClock, logger }),
      config,
    },
    authenticator,
  });
  let address: string;
  try {
    address = await app.listen({ host: LISTEN_HOST, port: config.httpPort });
  } catch (error) {
    await app.close();
    await pool.end();
    throw error;
  }
  return {
    address,
    async stop() {
      await app.close();
      await pool.end();
    },
  };
}

if (import.meta.main) {
  await runService('api', startApi);
}
