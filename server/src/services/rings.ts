// Rings and policy (item 6): ring definitions, membership of targets and
// containers, exclusions with a reason, and the policy evaluation of every
// subject. Assigning a ring is what makes a subject eligible for automatic
// patching; a subject without a ring is never patched automatically.
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { inventoryItems, pendingUpdates, rings, targets, updateFixes } from '../db/schema';
import { DEFAULT_RINGS, evaluate, validateWindow, type PolicyEvaluation, type RingPolicy } from '../policy/policy';
import { getState, setState } from './settings';
import { audit } from '../lib/audit';
import { badRequest, conflict, notFound } from '../http/errors';

export type RingRow = typeof rings.$inferSelect;

export async function seedDefaultRings(ctx: Pick<AppContext, 'db' | 'clock'>) {
  if (await getState<boolean>(ctx, 'rings.seeded')) return;
  const existing = await ctx.db.select({ id: rings.id }).from(rings).limit(1);
  if (!existing.length) {
    await ctx.db.insert(rings).values(DEFAULT_RINGS.map((r) => ({
      name: r.name, kind: r.kind, description: r.description, delayDays: r.delayDays, deadlineDays: r.deadlineDays,
      mode: r.mode, window: r.window, sortOrder: r.sortOrder,
    })));
  }
  await setState(ctx, 'rings.seeded', true);
}

export function toPolicy(r: RingRow): RingPolicy {
  return { id: r.id, name: r.name, delayDays: r.delayDays, deadlineDays: r.deadlineDays, mode: r.mode, window: r.window, sortOrder: r.sortOrder, fastKev: r.fastKev };
}

export async function listRings(ctx: AppContext) {
  const all = await ctx.db.select().from(rings).orderBy(asc(rings.sortOrder), asc(rings.name));
  const t = await ctx.db.select({ ringId: targets.ringId }).from(targets);
  const c = await ctx.db.select({ ringId: inventoryItems.ringId }).from(inventoryItems).where(and(eq(inventoryItems.kind, 'container'), isNull(inventoryItems.vanishedAt)));
  return all.map((r) => ({
    ...r,
    targets: t.filter((x) => x.ringId === r.id).length,
    containers: c.filter((x) => x.ringId === r.id).length,
  }));
}

export interface RingInput {
  name: string;
  description?: string;
  delayDays: number;
  deadlineDays: number;
  mode: 'automatic' | 'approve';
  window: { days: number[]; start: string; durationMinutes: number };
  sortOrder?: number;
  zoneId?: string | null;
  /** Item 47: updates that fix a known exploited vulnerability skip the waiting days. */
  fastKev?: boolean;
}

function validateRing(input: Partial<RingInput>) {
  if (input.name !== undefined && !input.name.trim()) throw badRequest('Name is required');
  if (input.delayDays !== undefined && (!Number.isInteger(input.delayDays) || input.delayDays < 0 || input.delayDays > 90)) throw badRequest('Delay must be 0 to 90 days');
  if (input.deadlineDays !== undefined && (!Number.isInteger(input.deadlineDays) || input.deadlineDays < 1 || input.deadlineDays > 365)) throw badRequest('Deadline must be 1 to 365 days');
  if (input.delayDays !== undefined && input.deadlineDays !== undefined && input.deadlineDays < input.delayDays) {
    throw badRequest('The deadline cannot come before the delay has passed');
  }
  if (input.window) {
    const problem = validateWindow(input.window);
    if (problem) throw badRequest(problem);
  }
}

export async function createRing(ctx: AppContext, userId: string, input: RingInput) {
  validateRing(input);
  try {
    const [row] = await ctx.db.insert(rings).values({
      name: input.name.trim(), description: input.description ?? '', delayDays: input.delayDays, deadlineDays: input.deadlineDays,
      mode: input.mode, window: input.window, sortOrder: input.sortOrder ?? 50, zoneId: input.zoneId ?? null, fastKev: input.fastKev ?? false, updatedBy: userId,
    }).returning();
    await audit(ctx, { userId, action: 'ring.create', subjectType: 'ring', subjectId: row.id, details: { name: row.name } });
    return row;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict(`A ring named "${input.name}" already exists`);
    throw err;
  }
}

