// The overview's activity strip (item 22): what happened in the last days, from data
// that already exists (jobs, held versions, findings, approval events). One mark per
// job; held versions per job that held them; new findings counted per day and
// target; each mark links to its job or its findings.
import { and, eq, gte, inArray, isNotNull, like, lte, or } from 'drizzle-orm';
import type { AppContext } from '../context';
import { events, findings, jobs, pendingUpdates, targets } from '../db/schema';

export type ActivityKind = 'patched' | 'ran' | 'installed' | 'rolled_back' | 'failed' | 'held' | 'findings' | 'approval';

export interface ActivityMark {
  key: string;
  kind: ActivityKind;
  at: string;
  /** The whole sentence: the mark's tooltip and its accessible name. */
  label: string;
  /** Where it leads: a job, or the findings. */
  link: string;
  /** For findings: how many. */
  count?: number;
  severity?: string;
}

export interface ActivityDay {
  /** Local date in server time (the same clock as maintenance windows), YYYY-MM-DD. */
  day: string;
  marks: ActivityMark[];
}

export interface Activity {
  from: string;
  to: string;
  days: ActivityDay[];
  totals: Record<ActivityKind, number>;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };
const ORDER: Record<ActivityKind, number> = { rolled_back: 0, failed: 1, held: 2, approval: 3, findings: 4, patched: 5, installed: 6, ran: 7 };
/** Scripts (core) and the software module's installs (item 16.5). */
const isScript = (type: string) => type === 'script';
const isInstall = (type: string) => type.startsWith('software.');

