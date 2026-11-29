import { type Config, ConfigError } from '../config/env.ts';
import { createPool } from '../db/index.ts';
import { createSqsEventSource, identityMapper, runConsumer } from '../ingestion/index.ts';
import { createJobs } from '../jobs/registry.ts';
import { startScheduler } from '../jobs/scheduler.ts';
import { createEventProcessor } from '../ledger/index.ts';
import { systemClock } from '../shared/clock.ts';
import { createLogger } from '../shared/logger.ts';
import { type RunningService, runService } from '../shared/service-runner.ts';

/**
 * Starts the worker role: the periodic jobs always, and the SQS consumer when ingestion is
 * enabled. `stop()` lets in-flight messages and jobs finish before closing the pool.
 *
 * @throws {ConfigError} when ingestion is enabled without a queue URL.
 */
export async function startWorker(config: Config): Promise<RunningService> {
  if (config.ingestionEnabled && config.sqsQueueUrl === null) {
    throw new ConfigError(
      'Invalid configuration: SQS_QUEUE_URL is required when INGESTION_ENABLED=true',
    );
  }
  const logger = createLogger({ level: config.logLevel, name: 'worker' });
  const pool = createPool({ databaseUrl: config.databaseUrl, poolSize: config.dbPoolSize, logger });
  const processor = createEventProcessor({ db: pool, clock: systemClock, logger });
  const scheduler = startScheduler(createJobs(), {
    db: pool,
    clock: systemClock,
    logger,
    processor,
  });
  const consumerController = new AbortController();
  let consumer: Promise<void> = Promise.resolve();
  if (config.ingestionEnabled && config.sqsQueueUrl !== null) {
    consumer = runConsumer({
      source: createSqsEventSource({
        queueUrl: config.sqsQueueUrl,
        region: config.awsRegion,
        endpoint: config.sqsEndpoint,
      }),
      mapper: identityMapper,
      processor,
      concurrency: config.workerConcurrency,
      signal: consumerController.signal,
      clock: systemClock,
      logger,
    }).catch((error: unknown) => {
      logger.fatal({ err: error }, 'event consumer stopped unexpectedly');
    });
    logger.info({ concurrency: config.workerConcurrency }, 'ingestion enabled');
  } else {
    logger.info('ingestion disabled (INGESTION_ENABLED=false)');
  }
  return {
    async stop() {
      consumerController.abort();
      await consumer;
      await scheduler.stop();
      await pool.end();
    },
  };
}

if (import.meta.main) {
  await runService('worker', startWorker);
}
