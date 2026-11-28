// Inventory: runs discovery through providers, records what was found, flags new
// and vanished items, links guests to targets, and builds the tree for the UI.
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { AppContext } from '../context';
import { inventoryItems, jobs, targets } from '../db/schema';
import type { DiscoveredItem } from '../providers/types';
import { executorFor, lockWithoutActiveJob, targetsWithActiveJobs, type TargetRow } from './targets';
import { matchGuest, type GuestCandidate, type MatchResult } from './matching';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { Semaphore } from '../lib/semaphore';
import { notFound, badRequest, conflict } from '../http/errors';

export type ItemRow = typeof inventoryItems.$inferSelect;

export interface DiscoverySummary {
  targetId: string;
  ok: boolean;
  seen: number;
  added: string[];
  vanished: string[];
  returned: string[];
  /** New containers that joined the host's ring for new containers (item 18a). */
  autoRinged: string[];
  error?: string;
}

/** Discovers one target and records the result. Never marks items vanished after a failed run. */
export async function discoverTarget(ctx: AppContext, row: TargetRow): Promise<DiscoverySummary> {
  const now = ctx.clock.now();
  let found: DiscoveredItem[];
  let executorId: string | null = null;
  try {
    const { executor, ref } = await executorFor(ctx, row);
    executorId = executor.id;
    found = (await executor.discover(ref)).items;
  } catch (err) {
    const error = errorMessage(err);
    await ctx.db.update(targets).set({ lastDiscoveryError: error }).where(eq(targets.id, row.id));
    return { targetId: row.id, ok: false, seen: 0, added: [], vanished: [], returned: [], autoRinged: [], error };
  }

  const summary: DiscoverySummary = { targetId: row.id, ok: true, seen: found.length, added: [], vanished: [], returned: [], autoRinged: [] };
  await ctx.db.transaction(async (tx) => {
    const existing = await tx.select().from(inventoryItems).where(eq(inventoryItems.targetId, row.id));
    const byKey = new Map(existing.map((e) => [`${e.kind}:${e.externalId}`, e]));
    const nodeIds = new Map<string, string>();
    const seenIds = new Set<string>();

    // Nodes first so guests can point at them.
    const ordered = [...found].sort((a, b) => (a.kind === 'node' ? -1 : 0) - (b.kind === 'node' ? -1 : 0));
    for (const item of ordered) {
      const parentId = item.parentExternalId ? nodeIds.get(item.parentExternalId) ?? null : null;
      const prev = byKey.get(`${item.kind}:${item.externalId}`);
      let id: string;
      if (prev) {
        id = prev.id;
        if (prev.vanishedAt) summary.returned.push(item.name);
        await tx.update(inventoryItems).set({
          name: item.name, data: item.data, parentId, lastSeenAt: now, vanishedAt: null,
        }).where(eq(inventoryItems.id, prev.id));
      } else {
        // Item 18a: a Docker host may name a ring for its new containers (off by default).
        // The container stays flagged new so the owner still sees it arrived.
        const autoRing = item.kind === 'container' && !item.data.self ? row.settings?.newContainerRingId ?? null : null;
        const [ins] = await tx.insert(inventoryItems).values({
          targetId: row.id, kind: item.kind, externalId: item.externalId, name: item.name,
          parentId, data: item.data, firstSeenAt: now, lastSeenAt: now, isNew: true, ringId: autoRing,
        }).returning({ id: inventoryItems.id });
        id = ins.id;
        summary.added.push(item.name);
        if (autoRing) summary.autoRinged.push(item.name);
      }
      seenIds.add(id);
      if (item.kind === 'node') nodeIds.set(item.externalId, id);
    }

    const gone = existing.filter((e) => !seenIds.has(e.id) && !e.vanishedAt);
    if (gone.length) {
      await tx.update(inventoryItems).set({ vanishedAt: now }).where(inArray(inventoryItems.id, gone.map((g) => g.id)));
      summary.vanished.push(...gone.map((g) => g.name));
    }
    await tx.update(targets).set({ lastDiscoveryAt: now, lastDiscoveryError: null }).where(eq(targets.id, row.id));
  });

  if (summary.added.length || summary.vanished.length || summary.returned.length) {
    await audit(ctx, {
      userId: null, action: 'inventory.changed', subjectType: 'target', subjectId: row.id, zoneId: row.zoneId, executor: executorId,
      details: { added: summary.added, vanished: summary.vanished, returned: summary.returned, autoRinged: summary.autoRinged },
    });
  }
  return summary;
}

