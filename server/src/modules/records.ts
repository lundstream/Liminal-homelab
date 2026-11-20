// A module's own storage (item 15): JSON records in named collections, all in
// one table, every query scoped to the module's id by the core. Field names and
// collection names are checked, so they can be used in index expressions safely.
import crypto from 'node:crypto';
import { and, asc, desc, eq, gte, lte, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db';
import { moduleRecords } from '../db/schema';
import type { ModuleRecord, ModuleStore, RecordQuery } from './api';

const NAME = /^[a-z][a-z0-9_]{0,40}$/;
/** Record fields are JSON keys, so camelCase is allowed; still no quotes or SQL. */
const FIELD = /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/;

export function checkName(kind: string, name: string): string {
  if (kind === 'Field' ? !FIELD.test(name) : !NAME.test(name)) {
    throw new Error(`${kind} "${name}" must be ${kind === 'Field' ? 'letters' : 'lower case letters'}, digits and underscores, starting with a letter`);
  }
  return name;
}

function filters(moduleId: string, collection: string, q: RecordQuery & { key?: string }): SQL[] {
  const conds: SQL[] = [eq(moduleRecords.moduleId, moduleId), eq(moduleRecords.collection, checkName('Collection', collection))];
  if (q.key !== undefined) conds.push(eq(moduleRecords.key, q.key));
  if (q.since) conds.push(gte(moduleRecords.ts, q.since));
  if (q.until) conds.push(lte(moduleRecords.ts, q.until));
  for (const [field, value] of Object.entries(q.where ?? {})) {
    checkName('Field', field);
    // Text comparison matches the index expression (data->>'field').
    conds.push(value === null
      ? sql`(${moduleRecords.data} ->> ${field}) is null`
      : sql`(${moduleRecords.data} ->> ${field}) = ${String(value)}`);
  }
  return conds;
}

const toRecord = <T>(r: typeof moduleRecords.$inferSelect): ModuleRecord<T> => ({ id: r.id, key: r.key, ts: r.ts, data: r.data as T });

export function createStore(db: Db, moduleId: string, now: () => Date): ModuleStore {
  return {
    async put<T extends object>(collection: string, data: T, opts: { key?: string; ts?: Date } = {}) {
      checkName('Collection', collection);
      const values = { moduleId, collection, key: opts.key ?? null, ts: opts.ts ?? now(), data: data as Record<string, unknown> };
      const [row] = opts.key === undefined
        ? await db.insert(moduleRecords).values(values).returning()
        : await db.insert(moduleRecords).values(values).onConflictDoUpdate({
          target: [moduleRecords.moduleId, moduleRecords.collection, moduleRecords.key],
          targetWhere: sql`${moduleRecords.key} is not null`,
          set: { data: values.data, ts: values.ts },
        }).returning();
      return toRecord<T>(row);
    },
    async get<T extends object>(collection: string, key: string) {
      const [row] = await db.select().from(moduleRecords).where(and(...filters(moduleId, collection, { key }))).limit(1);
      return row ? toRecord<T>(row) : null;
    },
    async find<T extends object>(collection: string, q: RecordQuery = {}) {
      const rows = await db.select().from(moduleRecords).where(and(...filters(moduleId, collection, q)))
        .orderBy(q.order === 'asc' ? asc(moduleRecords.ts) : desc(moduleRecords.ts)).limit(Math.min(q.limit ?? 1000, 10_000));
      return rows.map((r) => toRecord<T>(r));
    },
    async remove(collection: string, q: RecordQuery & { key?: string }) {
      const rows = await db.delete(moduleRecords).where(and(...filters(moduleId, collection, q))).returning({ id: moduleRecords.id });
      return rows.length;
    },
  };
}

/** An expression index on one field of one collection's records. */
export async function createFieldIndex(db: Db, moduleId: string, collection: string, field: string): Promise<void> {
  checkName('Collection', collection);
  checkName('Field', field);
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(moduleId)) throw new Error(`Bad module id ${moduleId}`);
  const base = `mod_${moduleId.replace(/-/g, '_')}_${collection}_${field.toLowerCase()}`;
  const name = base.length <= 60 ? base : `mod_${crypto.createHash('sha256').update(base).digest('hex').slice(0, 24)}`;
  // Every part is checked above; identifiers cannot carry quotes or SQL.
  await db.execute(sql.raw(
    `CREATE INDEX IF NOT EXISTS "${name}" ON module_records ((data ->> '${field}')) WHERE module_id = '${moduleId}' AND collection = '${collection}'`,
  ));
}
