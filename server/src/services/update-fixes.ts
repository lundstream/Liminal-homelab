// Item 47 (D-209): what the pending updates fix, as a module reported it from an official source
// (Debian's security tracker, Ubuntu's notices, Microsoft's update guide), with CISA's known
// exploited ones marked. Shown on the machine, the overview, the Findings page and the Status page.
// Every statement says its source and when that source was fetched; nothing here ever says that a
// machine is free of vulnerabilities, only what is known to be fixed by what waits.
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { AppContext } from '../context';
import { pendingUpdates, targets, updateFixes } from '../db/schema';
import { addStatusReasons, type StatusReason } from './machine-status';

export interface UpdateFix {
  pendingUpdateId: string;
  cves: string[];
  kev: string[];
  source: string;
  fetchedAt: string;
}

/** The fixes of one machine's open pending updates, by pending update id. */
export async function fixesForTarget(ctx: AppContext, targetId: string): Promise<Map<string, UpdateFix>> {
  const rows = await ctx.db.select({ f: updateFixes }).from(updateFixes)
    .innerJoin(pendingUpdates, eq(pendingUpdates.id, updateFixes.pendingUpdateId))
    .where(and(eq(pendingUpdates.targetId, targetId), isNull(pendingUpdates.resolvedAt)));
  return new Map(rows.map(({ f }) => [f.pendingUpdateId, { pendingUpdateId: f.pendingUpdateId, cves: f.cves, kev: f.kev, source: f.source, fetchedAt: f.fetchedAt.toISOString() }]));
}

export interface MachineFixes {
  targetId: string;
  targetName: string;
  /** Pending updates with at least one CVE a source says they fix. */
  updates: Array<{ pendingUpdateId: string; name: string; newVersion: string; held: boolean; cves: string[]; kev: string[]; source: string; fetchedAt: string }>;
  cves: number;
  kev: string[];
  sources: string[];
  /** The oldest fetch among them: what is known is at least this fresh. */
  fetchedAt: string;
}

/** Every machine with a pending update that fixes a known CVE, the known exploited first. */
export async function machineFixes(ctx: AppContext): Promise<MachineFixes[]> {
  const rows = await ctx.db.select({ f: updateFixes, u: pendingUpdates, t: { id: targets.id, name: targets.name } }).from(updateFixes)
    .innerJoin(pendingUpdates, eq(pendingUpdates.id, updateFixes.pendingUpdateId))
    .innerJoin(targets, eq(targets.id, pendingUpdates.targetId))
    .where(isNull(pendingUpdates.resolvedAt));
  const by = new Map<string, MachineFixes>();
  for (const { f, u, t } of rows) {
    if (!f.cves.length) continue;
    const m = by.get(t.id) ?? { targetId: t.id, targetName: t.name, updates: [], cves: 0, kev: [], sources: [], fetchedAt: f.fetchedAt.toISOString() };
    m.updates.push({ pendingUpdateId: u.id, name: u.subject ? `${u.name} (${u.subject})` : u.name, newVersion: u.newVersion, held: !!u.heldAt, cves: f.cves, kev: f.kev, source: f.source, fetchedAt: f.fetchedAt.toISOString() });
    if (!m.sources.includes(f.source)) m.sources.push(f.source);
    if (f.fetchedAt.toISOString() < m.fetchedAt) m.fetchedAt = f.fetchedAt.toISOString();
    by.set(t.id, m);
  }
  const out = [...by.values()];
  for (const m of out) {
    m.updates.sort((a, b) => b.kev.length - a.kev.length || b.cves.length - a.cves.length || a.name.localeCompare(b.name));
    m.cves = new Set(m.updates.flatMap((x) => x.cves)).size;
    m.kev = [...new Set(m.updates.flatMap((x) => x.kev))].sort();
  }
  return out.sort((a, b) => b.kev.length - a.kev.length || b.cves - a.cves || a.targetName.localeCompare(b.targetName));
}

/** The machines that have a known exploited vulnerability waiting in a pending update. */
export async function kevWaiting(ctx: AppContext): Promise<MachineFixes[]> {
  return (await machineFixes(ctx)).filter((m) => m.kev.length);
}

/** "CVE-1, CVE-2 and 3 more" */
export function someCves(list: string[], max = 3): string {
  return list.length <= max ? list.join(', ') : `${list.slice(0, max).join(', ')} and ${list.length - max} more`;
}

/** The Status page: a machine with a known exploited vulnerability waiting needs a look. */
addStatusReasons(async (ctx) => {
  const out = new Map<string, StatusReason[]>();
  for (const m of await kevWaiting(ctx)) {
    const names = m.updates.filter((u) => u.kev.length).map((u) => u.name);
    out.set(m.targetId, [{
      state: 'attention', label: 'Exploited CVE waiting',
      short: `A pending update fixes ${m.kev.length === 1 ? 'a vulnerability' : `${m.kev.length} vulnerabilities`} known to be exploited`,
      text: `A pending update fixes ${someCves(m.kev)}, known to be exploited (CISA): ${someCves(names, 2)}. Source: ${m.sources.join(', ')}`,
      at: m.fetchedAt, when: 'fetched', jobId: null,
    }]);
  }
  return out;
});

/** Pending updates of some machines, with what each fixes (for the targets' update lists). */
export async function fixesForUpdates(ctx: AppContext, ids: string[]): Promise<Map<string, UpdateFix>> {
  if (!ids.length) return new Map();
  const rows = await ctx.db.select().from(updateFixes).where(inArray(updateFixes.pendingUpdateId, ids));
  return new Map(rows.map((f) => [f.pendingUpdateId, { pendingUpdateId: f.pendingUpdateId, cves: f.cves, kev: f.kev, source: f.source, fetchedAt: f.fetchedAt.toISOString() }]));
}
