import { type Logger, pino } from 'pino';

export type { Logger };

const REDACTED_PATHS = [
  'authorization',
  '*.authorization',
  'req.headers.authorization',
  'payload',
  '*.payload',
];

const REDACTION_CENSOR = '[redacted]';

/**
 * Creates the service logger: pino JSON lines on stdout. Bearer tokens and raw event payloads
 * are redacted because they carry credentials and marketplace data that must not reach logs.
 */
export function createLogger(options: { level: string; name: string }): Logger {
  return pino({
    level: options.level,
    name: options.name,
    redact: { paths: REDACTED_PATHS, censor: REDACTION_CENSOR },
  });
}
