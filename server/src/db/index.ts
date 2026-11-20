import path from 'node:path';
import fs from 'node:fs';
import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };
export { schema };

export function createDb(databaseUrl: string, opts: { max?: number } = {}): Db {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: opts.max ?? 10 });
  pool.on('error', (err) => {
    // An idle client error must not crash the process; the pool replaces the client.
    console.error('[db] idle client error', err.message);
  });
  return drizzle(pool, { schema, casing: 'snake_case' }) as Db;
}

function findMigrationsFolder(): string {
  const candidates = [
    process.env.LIMINAL_MIGRATIONS_DIR,
    path.resolve(import.meta.dirname ?? '.', '..', 'drizzle'), // dist/ -> server/drizzle
    path.resolve(import.meta.dirname ?? '.', '..', '..', 'drizzle'), // src/db -> server/drizzle
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'meta', '_journal.json'))) return c;
  }
  throw new Error(`Migrations folder not found (looked in ${candidates.join(', ')})`);
}

export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: findMigrationsFolder() });
}

export async function closeDb(db: Db): Promise<void> {
  await db.$client.end();
}