export async function updateRing(ctx: AppContext, userId: string, id: string, patch: Partial<RingInput>) {
  const [row] = await ctx.db.select().from(rings).where(eq(rings.id, id));
  if (!row) throw notFound('Ring not found');
  validateRing({ ...patch, delayDays: patch.delayDays ?? row.delayDays, deadlineDays: patch.deadlineDays ?? row.deadlineDays });
  const set: Partial<typeof rings.$inferInsert> = { updatedAt: ctx.clock.now(), updatedBy: userId };
  for (const k of ['name', 'description', 'delayDays', 'deadlineDays', 'mode', 'window', 'sortOrder', 'zoneId', 'fastKev'] as const) {
    if (patch[k] !== undefined) (set as Record<string, unknown>)[k] = k === 'name' ? patch.name!.trim() : patch[k];
  }
  const [updated] = await ctx.db.update(rings).set(set).where(eq(rings.id, id)).returning();
  await audit(ctx, { userId, action: 'ring.update', subjectType: 'ring', subjectId: id, details: { fields: Object.keys(patch), mode: updated.mode } });
  return updated;
}

export async function deleteRing(ctx: AppContext, userId: string, id: string) {
  const r = (await listRings(ctx)).find((x) => x.id === id);
  if (!r) throw notFound('Ring not found');
  if (r.targets || r.containers) throw conflict('Move the targets and containers in this ring to another ring first');
  await ctx.db.delete(rings).where(eq(rings.id, id));
  await audit(ctx, { userId, action: 'ring.delete', subjectType: 'ring', subjectId: id, details: { name: r.name } });
}

async function ringForZone(ctx: AppContext, ringId: string | null, zoneId: string) {
  if (!ringId) return null;
  const [r] = await ctx.db.select().from(rings).where(eq(rings.id, ringId));
  if (!r) throw badRequest('Ring not found');
  if (r.zoneId && r.zoneId !== zoneId) throw badRequest(`Ring "${r.name}" belongs to another zone`);
  return r;
}

export async function setTargetRing(ctx: AppContext, userId: string, targetId: string, ringId: string | null) {
  const [t] = await ctx.db.select().from(targets).where(eq(targets.id, targetId));
  if (!t) throw notFound('Target not found');
  if (t.kind === 'docker') throw badRequest('A Docker host has no ring of its own: give its containers rings');
  const r = await ringForZone(ctx, ringId, t.zoneId);
  await ctx.db.update(targets).set({ ringId }).where(eq(targets.id, targetId));
  await audit(ctx, { userId, action: 'target.set_ring', subjectType: 'target', subjectId: targetId, zoneId: t.zoneId, details: { ring: r?.name ?? null } });
}

export async function setTargetExclusion(ctx: AppContext, userId: string, targetId: string, excluded: boolean, reason?: string) {
  const [t] = await ctx.db.select().from(targets).where(eq(targets.id, targetId));
  if (!t) throw notFound('Target not found');
  if (excluded && (reason?.trim().length ?? 0) < 5) throw badRequest('Excluding a target needs a written reason');
  await ctx.db.update(targets).set({
    excluded, excludeReason: excluded ? reason!.trim() : null, excludedBy: excluded ? userId : null, excludedAt: excluded ? ctx.clock.now() : null,
  }).where(eq(targets.id, targetId));
  await audit(ctx, { userId, action: excluded ? 'target.exclude' : 'target.include', subjectType: 'target', subjectId: targetId, zoneId: t.zoneId, details: { reason: reason ?? null } });
}

/** Rings for containers; giving a container a ring also clears its "new" flag. */
export async function setContainerRings(ctx: AppContext, userId: string, itemIds: string[], ringId: string | null) {
  if (!itemIds.length) return;
  const items = await ctx.db.select().from(inventoryItems).where(inArray(inventoryItems.id, itemIds));
  if (items.some((i) => i.kind !== 'container')) throw badRequest('Only containers take a ring here; targets have their own');
  if (items.some((i) => i.data.self)) throw badRequest(`The containers of this app are never updated this way; they have their own update procedure`);
  for (const i of items) {
    const [host] = await ctx.db.select({ zoneId: targets.zoneId }).from(targets).where(eq(targets.id, i.targetId));
    await ringForZone(ctx, ringId, host.zoneId);
  }
  await ctx.db.update(inventoryItems).set({
    ringId, ...(ringId ? { isNew: false, acknowledgedAt: ctx.clock.now(), acknowledgedBy: userId } : {}),
  }).where(inArray(inventoryItems.id, itemIds));
  await audit(ctx, { userId, action: 'container.set_ring', subjectType: 'inventory_item', subjectId: itemIds.join(','), details: { count: itemIds.length, ringId } });
}

