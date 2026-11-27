// State collection (item 4): asks each target's executor for its state, keeps
// the last good state, and tracks every pending update with the date it was
// first seen. A failed collection never resolves anything.
import { and, eq, isNull, isNotNull, inArray, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { pendingUpdates, targets, targetStates } from '../db/schema';
import type { PendingUpdate, TargetState } from '../providers/types';
import { executorFor, getTargetRow, type TargetRow } from './targets';
import { getSetting } from './settings';
import { errorMessage } from '../lib/log';
import { Semaphore } from '../lib/semaphore';
import { audit } from '../lib/audit';
import { syncHostFindings } from './findings';
import { syncInstalled } from './installed';
import { conflict } from '../http/errors';

export interface CollectResult {
  targetId: string;
  ok: boolean;
  error?: string;
  newUpdates: number;
  resolved: number;
}

const hoursSince = (iso: string | null | undefined, now: Date) =>
  iso ? (now.getTime() - new Date(iso).getTime()) / 3600_000 : Infinity;

/** Records the current set of pending updates; new ones get firstSeenAt, missing ones are resolved. */
export async function syncPendingUpdates(ctx: AppContext, targetId: string, updates: PendingUpdate[], now: Date, subjectOf: (u: PendingUpdate) => string = () => '') {
  return ctx.db.transaction(async (tx) => {
    const open = await tx.select().from(pendingUpdates).where(and(eq(pendingUpdates.targetId, targetId), isNull(pendingUpdates.resolvedAt)));
    const key = (subject: string, name: string, version: string) => `${subject}\u0000${name}\u0000${version}`;
    const openByKey = new Map(open.map((o) => [key(o.subject, o.name, o.newVersion), o]));
    const seen = new Set<string>();
    let added = 0;
    for (const u of updates) {
      const subject = subjectOf(u);
      const version = u.newVersion ?? '';
      const k = key(subject, u.name, version);
      if (seen.has(k)) continue;
      seen.add(k);
      const data = { advisories: u.advisories ?? [], cves: u.cves ?? [], title: u.title ?? null, source: u.source ?? null };
      const existing = openByKey.get(k);
      if (existing) {
        await tx.update(pendingUpdates).set({ lastSeenAt: now, security: u.security, severity: u.severity ?? null, currentVersion: u.currentVersion ?? null, data })
          .where(eq(pendingUpdates.id, existing.id));
      } else {
        // A previously resolved row for the same version comes back (e.g. rolled back): reopen it, keeping firstSeenAt.
        const res = await tx.insert(pendingUpdates).values({
          targetId, subject, name: u.name, newVersion: version, currentVersion: u.currentVersion ?? null,
          security: u.security, severity: u.severity ?? null, data, firstSeenAt: now, lastSeenAt: now,
        }).onConflictDoUpdate({
          target: [pendingUpdates.targetId, pendingUpdates.subject, pendingUpdates.name, pendingUpdates.newVersion],
          set: { resolvedAt: null, lastSeenAt: now, security: u.security, severity: u.severity ?? null, data },
        }).returning({ firstSeenAt: pendingUpdates.firstSeenAt });
        if (res[0] && res[0].firstSeenAt.getTime() === now.getTime()) added++;
      }
    }
    const gone = open.filter((o) => !seen.has(key(o.subject, o.name, o.newVersion)));
    if (gone.length) {
      await tx.update(pendingUpdates).set({ resolvedAt: now }).where(inArray(pendingUpdates.id, gone.map((g) => g.id)));
    }
    return { added, resolved: gone.length };
  });
}

export async function collectTargetState(ctx: AppContext, row: TargetRow, opts: { force?: boolean } = {}): Promise<CollectResult> {
  const now = ctx.clock.now();
  const [prev] = await ctx.db.select().from(targetStates).where(eq(targetStates.targetId, row.id));
  const previous = prev?.state ?? null;
  const refreshHours = await getSetting(ctx, 'state.refreshHours');
  const registryHours = await getSetting(ctx, 'state.registryCheckHours');
  const stateOpts = {
    refreshPackageLists: opts.force || hoursSince(previous?.refreshedAt, now) >= refreshHours,
    checkRegistries: opts.force || hoursSince(previous?.registryCheckedAt, now) >= registryHours,
    previous,
  };

  let state: TargetState;
  let executorId: string | null = null;
  try {
    const { executor, ref } = await executorFor(ctx, row);
    executorId = executor.id;
    state = await executor.getState(ref, stateOpts);
    // Core decides when to refresh, so core's clock stamps it; otherwise keep the last times.
    state.refreshedAt = stateOpts.refreshPackageLists ? now.toISOString() : (previous?.refreshedAt ?? null);
    state.registryCheckedAt = stateOpts.checkRegistries ? now.toISOString() : (previous?.registryCheckedAt ?? null);
  } catch (err) {
    const error = errorMessage(err);
    // The outage starts at the first failed attempt after a success, not at the last success.
    await ctx.db.insert(targetStates).values({ targetId: row.id, attemptedAt: now, ok: false, error, failingSince: now })
      .onConflictDoUpdate({
        target: targetStates.targetId,
        set: { attemptedAt: now, ok: false, error, failingSince: sql`coalesce(${targetStates.failingSince}, ${now.toISOString()}::timestamptz)` },
      });
    return { targetId: row.id, ok: false, error, newUpdates: 0, resolved: 0 };
  }

  // Item 49: the installed list goes to its own tables, with what changed; target_states stays small.
  // It was read somewhere between `now` and this moment (syncInstalled uses both ends).
  const readAt = ctx.clock.now();
  const { installed, ...rest } = state;
  state = rest;
  await ctx.db.insert(targetStates).values({ targetId: row.id, attemptedAt: now, ok: true, error: null, state, collectedAt: now, failingSince: null })
    .onConflictDoUpdate({ target: targetStates.targetId, set: { attemptedAt: now, ok: true, error: null, state, collectedAt: now, failingSince: null } });
  if (installed) {
    try {
      await syncInstalled(ctx, row, installed, now, readAt);
    } catch (err) {
      // The installed list never makes a collection fail: the updates above are what jobs need.
      ctx.log.warn('storing the installed list failed', { err: errorMessage(err), target: row.name });
    }
  }
  // Container updates are keyed by container; host updates by package.
  const sync = await syncPendingUpdates(ctx, row.id, state.pendingUpdates, now, row.kind === 'docker' ? (u) => u.name : () => '');
  // Host findings follow the pending security updates (item 5); image findings come from scans.
  if (row.kind !== 'docker') await syncHostFindings(ctx, row.id, state.packageManager ?? null, now);
  if (sync.added || sync.resolved) {
    await audit(ctx, { userId: null, action: 'state.updates_changed', subjectType: 'target', subjectId: row.id, zoneId: row.zoneId, executor: executorId, details: { new: sync.added, resolved: sync.resolved } });
  }
  return { targetId: row.id, ok: true, newUpdates: sync.added, resolved: sync.resolved };
}

const slots = new Semaphore(4);

/**
 * A Proxmox node without an SSH key is inventory only (the guide's setup): its packages and kernel
 * need SSH, so it has no state to collect, and trying only ever recorded a failure (item 29, D-179).
 */
export const inventoryOnly = (t: Pick<TargetRow, 'kind' | 'sshCredentialId'>) => t.kind === 'proxmox' && !t.sshCredentialId;

export async function collectAllStates(ctx: AppContext): Promise<CollectResult[]> {
  const all = await ctx.db.select().from(targets);
  // A failure stored before D-179 would otherwise stay on such a node for good ("state failed"
  // beside a node set up as the guide says; found on the lab).
  const stale = all.filter(inventoryOnly).map((t) => t.id);
  if (stale.length) await ctx.db.delete(targetStates).where(inArray(targetStates.targetId, stale));
  // Only targets that passed a connection test (lastOkAt) and still have a credential.
  const ready = all.filter((t) => t.lastOkAt && t.credentialId && !inventoryOnly(t));
  return Promise.all(ready.map((t) => slots.run(() => collectTargetState(ctx, t))));
}

export async function collectNow(ctx: AppContext, userId: string, targetId: string) {
  const row = await getTargetRow(ctx, targetId);
  if (inventoryOnly(row)) {
    throw conflict(`${row.name} is inventory only: without an SSH key for the node the app reads its guests through the API and has no package or kernel state to collect. Host patching is not in this version.`);
  }
  const result = await collectTargetState(ctx, row, { force: true });
  await audit(ctx, { userId, action: 'state.collect', subjectType: 'target', subjectId: targetId, zoneId: row.zoneId, details: { ok: result.ok } });
  return result;
}

export interface StateSummary {
  targetId: string;
  attemptedAt: Date;
  ok: boolean;
  error: string | null;
  collectedAt: Date | null;
  state: TargetState | null;
  pending: number;
  security: number;
  oldestPendingSince: Date | null;
}

export async function stateSummaries(ctx: AppContext): Promise<StateSummary[]> {
  const states = await ctx.db.select().from(targetStates);
  const open = await ctx.db.select().from(pendingUpdates).where(isNull(pendingUpdates.resolvedAt));
  return states.map((s) => {
    const mine = open.filter((o) => o.targetId === s.targetId);
    const oldest = mine.reduce<Date | null>((acc, o) => (!acc || o.firstSeenAt < acc ? o.firstSeenAt : acc), null);
    return {
      targetId: s.targetId,
      attemptedAt: s.attemptedAt,
      ok: s.ok,
      error: s.error,
      collectedAt: s.collectedAt,
      state: s.state,
      pending: mine.length,
      security: mine.filter((o) => o.security).length,
      oldestPendingSince: oldest,
    };
  });
}

export async function openUpdates(ctx: AppContext, targetId: string) {
  return ctx.db.select().from(pendingUpdates)
    .where(and(eq(pendingUpdates.targetId, targetId), isNull(pendingUpdates.resolvedAt)))
    .orderBy(pendingUpdates.subject, pendingUpdates.name);
}
