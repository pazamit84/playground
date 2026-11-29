import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';
import { runMigrations } from '../../src/db/migrate.ts';
import { databaseUrlFor, runAdminStatement } from '../support/postgres-admin.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    pgAdminUrl: string;
    pgTemplateDb: string;
  }
}

const POSTGRES_IMAGE = 'postgres:16-alpine';
const TEMPLATE_DB = 'balance_template';

let container: StartedPostgreSqlContainer | undefined;

/** Starts one Postgres for the whole run and migrates a template database that tests clone. */
export async function setup(project: TestProject): Promise<void> {
  container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const adminUrl = container.getConnectionUri();
  await runAdminStatement(adminUrl, `CREATE DATABASE "${TEMPLATE_DB}"`);
  await runMigrations(databaseUrlFor(adminUrl, TEMPLATE_DB));
  // CREATE DATABASE … TEMPLATE fails while anyone is still connected to the template.
  await runAdminStatement(
    adminUrl,
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${TEMPLATE_DB}'`,
  );
  project.provide('pgAdminUrl', adminUrl);
  project.provide('pgTemplateDb', TEMPLATE_DB);
}

export async function teardown(): Promise<void> {
  await container?.stop();
}
