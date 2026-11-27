// Item 49: what is installed where. The state collection reads each machine's installed packages
// (dpkg or rpm on Linux) or programs (the registry's uninstall entries on Windows) in the same
// connection; this keeps the current list per machine and, between two collections, what was added,
// removed or changed, never a full copy per collection. A change counts as the app's when a job of the
// app explains it (a patch, a software install or removal, a rollback); everything else happened
// outside the app. Nothing here touches a machine: it only reads what the collection brought back.
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { installedChanges, installedPackages, installedScans, jobs, jobSteps, pendingUpdates, targets } from '../db/schema';
import type { InstalledList, InstalledPackage, TargetKind } from '../providers/types';
import type { ActionTouch } from '../jobs/action';
import { fixesForUpdates, type UpdateFix } from './update-fixes';

const DAY = 86400_000;
/** Changes older than this are dropped at the next collection of that machine. */
export const CHANGE_HISTORY_DAYS = 400;

export type ChangeKind = 'added' | 'removed' | 'changed';

export interface InstalledChange {
  name: string;
  arch: string;
  change: ChangeKind;
  fromVersion: string | null;
  toVersion: string | null;
  /** Windows: the entry's publisher (used to tell what Windows Update changed). */
  publisher?: string | null;
}

type Entry = Pick<InstalledPackage, 'name' | 'arch' | 'version' | 'publisher'>;

/**
 * The changes from one list to the next, by name and architecture. One version out and one in is a
 * change of version; anything else (rpm keeps several kernels) is versions added and removed. When the
 * new list is incomplete, a name missing from it is not taken as removed.
 */
export function diffInstalled(prev: Entry[], next: Entry[], opts: { truncated?: boolean } = {}): InstalledChange[] {
  const group = (list: Entry[]) => {
    const m = new Map<string, Map<string, Entry>>();
    for (const e of list) {
      const k = `${e.name}\u0000${e.arch}`;
      const g = m.get(k) ?? new Map<string, Entry>();
      g.set(e.version, e);
      m.set(k, g);
    }
    return m;
  };
  const a = group(prev);
  const b = group(next);
  const out: InstalledChange[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const before = a.get(k) ?? new Map<string, Entry>();
    const after = b.get(k);
    if (!after && opts.truncated) continue;
    const now = after ?? new Map<string, Entry>();
    const removed = [...before.keys()].filter((v) => !now.has(v)).sort();
    const added = [...now.keys()].filter((v) => !before.has(v)).sort();
    const [name, arch] = k.split('\u0000');
    if (removed.length === 1 && added.length === 1) {
      const e = now.get(added[0])!;
      out.push({ name, arch, change: 'changed', fromVersion: removed[0], toVersion: added[0], publisher: e.publisher ?? before.get(removed[0])?.publisher ?? null });
      continue;
    }
    for (const v of added) out.push({ name, arch, change: 'added', fromVersion: null, toVersion: v, publisher: now.get(v)?.publisher ?? null });
    for (const v of removed) out.push({ name, arch, change: 'removed', fromVersion: v, toVersion: null, publisher: before.get(v)?.publisher ?? null });
  }
  return out.sort((x, y) => x.name.localeCompare(y.name) || x.arch.localeCompare(y.arch) || x.change.localeCompare(y.change));
}