function guestCandidates(items: ItemRow[]): GuestCandidate[] {
  return items
    .filter((i) => i.kind === 'vm' || i.kind === 'lxc')
    .map((i) => ({
      id: i.id,
      name: i.name,
      hostname: (i.data.hostname as string | null) ?? null,
      ips: (i.data.ips as string[] | undefined) ?? [],
      template: !!i.data.template,
      vanished: !!i.vanishedAt,
    }));
}

function subjectFor(t: TargetRow) {
  return { address: t.address, reportedHostname: (t.facts?.hostname as string | undefined) ?? null };
}

/** Links each non-Proxmox target to its guest, unless the owner set the link by hand. */
export async function matchTargets(ctx: AppContext): Promise<void> {
  const items = await ctx.db.select().from(inventoryItems);
  const guests = guestCandidates(items);
  const all = await ctx.db.select().from(targets);
  // Item 63d: a machine with an active job keeps the guest its safety net was taken of; it is matched again after.
  const busy = await targetsWithActiveJobs(ctx);
  for (const t of all) {
    if (t.kind === 'proxmox' || t.guestLinkManual || busy.has(t.id)) continue;
    const m = matchGuest(subjectFor(t), guests);
    if (m.guestId !== t.guestItemId) {
      await ctx.db.update(targets).set({ guestItemId: m.guestId }).where(eq(targets.id, t.id));
    }
  }
}

const discoverSlots = new Semaphore(4);

export async function discoverAll(ctx: AppContext): Promise<DiscoverySummary[]> {
  const all = await ctx.db.select().from(targets).where(inArray(targets.kind, ['proxmox', 'docker']));
  // Only targets whose identity has been confirmed and that connected at least once.
  const ready = all.filter((t) => t.lastOkAt);
  const results = await Promise.all(ready.map((t) => discoverSlots.run(() => discoverTarget(ctx, t))));
  await matchTargets(ctx);
  return results;
}

/**
 * Discovers a Proxmox node or Docker host right after its first successful connection
 * test, and links the targets, so its guests appear within seconds instead of at the next
 * hourly run (D-153: found on the lab host, where a fresh install listed no guest for up
 * to an hour after the node connected). Runs once per target: after its first discovery,
 * the hourly task and "Discover now" take over. A failed discovery is recorded on the
 * target like any other and does not fail the connection test.
 */
export async function discoverIfNew(ctx: AppContext, id: string): Promise<DiscoverySummary | null> {
  const [row] = await ctx.db.select().from(targets).where(eq(targets.id, id));
  if (!row || (row.kind !== 'proxmox' && row.kind !== 'docker') || !row.lastOkAt || row.lastDiscoveryAt) return null;
  const summary = await discoverSlots.run(() => discoverTarget(ctx, row));
  await matchTargets(ctx);
  return summary;
}

const REDISCOVER_MS = 2 * 60_000;

/**
 * A Linux or Windows target that passed its test but links to no guest may run in a VM made
 * after the last discovery: discover the Proxmox nodes again (each at most every 2 minutes)
 * and link (D-162: on the lab, lab-win was created after the node's discovery, so it stayed
 * unlinked for up to an hour, and the Edit form could not offer its VM either).
 */
export async function discoverForUnlinked(ctx: AppContext, id: string): Promise<boolean> {
  const [row] = await ctx.db.select().from(targets).where(eq(targets.id, id));
  if (!row || (row.kind !== 'linux' && row.kind !== 'windows') || row.guestItemId || row.guestLinkManual) return false;
  const now = ctx.clock.now().getTime();
  const nodes = (await ctx.db.select().from(targets).where(eq(targets.kind, 'proxmox')))
    .filter((t) => t.lastOkAt && (!t.lastDiscoveryAt || now - t.lastDiscoveryAt.getTime() >= REDISCOVER_MS));
  if (!nodes.length) return false;
  await Promise.all(nodes.map((t) => discoverSlots.run(() => discoverTarget(ctx, t))));
  await matchTargets(ctx);
  return true;
}

export async function acknowledgeItem(ctx: AppContext, userId: string, id: string) {
  const [row] = await ctx.db.update(inventoryItems)
    .set({ isNew: false, acknowledgedAt: ctx.clock.now(), acknowledgedBy: userId })
    .where(eq(inventoryItems.id, id)).returning();
  if (!row) throw notFound('Item not found');
  await audit(ctx, { userId, action: 'inventory.acknowledge', subjectType: 'inventory_item', subjectId: id, details: { name: row.name } });
}

