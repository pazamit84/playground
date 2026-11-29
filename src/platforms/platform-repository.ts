import type { Queryable } from '../db/index.ts';
import type { Actor } from '../shared/identity.ts';

/** A marketplace registered with the service. Its events are applied only once it exists. */
export interface Platform {
  platformId: string;
  name: string;
  createdAt: Date;
  createdBy: string;
}

interface PlatformRow {
  platform_id: string;
  name: string;
  created_at: Date;
  created_by: string;
}

const PLATFORM_COLUMNS = 'platform_id, name, created_at, created_by';

function toPlatform(row: PlatformRow): Platform {
  return {
    platformId: row.platform_id,
    name: row.name,
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}

/**
 * Registers a platform. Registering an existing platform ID changes nothing and returns the
 * existing platform with `created: false`, so retries are safe.
 */
export async function createPlatform(
  db: Queryable,
  input: { platformId: string; name: string },
  actor: Actor,
): Promise<{ created: boolean; platform: Platform }> {
  const inserted = await db.query<PlatformRow>(
    `INSERT INTO platform (platform_id, name, created_by) VALUES ($1, $2, $3)
     ON CONFLICT (platform_id) DO NOTHING
     RETURNING ${PLATFORM_COLUMNS}`,
    [input.platformId, input.name, actor.sub],
  );
  const insertedRow = inserted.rows[0];
  if (insertedRow) {
    return { created: true, platform: toPlatform(insertedRow) };
  }
  const existing = await getPlatform(db, input.platformId);
  if (!existing) {
    throw new Error(`Platform ${input.platformId} conflicted on insert but could not be read back`);
  }
  return { created: false, platform: existing };
}

export async function getPlatform(db: Queryable, platformId: string): Promise<Platform | null> {
  const result = await db.query<PlatformRow>(
    `SELECT ${PLATFORM_COLUMNS} FROM platform WHERE platform_id = $1`,
    [platformId],
  );
  const row = result.rows[0];
  return row ? toPlatform(row) : null;
}

export async function platformExists(db: Queryable, platformId: string): Promise<boolean> {
  const result = await db.query('SELECT 1 FROM platform WHERE platform_id = $1', [platformId]);
  return result.rowCount === 1;
}