/** A job of the app that may explain changes on its machine. */
export interface AppJob {
  id: string;
  kind: 'patch' | 'action';
  /** It restored its snapshot or backup: the whole machine went back. */
  rolledBack: boolean;
  /** Patch jobs: the package names its plan listed. */
  planned: string[];
  /** Action jobs: what it installed or removed. */
  touch: ActionTouch | null;
  /** The owner's name for a software package ("7-Zip"), when the job has one. */
  label: string | null;
  /** When it started changing the machine (its apply or rollback step) and when that ended (null: not yet). */
  start: Date;
  end: Date | null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const stripArch = (n: string) => n.replace(/:[a-z0-9-]+$/, '');

/** "Mozilla.Firefox" -> "firefox", "Python.Python.3.12" -> "python": the last segment that is a word. */
export function wingetKey(id: string): string {
  const words = id.split('.').filter((s) => /[a-z]/i.test(s));
  return norm(words[words.length - 1] ?? id);
}

/** "DemoApp-1.2.zip" -> "demoapp" */
export function zipKey(file: string): string {
  return norm(file.replace(/\.zip$/i, '').replace(/[-_ ]?v?\d[\d.]*$/i, ''));
}

/** An uninstall entry is named like the package when one of its keys (three letters or more) is in its name. */
export function namedLike(displayName: string, keys: Array<string | null | undefined>): boolean {
  const n = norm(displayName);
  return keys.some((k) => !!k && k.length >= 3 && n.includes(k));
}

/** Whether a job's time of change overlaps the time between two collections (both ends included). */
export function inWindow(j: Pick<AppJob, 'start' | 'end'>, sinceAt: Date, seenAt: Date): boolean {
  return j.start.getTime() <= seenAt.getTime() && (j.end === null || j.end.getTime() >= sinceAt.getTime());
}

/**
 * Which job of the app explains a change, and why; null when none does (it happened outside the app).
 * The rules, in order (docs/inventory.md):
 * 1. A job that rolled back restored a snapshot or backup: every change in its time is the app's.
 * 2. A Linux patch job installs everything apt or dnf offers, and the app reads the list right before
 *    and right after it: every change in between is the job's. On Windows a patch job installs updates
 *    by KB number, which are not uninstall entries; a change to an entry published by Microsoft in its
 *    time counts as the app's (Windows Update also updates some Microsoft programs).
 * 3. A software install or removal explains a change of the package it named: on Linux the package
 *    itself, plus packages added with an install (dependencies) or removed with a removal; on Windows an
 *    entry named like the winget id or the package; for a zip or script install whose entry is not named
 *    like the package, an entry added or changed (install) or removed (removal) in that time.
 * A plain script is the owner's own code: what it changes counts as outside the app.
 */
export function explainChange(c: InstalledChange, candidates: AppJob[], platform: 'linux' | 'windows'): { jobId: string; why: string } | null {
  const install = c.change !== 'removed';
  const rolledBack = candidates.find((x) => x.rolledBack);
  if (rolledBack) return { jobId: rolledBack.id, why: 'rollback' };
  for (const j of candidates.filter((x) => x.kind === 'patch')) {
    if (platform === 'linux') return { jobId: j.id, why: j.planned.map(stripArch).includes(c.name) ? 'patch' : 'patch (needed by the upgrade)' };
    if (/microsoft/i.test(c.publisher ?? '')) return { jobId: j.id, why: 'patch (Windows Update)' };
  }
  const actions = candidates.filter((x) => x.kind === 'action' && x.touch && x.touch.op !== 'run');
  const verb = (t: ActionTouch) => (t.op === 'install' ? 'install' : 'removal');
  const fits = (t: ActionTouch) => (t.op === 'install' ? install : !install);
  // A named match first, then the weaker rules.
  for (const j of actions) {
    const t = j.touch!;
    if (!fits(t)) continue;
    const what = j.label ?? t.name ?? 'a package';
    if (t.kind === 'package' && t.name && stripArch(t.name) === c.name) return { jobId: j.id, why: `${verb(t)} of ${what}` };
    if (platform === 'windows' && namedLike(c.name, [t.kind === 'winget' && t.name ? wingetKey(t.name) : null, t.kind === 'zip' && t.name ? zipKey(t.name) : null, j.label ? norm(j.label) : null])) {
      return { jobId: j.id, why: `${verb(t)} of ${what}` };
    }
  }
  for (const j of actions) {
    const t = j.touch!;
    if (!fits(t)) continue;
    const what = j.label ?? t.name ?? 'a package';
    // apt or dnf adds what a package needs, and a removal takes what needs it: never a change of version.
    if (t.kind === 'package' && platform === 'linux' && c.change !== 'changed') return { jobId: j.id, why: `${t.op === 'install' ? 'installed' : 'removed'} with ${what}` };
    if (t.kind === 'zip' || t.kind === 'script') return { jobId: j.id, why: `${verb(t)} of ${what} (its entry is not named like it)` };
  }
  return null;
}

/**
 * The app's jobs on a machine that changed it between two collections. `db` is the caller's
 * transaction: asking the pool for a second connection while one is held deadlocks once every
 * connection is such a transaction (found when four collections ran at once).
 */
export async function appJobsBetween(db: Pick<AppContext['db'], 'select'>, targetId: string, sinceAt: Date, seenAt: Date): Promise<AppJob[]> {
  const rows = await db.select().from(jobs).where(and(
    eq(jobs.targetId, targetId), eq(jobs.subject, ''), eq(jobs.dryRun, false), isNotNull(jobs.startedAt), lte(jobs.startedAt, seenAt),
    or(isNull(jobs.finishedAt), gte(jobs.finishedAt, sinceAt)),
  ));
  if (!rows.length) return [];
  const steps = await db.select().from(jobSteps).where(and(inArray(jobSteps.jobId, rows.map((r) => r.id)), inArray(jobSteps.key, ['apply', 'rollback'])));
  const out: AppJob[] = [];
  for (const r of rows) {
    const all = steps.filter((s) => s.jobId === r.id);
    const mine = all.filter((s) => s.startedAt);
    if (!mine.length) continue;
    // Its change has ended once no apply or rollback step can still run (a rollback may follow a health check).
    const ended = !!r.finishedAt || all.every((s) => s.status === 'succeeded' || s.status === 'failed' || s.status === 'skipped');
    const memo = r.memo ?? {};
    let kind: AppJob['kind'] | null = null;
    let touch: ActionTouch | null = null;
    if (r.type === 'patch') kind = 'patch';
    else if (memo.touches && typeof memo.touches === 'object') {
      kind = 'action';
      touch = memo.touches as ActionTouch;
    } else if (/\.package$/.test(r.type)) {
      // A software job from before item 49 kept no `touches`: its parameters say install or removal.
      kind = 'action';
      touch = { kind: 'script', op: r.params.op === 'uninstall' ? 'uninstall' : 'install', name: null, version: null };
    }
    if (!kind) continue;
    const start = new Date(Math.min(...mine.map((s) => s.startedAt!.getTime())));
    const end = !ended || mine.some((s) => !s.finishedAt) ? null : new Date(Math.max(...mine.map((s) => s.finishedAt!.getTime())));
    const plan = (r.plan ?? {}) as { updates?: Array<{ name?: string }> };
    out.push({
      id: r.id, kind, touch, start, end,
      rolledBack: memo.rolledBack === true || r.status === 'rolled_back',
      planned: (plan.updates ?? []).map((u) => String(u.name ?? '')).filter(Boolean),
      label: typeof r.params.name === 'string' && r.params.name ? r.params.name : null,
    });
  }
  return out.filter((j) => inWindow(j, sinceAt, seenAt));
}

const chunks = <T>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

export interface SyncResult {
  baseline: boolean;
  changes: number;
  outside: number;
  error: string | null;
}

/**
 * Stores one machine's installed list from a collection: the first list is the baseline (nothing in
 * it counts as a change); after that, what changed since the last list, each change explained by a job
 * of the app or counted as outside it. A list that could not be read keeps the last one as it was.
 *
 * `now` is when the collection began and `readAt` when its answer came back: the list was read somewhere
 * in between. A job that started before `readAt` may have changed what the list shows, so it may explain
 * a change; a job is settled (never again a candidate) only if its change ended before `now`. Both lean
 * towards the app's own jobs (found by the review in item 51: an install that began a few seconds into an
 * hourly collection was shown as a change outside the app).
 */
export async function syncInstalled(ctx: AppContext, target: { id: string; kind: TargetKind }, list: InstalledList, now: Date, readAt: Date = now): Promise<SyncResult> {
  const row = (p: InstalledPackage) => ({
    targetId: target.id, name: p.name, arch: p.arch ?? '', version: p.version ?? '', source: p.source ?? null, publisher: p.publisher ?? null, installedOn: p.installedOn ?? null, firstSeenAt: now,
  });
  const platform = target.kind === 'windows' ? 'windows' : 'linux';
  // One machine's lists are stored one at a time: a patch job's own collection and the hourly one can
  // overlap, and each must see what the other stored, or a change would be counted twice.
  return ctx.db.transaction(async (tx): Promise<SyncResult> => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`installed:${target.id}`}))`);
    const [scan] = await tx.select().from(installedScans).where(eq(installedScans.targetId, target.id));
    // A reading older than the one stored (it finished later) says nothing new.
    if (scan && scan.collectedAt.getTime() > now.getTime()) return { baseline: false, changes: 0, outside: 0, error: null };
    let error = list.error;
    // An empty list after a full one is a failure to read, never "everything was removed".
    if (!error && scan && scan.count > 0 && !list.packages.length) error = 'The machine listed nothing installed; the last list is kept';
    if (error) {
      if (scan) await tx.update(installedScans).set({ attemptedAt: now, error }).where(eq(installedScans.targetId, target.id));
      return { baseline: false, changes: 0, outside: 0, error };
    }
    if (!scan) {
      await tx.delete(installedPackages).where(eq(installedPackages.targetId, target.id));
      for (const part of chunks(list.packages, 1000)) await tx.insert(installedPackages).values(part.map(row)).onConflictDoNothing();
      await tx.insert(installedScans).values({
        targetId: target.id, source: list.source, collectedAt: now, previousAt: null, baselineAt: now, count: list.packages.length, truncated: list.truncated, attemptedAt: now, error: null,
      });
      return { baseline: true, changes: 0, outside: 0, error: null };
    }

    const current = await tx.select().from(installedPackages).where(eq(installedPackages.targetId, target.id));
    const changes = diffInstalled(current, list.packages, { truncated: list.truncated });
    // A job whose change had ended when the last list was read was seen through by it: never again.
    const settled = new Set(scan.settledJobIds ?? []);
    const all = await appJobsBetween(tx, target.id, scan.collectedAt, readAt);
    const candidates = changes.length ? all.filter((j) => !settled.has(j.id)) : [];
    const settledNow = all.filter((j) => j.end !== null && j.end.getTime() <= now.getTime()).map((j) => j.id);
    const explained = changes.map((c) => ({ c, by: explainChange(c, candidates, platform) }));
    const byKey = new Map(list.packages.map((p) => [`${p.name}\u0000${p.arch}\u0000${p.version}`, p]));
    for (const { c } of explained) {
      if (c.fromVersion !== null) {
        await tx.delete(installedPackages).where(and(eq(installedPackages.targetId, target.id), eq(installedPackages.name, c.name), eq(installedPackages.arch, c.arch), eq(installedPackages.version, c.fromVersion)));
      }
    }
    const added = explained.filter(({ c }) => c.toVersion !== null).map(({ c }) => byKey.get(`${c.name}\u0000${c.arch}\u0000${c.toVersion}`)).filter((p): p is InstalledPackage => !!p);
    for (const part of chunks(added, 1000)) await tx.insert(installedPackages).values(part.map(row)).onConflictDoNothing();
    for (const part of chunks(explained, 1000)) {
      await tx.insert(installedChanges).values(part.map(({ c, by }) => ({
        targetId: target.id, name: c.name, arch: c.arch, change: c.change, fromVersion: c.fromVersion, toVersion: c.toVersion,
        seenAt: now, sinceAt: scan.collectedAt, byApp: !!by, jobId: by?.jobId ?? null, why: by?.why ?? null,
      })));
    }
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(installedPackages).where(eq(installedPackages.targetId, target.id));
    await tx.update(installedScans).set({ source: list.source, collectedAt: now, previousAt: scan.collectedAt, count: n, truncated: list.truncated, attemptedAt: now, error: null, settledJobIds: settledNow })
      .where(eq(installedScans.targetId, target.id));
    await tx.delete(installedChanges).where(and(eq(installedChanges.targetId, target.id), lt(installedChanges.seenAt, new Date(now.getTime() - CHANGE_HISTORY_DAYS * DAY))));
    return { baseline: false, changes: changes.length, outside: explained.filter((e) => !e.by).length, error: null };
  });
}

// ---------------------------------------------------------------------------
// Reading it back (the Installed page)
// ---------------------------------------------------------------------------

/** What each source reads, and what it does not, in the page's words. */
export const SOURCE_NOTES: Record<'dpkg' | 'rpm' | 'registry', string> = {
  dpkg: "dpkg's database (dpkg-query), read only: every package dpkg counts as installed",
  rpm: 'the rpm database (rpm -qa), read only',
  registry: 'the uninstall entries in HKLM (64-bit and 32-bit views), read only; not read: per-user installs of each user (HKCU), Store and MSIX apps, and what winget reports (winget would contact its sources on the internet from the machine)',
};

export interface PendingLink {
  id: string;
  newVersion: string;
  security: boolean;
  severity: string | null;
  held: boolean;
  fixes: UpdateFix | null;
}

/**
 * The open pending update of an installed package on its machine, if one waits: Linux packages only
 * (an apt name may carry ":arch" for a foreign architecture). Windows updates are KB numbers and
 * belong to no single program in the list.
 */
async function pendingFor(ctx: AppContext, entries: Array<{ targetId: string; name: string; arch: string }>): Promise<Map<string, PendingLink>> {
  const out = new Map<string, PendingLink>();
  if (!entries.length) return out;
  const ids = [...new Set(entries.map((e) => e.targetId))];
  const names = [...new Set(entries.flatMap((e) => [e.name, `${e.name}:${e.arch}`]))];
  const rows: Array<typeof pendingUpdates.$inferSelect> = [];
  for (const part of chunks(names, 2000)) {
    rows.push(...await ctx.db.select().from(pendingUpdates).where(and(inArray(pendingUpdates.targetId, ids), eq(pendingUpdates.subject, ''), isNull(pendingUpdates.resolvedAt), inArray(pendingUpdates.name, part))));
  }
  const fixes = await fixesForUpdates(ctx, rows.map((r) => r.id));
  for (const r of rows) {
    const [name, arch] = r.name.includes(':') ? [r.name.slice(0, r.name.lastIndexOf(':')), r.name.slice(r.name.lastIndexOf(':') + 1)] : [r.name, null];
    const link = { id: r.id, newVersion: r.newVersion, security: r.security, severity: r.severity, held: !!r.heldAt, fixes: fixes.get(r.id) ?? null };
    if (arch) out.set(`${r.targetId}\u0000${name}\u0000${arch}`, link);
    else out.set(`${r.targetId}\u0000${name}\u0000*`, link);
  }
  return out;
}

const pendingOf = (m: Map<string, PendingLink>, e: { targetId: string; name: string; arch: string }) =>
  m.get(`${e.targetId}\u0000${e.name}\u0000${e.arch}`) ?? m.get(`${e.targetId}\u0000${e.name}\u0000*`) ?? null;

export interface MachineInventory {
  targetId: string;
  name: string;
  kind: TargetKind;
  source: 'dpkg' | 'rpm' | 'registry' | null;
  count: number;
  collectedAt: string | null;
  previousAt: string | null;
  baselineAt: string | null;
  attemptedAt: string | null;
  truncated: boolean;
  error: string | null;
  /** Changes in its last collection: all, and those outside the app. */
  lastChanges: number;
  lastOutside: number;
  /** Changes outside the app in the last 7 days. */
  outsideWeek: number;
  /** Why there is no list, when there is none. */
  none: string | null;
}

export async function installedOverview(ctx: AppContext) {
  const now = ctx.clock.now();
  const all = await ctx.db.select({ id: targets.id, name: targets.name, kind: targets.kind, sshCredentialId: targets.sshCredentialId, lastOkAt: targets.lastOkAt }).from(targets).orderBy(asc(targets.name));
  const scans = new Map((await ctx.db.select().from(installedScans)).map((s) => [s.targetId, s]));
  const last = await ctx.db.select({ targetId: installedChanges.targetId, byApp: installedChanges.byApp, n: sql<number>`count(*)::int` })
    .from(installedChanges).innerJoin(installedScans, and(eq(installedScans.targetId, installedChanges.targetId), eq(installedScans.collectedAt, installedChanges.seenAt)))
    .groupBy(installedChanges.targetId, installedChanges.byApp);
  const week = await ctx.db.select({ targetId: installedChanges.targetId, n: sql<number>`count(*)::int` }).from(installedChanges)
    .where(and(eq(installedChanges.byApp, false), gte(installedChanges.seenAt, new Date(now.getTime() - 7 * DAY)))).groupBy(installedChanges.targetId);
  const machines: MachineInventory[] = all.map((t) => {
    const s = scans.get(t.id);
    const mine = last.filter((l) => l.targetId === t.id);
    const none = s ? null
      : t.kind === 'docker' ? 'A Docker host: its containers are on its page under Machines; add the machine itself as a Linux machine for its packages'
      : t.kind === 'proxmox' && !t.sshCredentialId ? 'Inventory only: reading its packages would need an SSH key for the node'
      : !t.lastOkAt ? 'Not read yet: the connection test has not passed'
      : 'Not read yet: it is read with the next state collection';
    return {
      targetId: t.id, name: t.name, kind: t.kind, source: s?.source ?? null, count: s?.count ?? 0,
      collectedAt: s?.collectedAt.toISOString() ?? null, previousAt: s?.previousAt?.toISOString() ?? null, baselineAt: s?.baselineAt.toISOString() ?? null,
      attemptedAt: s?.attemptedAt.toISOString() ?? null, truncated: s?.truncated ?? false, error: s?.error ?? null,
      lastChanges: mine.reduce((a, l) => a + l.n, 0), lastOutside: mine.filter((l) => !l.byApp).reduce((a, l) => a + l.n, 0),
      outsideWeek: week.find((w) => w.targetId === t.id)?.n ?? 0, none,
    };
  });
  const [{ entries, names }] = await ctx.db.select({ entries: sql<number>`count(*)::int`, names: sql<number>`count(distinct ${installedPackages.name})::int` }).from(installedPackages);
  return {
    machines,
    totals: {
      machines: machines.filter((m) => m.source).length, entries, names,
      lastOutsideMachines: machines.filter((m) => m.lastOutside > 0).length,
      outsideWeek: machines.reduce((a, m) => a + m.outsideWeek, 0),
    },
    sources: SOURCE_NOTES,
  };
}

export interface InstalledEntry {
  targetId: string;
  targetName: string;
  kind: TargetKind;
  version: string;
  arch: string;
  source: string | null;
  publisher: string | null;
  installedOn: string | null;
  firstSeenAt: string;
  pending: PendingLink | null;
}

export interface NameGroup {
  name: string;
  machines: number;
  /** The distinct versions, each with the machines that have it. */
  versions: Array<{ version: string; machines: string[] }>;
  differs: boolean;
  entries: InstalledEntry[];
}

const likeOf = (q: string) => `%${q.toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c)}%`;

function groupEntries(rows: Array<typeof installedPackages.$inferSelect & { targetName: string; kind: TargetKind }>, pend: Map<string, PendingLink>): NameGroup[] {
  const by = new Map<string, InstalledEntry[]>();
  for (const r of rows) {
    const e: InstalledEntry = {
      targetId: r.targetId, targetName: r.targetName, kind: r.kind, version: r.version, arch: r.arch, source: r.source, publisher: r.publisher, installedOn: r.installedOn,
      firstSeenAt: r.firstSeenAt.toISOString(), pending: pendingOf(pend, r),
    };
    by.set(r.name, [...(by.get(r.name) ?? []), e]);
  }
  return [...by.entries()].map(([name, entries]) => {
    entries.sort((a, b) => a.targetName.localeCompare(b.targetName) || a.version.localeCompare(b.version));
    const versions = new Map<string, Set<string>>();
    for (const e of entries) versions.set(e.version, (versions.get(e.version) ?? new Set()).add(e.targetName));
    // Machines differ when they do not all have the same set of versions (rpm may keep several kernels on each).
    const perMachine = new Map<string, string[]>();
    for (const e of entries) perMachine.set(e.targetId, [...(perMachine.get(e.targetId) ?? []), e.version]);
    const variants = new Set([...perMachine.values()].map((v) => [...new Set(v)].sort().join('\u0000')));
    return {
      name, machines: perMachine.size, entries, differs: perMachine.size > 1 && variants.size > 1,
      versions: [...versions.entries()].map(([version, m]) => ({ version, machines: [...m].sort() })).sort((a, b) => b.machines.length - a.machines.length || a.version.localeCompare(b.version)),
    };
  });
}

async function entriesFor(ctx: AppContext, where: ReturnType<typeof and>, limit: number) {
  return ctx.db.select({ p: installedPackages, targetName: targets.name, kind: targets.kind }).from(installedPackages)
    .innerJoin(targets, eq(targets.id, installedPackages.targetId)).where(where)
    .orderBy(asc(installedPackages.name), asc(targets.name)).limit(limit)
    .then((rows) => rows.map((r) => ({ ...r.p, targetName: r.targetName, kind: r.kind })));
}

/** Where a program or package is installed and in which version: names that contain `q`, best matches first. */
export async function searchInstalled(ctx: AppContext, q: string, limit = 40): Promise<{ groups: NameGroup[]; more: number }> {
  const needle = q.trim();
  if (!needle) return { groups: [], more: 0 };
  const rows = await entriesFor(ctx, and(sql`lower(${installedPackages.name}) like ${likeOf(needle)}`), 5000);
  const lower = needle.toLowerCase();
  const rank = (n: string) => (n.toLowerCase() === lower ? 0 : n.toLowerCase().startsWith(lower) ? 1 : 2);
  const groups = groupEntries(rows, new Map()).sort((a, b) => rank(a.name) - rank(b.name) || b.machines - a.machines || a.name.localeCompare(b.name));
  const shown = groups.slice(0, limit);
  const pend = await pendingFor(ctx, shown.flatMap((g) => g.entries.filter((e) => e.kind !== 'windows').map((e) => ({ targetId: e.targetId, name: g.name, arch: e.arch }))));
  for (const g of shown) for (const e of g.entries) e.pending = e.kind === 'windows' ? null : pendingOf(pend, { targetId: e.targetId, name: g.name, arch: e.arch });
  return { groups: shown, more: groups.length - shown.length };
}

export interface ChangeRow {
  id: number;
  targetId: string;
  targetName: string;
  name: string;
  arch: string;
  change: ChangeKind;
  fromVersion: string | null;
  toVersion: string | null;
  seenAt: string;
  sinceAt: string;
  byApp: boolean;
  jobId: string | null;
  why: string | null;
}

export async function installedChangeList(ctx: AppContext, opts: { outside?: boolean; days?: number; last?: boolean; targetId?: string; name?: string; limit?: number }): Promise<{ changes: ChangeRow[]; total: number }> {
  const now = ctx.clock.now();
  const conds = [];
  if (opts.outside) conds.push(eq(installedChanges.byApp, false));
  if (opts.days) conds.push(gte(installedChanges.seenAt, new Date(now.getTime() - opts.days * DAY)));
  if (opts.targetId) conds.push(eq(installedChanges.targetId, opts.targetId));
  if (opts.name) conds.push(eq(installedChanges.name, opts.name));
  // Qualified by hand: a correlated subquery (D-045).
  if (opts.last) conds.push(sql`installed_changes.seen_at = (select s.collected_at from installed_scans s where s.target_id = installed_changes.target_id)`);
  const where = conds.length ? and(...conds) : undefined;
  const [{ total }] = await ctx.db.select({ total: sql<number>`count(*)::int` }).from(installedChanges).where(where);
  const rows = await ctx.db.select({ c: installedChanges, targetName: targets.name }).from(installedChanges)
    .innerJoin(targets, eq(targets.id, installedChanges.targetId)).where(where)
    .orderBy(desc(installedChanges.seenAt), asc(targets.name), asc(installedChanges.name)).limit(Math.min(opts.limit ?? 500, 2000));
  return {
    total,
    changes: rows.map(({ c, targetName }) => ({
      id: c.id, targetId: c.targetId, targetName, name: c.name, arch: c.arch, change: c.change, fromVersion: c.fromVersion, toVersion: c.toVersion,
      seenAt: c.seenAt.toISOString(), sinceAt: c.sinceAt.toISOString(), byApp: c.byApp, jobId: c.jobId, why: c.why,
    })),
  };
}

/** One name across all machines: versions side by side, the pending update and what it fixes, where it is not, and its changes. */
export async function installedPackageDetail(ctx: AppContext, name: string) {
  const rows = await entriesFor(ctx, and(eq(installedPackages.name, name)), 5000);
  const [group] = groupEntries(rows, new Map());
  if (group) {
    const pend = await pendingFor(ctx, group.entries.filter((e) => e.kind !== 'windows').map((e) => ({ targetId: e.targetId, name, arch: e.arch })));
    for (const e of group.entries) e.pending = e.kind === 'windows' ? null : pendingOf(pend, { targetId: e.targetId, name, arch: e.arch });
  }
  // Machines whose list comes from the same kind of source, where it is not installed.
  const sources = [...new Set(rows.map((r) => r.targetId))];
  const scans = await ctx.db.select({ s: installedScans, targetName: targets.name }).from(installedScans).innerJoin(targets, eq(targets.id, installedScans.targetId));
  const kinds = new Set(scans.filter((x) => sources.includes(x.s.targetId)).map((x) => x.s.source));
  const missing = scans.filter((x) => kinds.has(x.s.source) && !sources.includes(x.s.targetId)).map((x) => ({ targetId: x.s.targetId, targetName: x.targetName })).sort((a, b) => a.targetName.localeCompare(b.targetName));
  const changes = await installedChangeList(ctx, { name, limit: 100 });
  return { name, group: group ?? null, missing, changes: changes.changes };
}

/** Names whose machines do not all have the same version, the most varied first. */
export async function installedDiffering(ctx: AppContext, opts: { q?: string; limit?: number } = {}): Promise<{ groups: NameGroup[]; total: number }> {
  const limit = Math.min(opts.limit ?? 100, 500);
  const filter = opts.q?.trim() ? sql`where lower(name) like ${likeOf(opts.q.trim())}` : sql``;
  const res = await ctx.db.execute(sql`
    with per as (
      select name, target_id, string_agg(distinct version, ' ' order by version) as vs from installed_packages ${filter} group by name, target_id
    )
    select name, count(*)::int as machines, count(distinct vs)::int as variants, count(*) over ()::int as total
    from per group by name having count(*) > 1 and count(distinct vs) > 1
    order by variants desc, machines desc, name limit ${limit}`);
  const list = res.rows as Array<{ name: string; machines: number; variants: number; total: number }>;
  if (!list.length) return { groups: [], total: 0 };
  const rows = await entriesFor(ctx, and(inArray(installedPackages.name, list.map((l) => l.name))), 20_000);
  const groups = groupEntries(rows, new Map());
  const order = new Map(list.map((l, i) => [l.name, i]));
  return { groups: groups.filter((g) => g.differs).sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0)), total: list[0].total };
}

/** One machine's list, with the pending update of each package where one waits. */
export async function machineInstalled(ctx: AppContext, targetId: string, q?: string) {
  const conds = [eq(installedPackages.targetId, targetId)];
  if (q?.trim()) conds.push(sql`lower(${installedPackages.name}) like ${likeOf(q.trim())}`);
  const rows = await entriesFor(ctx, and(...conds), 25_000);
  const pend = rows.length && rows[0].kind !== 'windows' ? await pendingFor(ctx, rows.map((r) => ({ targetId, name: r.name, arch: r.arch }))) : new Map<string, PendingLink>();
  const [scan] = await ctx.db.select().from(installedScans).where(eq(installedScans.targetId, targetId));
  return {
    scan: scan ? { source: scan.source, collectedAt: scan.collectedAt.toISOString(), count: scan.count, truncated: scan.truncated, error: scan.error, baselineAt: scan.baselineAt.toISOString() } : null,
    packages: rows.map((r) => ({ name: r.name, version: r.version, arch: r.arch, source: r.source, publisher: r.publisher, installedOn: r.installedOn, firstSeenAt: r.firstSeenAt.toISOString(), pending: r.kind === 'windows' ? null : pendingOf(pend, { targetId, name: r.name, arch: r.arch }) })),
  };
}