export async function activity(ctx: AppContext, days = 14): Promise<Activity> {
  const now = ctx.clock.now();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  const names = new Map((await ctx.db.select({ id: targets.id, name: targets.name }).from(targets)).map((t) => [t.id, t.name]));
  const who = (targetId: string, subject?: string | null) => `${subject ? `${subject} on ` : ''}${names.get(targetId) ?? 'a removed target'}`;
  const marks: ActivityMark[] = [];

  // Patch, container, script and install jobs that ended in the window (dry runs and "nothing to do" are not activity).
  const finished = await ctx.db.select().from(jobs).where(and(
    or(inArray(jobs.type, ['patch', 'container_update', 'script']), like(jobs.type, 'software.%')), eq(jobs.dryRun, false),
    inArray(jobs.status, ['succeeded', 'rolled_back', 'failed', 'stopped']), gte(jobs.finishedAt, start), lte(jobs.finishedAt, now),
  ));
  for (const j of finished) {
    const m = (j.memo ?? {}) as Record<string, unknown>;
    if (j.status === 'succeeded' && (m.nothingToDo || m.unchanged || m.heldBack)) continue;
    const ok: ActivityKind = isScript(j.type) ? 'ran' : isInstall(j.type) ? 'installed' : 'patched';
    const kind: ActivityKind = j.status === 'succeeded' ? ok : j.status === 'rolled_back' ? 'rolled_back' : 'failed';
    // What ran, for scripts and installs: "script clean-tmp v3", "install of htop".
    const what = isScript(j.type) || isInstall(j.type) ? ` ${String(j.params.label ?? '')}`.trimEnd() : '';
    const verb = kind === 'patched' ? 'Patched' : kind === 'ran' ? 'Ran' : kind === 'installed' ? (j.params.op === 'uninstall' ? 'Removed' : 'Installed')
      : kind === 'rolled_back' ? 'Rolled back' : j.status === 'stopped' ? 'Stopped' : 'Failed';
    const subject = kind === 'installed' ? `${String(j.params.name ?? '')} on ${who(j.targetId, j.subject)}` : `${what ? `${what.trim()} on ` : ''}${who(j.targetId, j.subject)}`;
    marks.push({ key: `job:${j.id}`, kind, at: j.finishedAt!.toISOString(), label: `${verb}: ${subject}. ${j.summary ?? ''}`.trim(), link: `/jobs/${j.id}` });
  }

  // Versions held back after a rollback, one mark per job that held them.
  const held = await ctx.db.select({ id: pendingUpdates.id, name: pendingUpdates.name, subject: pendingUpdates.subject, targetId: pendingUpdates.targetId, heldAt: pendingUpdates.heldAt, jobId: pendingUpdates.heldByJobId })
    .from(pendingUpdates).where(and(isNotNull(pendingUpdates.heldAt), gte(pendingUpdates.heldAt, start), lte(pendingUpdates.heldAt, now)));
  const heldBy = new Map<string, typeof held>();
  for (const h of held) heldBy.set(h.jobId ?? h.id, [...(heldBy.get(h.jobId ?? h.id) ?? []), h]);
  for (const [key, list] of heldBy) {
    const h = list[0];
    const what = h.subject ? 'its image' : list.length === 1 ? h.name : `${list.length} versions`;
    marks.push({
      key: `held:${key}`, kind: 'held', at: h.heldAt!.toISOString(), count: list.length,
      label: `Held back: ${what} on ${who(h.targetId, h.subject)}, not tried again until you offer it again`,
      link: h.jobId ? `/jobs/${h.jobId}` : '/findings',
    });
  }

  // New findings, counted per day, target and subject.
  const found = await ctx.db.select({ id: findings.id, targetId: findings.targetId, subject: findings.subject, severity: findings.severity, firstSeenAt: findings.firstSeenAt, resolvedAt: findings.resolvedAt, title: findings.title, source: findings.source })
    .from(findings).where(and(gte(findings.firstSeenAt, start), lte(findings.firstSeenAt, now)));
  const groups = new Map<string, typeof found>();
  for (const f of found) {
    const k = `${dayKey(f.firstSeenAt)}|${f.targetId}|${f.subject}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  for (const [k, list] of groups) {
    const worst = list.reduce((a, b) => ((RANK[b.severity] ?? 0) > (RANK[a.severity] ?? 0) ? b : a));
    const allResolved = list.every((f) => f.resolvedAt);
    const one = list.length === 1;
    marks.push({
      key: `findings:${k}`, kind: 'findings', at: list.map((f) => f.firstSeenAt).sort((a, b) => b.getTime() - a.getTime())[0].toISOString(),
      count: list.length, severity: worst.severity,
      label: `${one ? `New finding: ${worst.title || 'one finding'}` : `${list.length} new findings, worst ${worst.severity.toLowerCase()}`} on ${who(worst.targetId, worst.subject)}${allResolved ? ' (since resolved)' : ''}`,
      link: one ? `/findings?finding=${worst.id}${allResolved ? '&view=resolved' : ''}` : `/findings?group=${encodeURIComponent(`${worst.targetId}|${worst.subject}`)}${allResolved ? '&view=resolved' : ''}`,
    });
  }

  // Approvals: asked for (events), and given (jobs approved in the window).
  const asked = await ctx.db.select().from(events).where(and(eq(events.type, 'approval_needed'), gte(events.createdAt, start), lte(events.createdAt, now)));
  for (const e of asked) {
    marks.push({ key: `approval:${e.id}`, kind: 'approval', at: e.createdAt.toISOString(), label: `Approval asked: ${e.title.replace(/: updates wait for your approval$/, '')}`, link: e.jobId ? `/jobs/${e.jobId}` : '/jobs' });
  }
  const approved = await ctx.db.select().from(jobs).where(and(isNotNull(jobs.approvedAt), gte(jobs.approvedAt, start), lte(jobs.approvedAt, now)));
  for (const j of approved) {
    marks.push({ key: `approved:${j.id}`, kind: 'approval', at: j.approvedAt!.toISOString(), label: `Approved by you: ${who(j.targetId, j.subject)}`, link: `/jobs/${j.id}` });
  }

  const byDay = new Map<string, ActivityMark[]>();
  for (let i = 0; i < days; i++) byDay.set(dayKey(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)), []);
  for (const mk of marks) byDay.get(dayKey(new Date(mk.at)))?.push(mk);
  const totals = { patched: 0, ran: 0, installed: 0, rolled_back: 0, failed: 0, held: 0, findings: 0, approval: 0 } as Record<ActivityKind, number>;
  for (const mk of marks) totals[mk.kind] += mk.kind === 'findings' ? (mk.count ?? 1) : 1;
  return {
    from: start.toISOString(),
    to: now.toISOString(),
    days: [...byDay.entries()].map(([day, list]) => ({ day, marks: list.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || b.at.localeCompare(a.at)) })),
    totals,
  };
}
