// Zones (item 17). One zone exists from the start ("Default") and the UI shows
// nothing about zones until a second one is created.
import { asc, eq, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { credentials, targets, zones } from '../db/schema';
import { audit } from '../lib/audit';
import { badRequest, conflict, notFound } from '../http/errors';
import { assertCredentialZone } from './credentials';
import { lockWithoutActiveJob } from './targets';

export type ZoneRow = typeof zones.$inferSelect;

export interface ZoneView extends ZoneRow {
  targets: number;
  credentials: number;
}

export async function defaultZoneId(ctx: Pick<AppContext, 'db'>): Promise<string> {
  const [z] = await ctx.db.select({ id: zones.id }).from(zones).where(eq(zones.isDefault, true)).limit(1);
  if (z) return z.id;
  const [any] = await ctx.db.select({ id: zones.id }).from(zones).orderBy(asc(zones.createdAt)).limit(1);
  if (!any) throw new Error('No zone exists; the zones migration did not run');
  return any.id;
}

export async function listZones(ctx: AppContext): Promise<ZoneView[]> {
  return ctx.db.select({
    id: zones.id, name: zones.name, description: zones.description, tier: zones.tier, executor: zones.executor,
    isDefault: zones.isDefault, createdBy: zones.createdBy, createdAt: zones.createdAt,
    // Qualified by hand: Drizzle renders columns inside a subquery unqualified,
    // which would compare against the inner table's own "id" (decisions D-045).
    targets: sql<number>`(select count(*)::int from "targets" t where t."zone_id" = "zones"."id")`,
    credentials: sql<number>`(select count(*)::int from "credentials" c where c."zone_id" = "zones"."id")`,
  }).from(zones).orderBy(asc(zones.createdAt));
}

export interface ZoneInput {
  name: string;
  description?: string;
  tier?: string | null;
}

function clean(input: Partial<ZoneInput>) {
  const out: Partial<ZoneInput> = {};
  if (input.name !== undefined) {
    out.name = input.name.trim();
    if (!out.name) throw badRequest('Name is required');
  }
  if (input.description !== undefined) out.description = input.description.trim();
  if (input.tier !== undefined) out.tier = input.tier?.trim() || null;
  return out;
}

export async function createZone(ctx: AppContext, userId: string, input: ZoneInput): Promise<ZoneRow> {
  const v = clean(input);
  try {
    // New zones use the core executor; a relay would be assigned here later.
    const [row] = await ctx.db.insert(zones).values({ name: v.name!, description: v.description ?? '', tier: v.tier ?? null, executor: 'core', createdBy: userId }).returning();
    await audit(ctx, { userId, action: 'zone.create', subjectType: 'zone', subjectId: row.id, zoneId: row.id, details: { name: row.name, tier: row.tier } });
    return row;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict(`A zone named "${v.name}" already exists`);
    throw err;
  }
}

export async function updateZone(ctx: AppContext, userId: string, id: string, input: Partial<ZoneInput>): Promise<ZoneRow> {
  const v = clean(input);
  const [row] = await ctx.db.update(zones).set(v).where(eq(zones.id, id)).returning();
  if (!row) throw notFound('Zone not found');
  await audit(ctx, { userId, action: 'zone.update', subjectType: 'zone', subjectId: id, zoneId: id, details: { fields: Object.keys(v) } });
  return row;
}

export async function deleteZone(ctx: AppContext, userId: string, id: string) {
  const all = await listZones(ctx);
  const z = all.find((x) => x.id === id);
  if (!z) throw notFound('Zone not found');
  if (z.isDefault) throw badRequest('The default zone cannot be deleted');
  if (z.targets || z.credentials) throw conflict('Move or delete the targets and credentials in this zone first');
  await ctx.db.delete(zones).where(eq(zones.id, id));
  await audit(ctx, { userId, action: 'zone.delete', subjectType: 'zone', subjectId: id, details: { name: z.name } });
}

/**
 * Moves a target to another zone. Its credential bindings break (credentials
 * never cross zones) unless replacements from the new zone are given, and it
 * must pass a new connection test before anything runs against it.
 */
export async function moveTarget(
  ctx: AppContext,
  userId: string,
  targetId: string,
  input: { zoneId: string; credentialId?: string | null; sshCredentialId?: string | null },
) {
  const [t] = await ctx.db.select().from(targets).where(eq(targets.id, targetId));
  if (!t) throw notFound('Target not found');
  const [z] = await ctx.db.select().from(zones).where(eq(zones.id, input.zoneId));
  if (!z) throw badRequest('Zone not found');
  if (t.zoneId === z.id) return t;
  if (input.credentialId) await assertCredentialZone(ctx, input.credentialId, z.id, 'Credential');
  if (input.sshCredentialId) await assertCredentialZone(ctx, input.sshCredentialId, z.id, 'SSH key');
  // Item 63d: another zone is another executor and other credentials: never under an active job.
  const [row] = await ctx.db.transaction(async (tx) => {
    await lockWithoutActiveJob(tx, targetId, 'move it to another zone');
    return tx.update(targets).set({
      zoneId: z.id,
      credentialId: input.credentialId ?? null,
      sshCredentialId: input.sshCredentialId ?? null,
      status: 'unknown',
      statusMessage: `Moved to zone ${z.name}; test the connection again`,
      lastOkAt: null,
      updatedAt: ctx.clock.now(),
    }).where(eq(targets.id, targetId)).returning();
  });
  await audit(ctx, {
    userId, action: 'target.move_zone', subjectType: 'target', subjectId: targetId, zoneId: z.id,
    details: { from: t.zoneId, to: z.id, credentialReplaced: !!input.credentialId },
  });
  return row;
}
