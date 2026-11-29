import { type Config, ConfigError, loadConfig } from '../config/env.ts';
import { createLogger } from './logger.ts';

export interface RunningService {
  stop(): Promise<void>;
}

const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/**
 * Runs a process role until SIGTERM or SIGINT, then stops it and exits 0. Invalid configuration
 * or a failed start is logged and exits 1.
 */
export async function runService(
  role: string,
  start: (config: Config) => Promise<RunningService>,
): Promise<void> {
  // The configured log level isn't known until the configuration loads.
  const logger = createLogger({ level: 'info', name: role });
  let service: RunningService;
  try {
    service = await start(loadConfig());
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.fatal(error.message);
    } else {
      logger.fatal({ err: error }, `${role} failed to start`);
    }
    process.exit(1);
  }
  let stopping = false;
  for (const signal of SHUTDOWN_SIGNALS) {
    process.once(signal, () => {
      if (stopping) {
        return;
      }
      stopping = true;
      logger.info({ signal }, `${role} shutting down`);
      service.stop().then(
        () => process.exit(0),
        (error: unknown) => {
          logger.fatal({ err: error }, `${role} did not stop cleanly`);
          process.exit(1);
        },
      );
    });
  }
}