export async function setContainerExclusion(ctx: AppContext, userId: string, itemId: string, excluded: boolean, reason?: string) {
  if (excluded && (reason?.trim().length ?? 0) < 5) throw badRequest('Excluding a container needs a written reason');
  const [row] = await ctx.db.update(inventoryItems).set({ excluded, excludeReason: excluded ? reason!.trim() : null }).where(eq(inventoryItems.id, itemId)).returning();
  if (!row) throw notFound('Container not found');
  await audit(ctx, { userId, action: excluded ? 'container.exclude' : 'container.include', subjectType: 'inventory_item', subjectId: itemId, details: { reason: reason ?? null } });
}

// ---------------------------------------------------------------------------
// Policy evaluation of every subject.
// ---------------------------------------------------------------------------
export interface SubjectPolicy {
  subjectType: 'target' | 'container';
  id: string;
  name: string;
  targetId: string;
  kind: string;
  zoneId: string;
  ringId: string | null;
  excluded: boolean;
  excludeReason: string | null;
  isNew: boolean;
  evaluation: PolicyEvaluation;
}

/** Every subject's policy now, or (item 54, the plan ahead) at a later moment with what the app knows today. */
export async function evaluateAll(ctx: AppContext, at?: Date): Promise<SubjectPolicy[]> {
  const now = at ?? ctx.clock.now();
  const ringRows = await ctx.db.select().from(rings);
  const ringById = new Map(ringRows.map((r) => [r.id, toPolicy(r)]));
  const allTargets = await ctx.db.select().from(targets);
  const open = await ctx.db.select().from(pendingUpdates).where(isNull(pendingUpdates.resolvedAt));
  const containers = await ctx.db.select().from(inventoryItems).where(and(eq(inventoryItems.kind, 'container'), isNull(inventoryItems.vanishedAt)));
  const out: SubjectPolicy[] = [];

  // Item 47: the pending updates that fix a known exploited vulnerability (as a module reported).
  const kevIds = new Set((await ctx.db.select({ id: updateFixes.pendingUpdateId }).from(updateFixes)
    .where(sql`jsonb_array_length(${updateFixes.kev}) > 0`)).map((r) => r.id));
  // Held versions (item 18b) are reported but never count as due.
  const split = (rows: typeof open) => ({
    updates: rows.filter((u) => !u.heldAt).map((u) => ({ id: u.id, name: u.name, security: u.security, firstSeenAt: u.firstSeenAt, kev: kevIds.has(u.id) })),
    held: rows.filter((u) => u.heldAt).map((u) => ({ id: u.id, name: u.name, security: u.security, firstSeenAt: u.firstSeenAt })),
  });
  for (const t of allTargets) {
    if (t.kind === 'docker') continue;
    const { updates, held } = split(open.filter((u) => u.targetId === t.id && u.subject === ''));
    out.push({
      subjectType: 'target', id: t.id, name: t.name, targetId: t.id, kind: t.kind, zoneId: t.zoneId, ringId: t.ringId,
      excluded: t.excluded, excludeReason: t.excludeReason, isNew: false,
      evaluation: evaluate({ ring: t.ringId ? ringById.get(t.ringId) ?? null : null, excluded: t.excluded, updates, held, now }),
    });
  }
  for (const c of containers) {
    if (c.data.self) continue;
    const host = allTargets.find((t) => t.id === c.targetId);
    if (!host) continue;
    const { updates, held } = split(open.filter((u) => u.targetId === c.targetId && u.subject === c.name));
    out.push({
      subjectType: 'container', id: c.id, name: c.name, targetId: c.targetId, kind: 'container', zoneId: host.zoneId, ringId: c.ringId,
      excluded: c.excluded, excludeReason: c.excludeReason, isNew: c.isNew,
      evaluation: evaluate({ ring: c.ringId ? ringById.get(c.ringId) ?? null : null, excluded: c.excluded, updates, held, now }),
    });
  }
  return out;
}

/** Marks the exact versions a rolled-back job tried as held (item 18b). */
export async function holdUpdates(ctx: Pick<AppContext, 'db' | 'clock'>, jobId: string, ids: string[]) {
  if (!ids.length) return;
  await ctx.db.update(pendingUpdates).set({ heldAt: ctx.clock.now(), heldByJobId: jobId }).where(and(inArray(pendingUpdates.id, ids), isNull(pendingUpdates.heldAt)));
}

/** The owner releases a hold: the version is offered again by its ring. */
export async function releaseHold(ctx: AppContext, userId: string, pendingUpdateId: string) {
  const [row] = await ctx.db.update(pendingUpdates).set({ heldAt: null, heldByJobId: null }).where(eq(pendingUpdates.id, pendingUpdateId)).returning();
  if (!row) throw notFound('Update not found');
  await audit(ctx, { userId, action: 'update.release_hold', subjectType: 'target', subjectId: row.targetId, details: { name: row.name, version: row.newVersion, subject: row.subject } });
}
