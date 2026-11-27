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

/** Item 56: how many migrations this version ships, and how many the database has applied. */
export async function migrationState(db: Db): Promise<{ expected: number; applied: number }> {
  const journal = JSON.parse(fs.readFileSync(path.join(findMigrationsFolder(), 'meta', '_journal.json'), 'utf8')) as { entries: unknown[] };
  const r = await db.$client.query('select count(*)::int as n from drizzle.__drizzle_migrations').catch(() => ({ rows: [{ n: 0 }] }));
  return { expected: journal.entries.length, applied: Number(r.rows[0]?.n ?? 0) };
}

export async function closeDb(db: Db): Promise<void> {
  await db.$client.end();
}
