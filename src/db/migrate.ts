import { runner } from 'node-pg-migrate';

const MIGRATIONS_DIR = 'migrations';
const MIGRATIONS_TABLE = 'pgmigrations';

/** Applies every pending SQL migration in `migrations/`, the same way `npm run migrate` does. */
export async function runMigrations(databaseUrl: string): Promise<void> {
  await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction: 'up',
    migrationsTable: MIGRATIONS_TABLE,
  });
}
