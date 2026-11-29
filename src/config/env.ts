import { z } from 'zod';

export interface Config {
  databaseUrl: string;
  dbPoolSize: number;
  awsRegion: string;
  /** Required by the worker role only. */
  sqsQueueUrl: string | null;
  /** Set only to point the SQS client at LocalStack. */
  sqsEndpoint: string | null;
  workerConcurrency: number;
  ingestionEnabled: boolean;
  /** `'*'` opens the read API to every platform; otherwise only to the listed platform IDs. */
  readApiPlatforms: '*' | ReadonlySet<string>;
  httpPort: number;
  metricsPort: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  oidc: {
    /** Required by the api role only. */
    issuer: string | null;
    audience: string;
    /** Required by the api role only. */
    jwksUrl: string | null;
    claimRole: string;
    claimPlatformId: string;
    claimVendorId: string;
  };
}

/** Thrown by `loadConfig` with a message that lists every invalid environment variable. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
] as const satisfies readonly Config['logLevel'][];
const ALL_PLATFORMS = '*';
const UNSIGNED_INTEGER_PATTERN = /^\d+$/;
const MAX_PORT = 65_535;

function integerBetween(min: number, max: number) {
  const message = `must be an integer between ${min} and ${max}`;
  return z
    .string()
    .regex(UNSIGNED_INTEGER_PATTERN, message)
    .transform(Number)
    .refine((parsed) => parsed >= min && parsed <= max, message);
}

/** Accepts only `true` or `false`, in any case, so that a typo can't silently mean "off". */
function strictBoolean() {
  return z.stringbool({
    truthy: ['true'],
    falsy: ['false'],
    case: 'insensitive',
    error: 'must be true or false',
  });
}

function nonEmptyString() {
  return z.string().min(1, 'must not be empty');
}

/** An unset or empty variable means "not configured". */
function optionalString() {
  return z
    .string()
    .optional()
    .transform((raw) => (raw ? raw : null));
}

function optionalUrl() {
  return optionalString().pipe(z.url({ error: 'must be a valid URL' }).nullable());
}

function parsePlatformAllowlist(raw: string): Config['readApiPlatforms'] {
  const trimmed = raw.trim();
  if (trimmed === ALL_PLATFORMS) {
    return ALL_PLATFORMS;
  }
  const platformIds = trimmed
    .split(',')
    .map((platformId) => platformId.trim())
    .filter((platformId) => platformId !== '');
  return new Set(platformIds);
}

const environmentSchema = z.object({
  DATABASE_URL: z.string({ error: 'is required' }).min(1, 'is required'),
  DB_POOL_SIZE: integerBetween(1, 100).default(20),
  AWS_REGION: nonEmptyString().default('us-east-1'),
  SQS_QUEUE_URL: optionalUrl(),
  SQS_ENDPOINT: optionalUrl(),
  WORKER_CONCURRENCY: integerBetween(1, 64).default(16),
  INGESTION_ENABLED: strictBoolean().default(false),
  READ_API_PLATFORMS: z.string().default('').transform(parsePlatformAllowlist),
  PORT: integerBetween(1, MAX_PORT).default(8080),
  METRICS_PORT: integerBetween(1, MAX_PORT).default(9464),
  LOG_LEVEL: z
    .enum(LOG_LEVELS, { error: `must be one of ${LOG_LEVELS.join(', ')}` })
    .default('info'),
  OIDC_ISSUER: optionalString(),
  OIDC_AUDIENCE: nonEmptyString().default('balance-service'),
  OIDC_JWKS_URL: optionalUrl(),
  JWT_CLAIM_ROLE: nonEmptyString().default('role'),
  JWT_CLAIM_PLATFORM_ID: nonEmptyString().default('platform_id'),
  JWT_CLAIM_VENDOR_ID: nonEmptyString().default('vendor_id'),
});

type Environment = z.output<typeof environmentSchema>;

function describeProblems(error: z.ZodError): string {
  const problems = error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
  return `Invalid configuration: ${problems.join('; ')}`;
}

function toConfig(environment: Environment): Config {
  return {
    databaseUrl: environment.DATABASE_URL,
    dbPoolSize: environment.DB_POOL_SIZE,
    awsRegion: environment.AWS_REGION,
    sqsQueueUrl: environment.SQS_QUEUE_URL,
    sqsEndpoint: environment.SQS_ENDPOINT,
    workerConcurrency: environment.WORKER_CONCURRENCY,
    ingestionEnabled: environment.INGESTION_ENABLED,
    readApiPlatforms: environment.READ_API_PLATFORMS,
    httpPort: environment.PORT,
    metricsPort: environment.METRICS_PORT,
    logLevel: environment.LOG_LEVEL,
    oidc: {
      issuer: environment.OIDC_ISSUER,
      audience: environment.OIDC_AUDIENCE,
      jwksUrl: environment.OIDC_JWKS_URL,
      claimRole: environment.JWT_CLAIM_ROLE,
      claimPlatformId: environment.JWT_CLAIM_PLATFORM_ID,
      claimVendorId: environment.JWT_CLAIM_VENDOR_ID,
    },
  };
}

/**
 * Reads and validates the service configuration from environment variables. Feature flags are
 * read once here, so a changed value takes effect on the next restart.
 *
 * @throws {ConfigError} listing every missing or invalid variable, not just the first one.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = environmentSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(describeProblems(result.error));
  }
  return toConfig(result.data);
}