export async function forgetItem(ctx: AppContext, userId: string, id: string) {
  const [row] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.id, id));
  if (!row) throw notFound('Item not found');
  if (!row.vanishedAt) throw badRequest('Only vanished items can be removed; this one is still being discovered');
  // Item 63e: a guest whose machine has an active job, or a container with one, stays until the job has ended.
  const machines = await ctx.db.select({ id: targets.id }).from(targets).where(eq(targets.guestItemId, id));
  const busy = await targetsWithActiveJobs(ctx);
  const [cjob] = row.kind === 'container'
    ? await ctx.db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.targetId, row.targetId), eq(jobs.subject, row.name), inArray(jobs.status, ['queued', 'awaiting_approval', 'running', 'waiting']))).limit(1)
    : [];
  if (cjob || machines.some((m) => busy.has(m.id))) throw conflict(`${row.name} has an active job: remove it from the inventory when the job has finished`);
  await ctx.db.delete(inventoryItems).where(eq(inventoryItems.id, id));
  await audit(ctx, { userId, action: 'inventory.forget', subjectType: 'inventory_item', subjectId: id, details: { name: row.name } });
}

export async function linkTargetToGuest(ctx: AppContext, userId: string, targetId: string, guestItemId: string | null) {
  if (guestItemId) {
    const [g] = await ctx.db.select().from(inventoryItems).where(and(eq(inventoryItems.id, guestItemId), inArray(inventoryItems.kind, ['vm', 'lxc'])));
    if (!g) throw badRequest('That is not a known guest');
  }
  // null = back to automatic matching. Item 63d: never under an active job, whose snapshot or backup is of the guest
  // it is linked to now.
  await ctx.db.transaction(async (tx) => {
    await lockWithoutActiveJob(tx, targetId, 'link it to another guest');
    await tx.update(targets).set({ guestItemId, guestLinkManual: guestItemId !== null }).where(eq(targets.id, targetId));
  });
  if (guestItemId === null) await matchTargets(ctx);
  await audit(ctx, { userId, action: 'target.link_guest', subjectType: 'target', subjectId: targetId, details: { guestItemId } });
}

// ---------------------------------------------------------------------------
// The tree: Proxmox target > node > guest > targets in it > their containers.
// ---------------------------------------------------------------------------
export interface TreeTarget {
  target: TargetRow;
  containers: ItemRow[];
}
export interface TreeGuest {
  item: ItemRow;
  targets: TreeTarget[];
}
export interface TreeNode {
  item: ItemRow;
  guests: TreeGuest[];
}
export interface InventoryTree {
  hypervisors: Array<{ target: TargetRow; nodes: TreeNode[] }>;
  /** Targets not linked to any guest, with the reason. */
  standalone: Array<TreeTarget & { match: MatchResult }>;
  counts: { new: number; vanished: number };
}

export async function inventoryTree(ctx: AppContext): Promise<InventoryTree> {
  const items = await ctx.db.select().from(inventoryItems).orderBy(inventoryItems.name);
  const allTargets = await ctx.db.select().from(targets).orderBy(targets.name);
  const containersBy = new Map<string, ItemRow[]>();
  for (const i of items.filter((x) => x.kind === 'container')) {
    containersBy.set(i.targetId, [...(containersBy.get(i.targetId) ?? []), i]);
  }
  const treeTarget = (t: TargetRow): TreeTarget => ({ target: t, containers: containersBy.get(t.id) ?? [] });
  const targetsByGuest = new Map<string, TargetRow[]>();
  for (const t of allTargets) {
    if (t.guestItemId) targetsByGuest.set(t.guestItemId, [...(targetsByGuest.get(t.guestItemId) ?? []), t]);
  }
  const vmidOf = (i: ItemRow) => Number(i.data.vmid ?? 0);

  const hypervisors = allTargets.filter((t) => t.kind === 'proxmox').map((pt) => {
    const mine = items.filter((i) => i.targetId === pt.id);
    const nodes = mine.filter((i) => i.kind === 'node').map((n) => ({
      item: n,
      guests: mine
        .filter((g) => (g.kind === 'vm' || g.kind === 'lxc') && g.parentId === n.id)
        .sort((a, b) => vmidOf(a) - vmidOf(b))
        .map((g) => ({ item: g, targets: (targetsByGuest.get(g.id) ?? []).map(treeTarget) })),
    }));
    return { target: pt, nodes };
  });

  const guests = guestCandidates(items);
  const standalone = allTargets
    .filter((t) => t.kind !== 'proxmox' && !t.guestItemId)
    .map((t) => ({ ...treeTarget(t), match: matchGuest(subjectFor(t), guests) }));

  return {
    hypervisors,
    standalone,
    counts: {
      new: items.filter((i) => i.isNew && !i.vanishedAt).length,
      vanished: items.filter((i) => i.vanishedAt).length,
    },
  };
}

/** Items flagged new that still exist. */
export async function newItems(ctx: AppContext) {
  return ctx.db.select().from(inventoryItems).where(and(eq(inventoryItems.isNew, true), isNull(inventoryItems.vanishedAt)));
}
