// Item 54: the plan ahead, the next 14 days as the planner would really go through them. Every maintenance window
// of a ring with members is visited in order, the policy is evaluated at that moment with what the app knows today
// (`evaluateAll(ctx, at)`), and the planner's own decision function (`decidePatchJobs`, the code that makes the jobs)
// says what it would do there. A machine planned in a window counts as patched for the later windows, and one that
// gets a dry run first counts as having had it: that is what the planner does when they succeed, and the page says
// that it assumes so. Beside the windows: scheduled scripts and installs (their own timing code), jobs that wait for
// approval, deadlines that pass, certificates that expire. Nothing here creates a job or changes anything.
import { and, eq, inArray } from 'drizzle-orm';
import type { AppContext } from '../context';
import { jobs, rings, targets } from '../db/schema';
import { evaluateAll, type SubjectPolicy } from './rings';
import { decidePatchJobs } from '../jobs/planner';
import { PATCH } from '../jobs/patch';
import { dueAt, deadlineOf, nextWindowStart, type PendingForPolicy } from '../policy/policy';
import { toPolicy } from './rings';
import { listScheduleViews } from './schedules';
import { formatWall, runsBetween } from '../policy/timing';
import { certificateOverview } from './certificates';
import { errorMessage } from '../lib/log';

const DAY = 86400_000;
export const PLAN_DAYS = 14;

export interface PlanMachine {
  targetId: string;
  name: string;
  updates: number;
  /** Why now: past the deadline, a known exploited vulnerability, or the waiting days passed. */
  why: string;
  knownExploited: string[];
  dryRunFirst: boolean;
  approval: boolean;
  /** A due machine the planner would not make a job for here, and why. */
  skip: string | null;
}

export interface PlanEntry {
  at: string;
  until: string | null;
  kind: 'window' | 'schedule' | 'approval' | 'deadline' | 'certificate';
  title: string;
  /** For a window: the ring's members it would patch, and why. */
  machines?: PlanMachine[];
  /** For a window with nothing to do: the members it would look at. */
  members?: number;
  lines?: string[];
  link: string | null;
  /** A deadline the plan meets with an earlier window. */
  covered?: boolean;
}

export interface PlanAhead {
  from: string;
  to: string;
  timeZone: string;
  entries: PlanEntry[];
  /** What the plan assumes, said on the page. */
  assumptions: string[];
  errors: string[];
}

const fmtDay = (d: Date) => d.toISOString().slice(0, 10);

function why(s: SubjectPolicy, ring: ReturnType<typeof toPolicy>, at: Date): { text: string; kev: string[] } {
  const due = s.evaluation.due;
  const kev = due.filter((u) => u.kev).map((u) => u.name);
  if (s.evaluation.status === 'overdue') {
    const first = s.evaluation.overdue[0];
    return { text: `past its deadline: ${ring.deadlineDays} days after ${first?.name ?? 'an update'} was first seen on ${fmtDay(first?.firstSeenAt ?? at)}`, kev };
  }
  if (ring.fastKev && kev.length && due.every((u) => u.kev || dueAt({ ...u, kev: false } as PendingForPolicy, { ...ring, fastKev: false }) <= at)) {
    const onlyFast = due.some((u) => u.kev && dueAt({ ...u, kev: false } as PendingForPolicy, { ...ring, fastKev: false }) > at);
    if (onlyFast) return { text: `fixes a known exploited vulnerability (${kev.slice(0, 3).join(', ')}): the ring lets it skip the ${ring.delayDays} waiting days`, kev };
  }
  const oldest = due.reduce((a, u) => (u.firstSeenAt < a.firstSeenAt ? u : a), due[0]);
  return {
    text: ring.delayDays === 0
      ? 'the ring patches as soon as updates appear'
      : `the ring's ${ring.delayDays} waiting day${ring.delayDays === 1 ? '' : 's'} have passed (first seen ${fmtDay(oldest.firstSeenAt)})`,
    kev,
  };
}

export async function planAhead(ctx: AppContext, days = PLAN_DAYS): Promise<PlanAhead> {
  const now = ctx.clock.now();
  const end = new Date(now.getTime() + days * DAY);
  const entries: PlanEntry[] = [];
  const errors: string[] = [];
  const tz = ctx.cfg.timeZone;

  // When the plan patches each machine (its first window with a job that does not wait for approval).
  const plannedAt = new Map<string, Date>();
  // ---- maintenance windows, in time order, as the planner would meet them -------------------------------
  try {
    const ringRows = await ctx.db.select().from(rings);
    const today = await evaluateAll(ctx, now);
    const members = new Map<string, SubjectPolicy[]>();
    for (const s of today) if (s.ringId && s.subjectType === 'target' && (s.kind === 'linux' || s.kind === 'windows')) members.set(s.ringId, [...(members.get(s.ringId) ?? []), s]);
    const occurrences: Array<{ ring: (typeof ringRows)[number]; start: Date }> = [];
    for (const r of ringRows) {
      if (!members.get(r.id)?.length) continue;
      let t = now;
      for (let i = 0; i < 60; i++) {
        const start = nextWindowStart(r.window, t);
        if (start.getTime() >= end.getTime()) break;
        occurrences.push({ ring: r, start });
        t = new Date(start.getTime() + r.window.durationMinutes * 60_000 + 60_000);
      }
    }
    occurrences.sort((a, b) => a.start.getTime() - b.start.getTime());
    // What earlier windows of this plan did: a machine patched there is not due again; a dry run counts as done.
    const done = (await ctx.db.select({ targetId: jobs.targetId }).from(jobs).where(and(eq(jobs.type, PATCH), eq(jobs.status, 'succeeded'))));
    const dryRunDone = new Set(done.map((d) => d.targetId));
    const patched = new Set<string>();
    for (const o of occurrences) {
      const at = o.start.getTime() < now.getTime() ? now : o.start;
      const ring = toPolicy(o.ring);
      const subjects = (await evaluateAll(ctx, at)).filter((s) => s.ringId === o.ring.id && !patched.has(s.id));
      // The first window may be open now: its active jobs are real; later windows assume those ran.
      const decisions = await decidePatchJobs(ctx, at, { subjects, dryRunDone, ignoreActive: at.getTime() > now.getTime() + 60_000 });
      const machines: PlanMachine[] = decisions.map((d) => {
        const w = why(d.subject, ring, at);
        return {
          targetId: d.subject.id, name: d.subject.name, updates: d.subject.evaluation.due.length, why: w.text, knownExploited: w.kev,
          dryRunFirst: d.dryRun, approval: d.approval || (d.dryRun && o.ring.mode === 'approve'), skip: d.skip,
        };
      });
      for (const d of decisions) {
        if (d.skip) continue;
        dryRunDone.add(d.subject.id);
        // An approval ring's job waits for the owner: the machine is not patched until then, so it stays due.
        if (!(o.ring.mode === 'approve')) {
          patched.add(d.subject.id);
          if (!plannedAt.has(d.subject.id)) plannedAt.set(d.subject.id, o.start);
        }
      }
      const until = new Date(o.start.getTime() + o.ring.window.durationMinutes * 60_000);
      entries.push({
        at: o.start.toISOString(), until: until.toISOString(), kind: 'window',
        title: `Ring ${o.ring.name}: maintenance window`, machines, members: (members.get(o.ring.id) ?? []).length,
        link: '/rings',
      });
    }
  } catch (err) {
    errors.push(`windows: ${errorMessage(err)}`);
  }

  // ---- jobs waiting for approval ---------------------------------------------------------------------------
  try {
    const waiting = await ctx.db.select({ id: jobs.id, targetId: jobs.targetId, subject: jobs.subject, createdAt: jobs.createdAt, name: targets.name })
      .from(jobs).leftJoin(targets, eq(targets.id, jobs.targetId)).where(eq(jobs.status, 'awaiting_approval'));
    for (const j of waiting) {
      entries.push({
        at: now.toISOString(), until: null, kind: 'approval',
        title: `${j.subject ? `${j.subject} on ` : ''}${j.name ?? 'a machine'} waits for your approval`,
        lines: [`Waiting since ${j.createdAt.toISOString()}; once approved it runs in the next window of its ring (or now, if you choose).`],
        link: `/jobs/${j.id}`,
      });
    }
  } catch (err) {
    errors.push(`approvals: ${errorMessage(err)}`);
  }

  // ---- scheduled scripts and installs, by their own timing ---------------------------------------------
  try {
    const views = (await listScheduleViews(ctx)).filter((s) => s.enabled && !s.finished);
    const ids = [...new Set(views.flatMap((s) => s.confirmedTargetIds))];
    const names = new Map((ids.length ? await ctx.db.select({ id: targets.id, name: targets.name }).from(targets).where(inArray(targets.id, ids)) : []).map((t) => [t.id, t.name]));
    for (const s of views) {
      const on = s.confirmedTargetIds.map((id) => names.get(id)).filter(Boolean).join(', ') || s.targetingLabel;
      if (s.timing.kind === 'window') {
        entries.push({ at: now.toISOString(), until: null, kind: 'schedule', title: `${s.name}: ${s.whatLabel}`, lines: [`In each machine's next maintenance window (${on})`], link: `/schedules/${s.id}` });
        continue;
      }
      const runs = s.timing.kind === 'manual' ? [] : runsBetween(s.timing, now, end, tz, 30);
      for (const r of runs) entries.push({ at: r.toISOString(), until: null, kind: 'schedule', title: `${s.name}: ${s.whatLabel}`, lines: [`On ${on}`], link: `/schedules/${s.id}` });
    }
  } catch (err) {
    errors.push(`schedules: ${errorMessage(err)}`);
  }

  // ---- deadlines that pass, per machine (its earliest) ---------------------------------------------------
  try {
    const ringRows = await ctx.db.select().from(rings);
    for (const s of await evaluateAll(ctx, now)) {
      if (s.subjectType !== 'target' || !s.ringId) continue;
      const r = ringRows.find((x) => x.id === s.ringId);
      if (!r) continue;
      const pending = [...s.evaluation.due, ...s.evaluation.waiting];
      const upcoming = pending.map((u) => deadlineOf(u, toPolicy(r))).filter((d) => d.getTime() > now.getTime() && d.getTime() < end.getTime());
      if (!upcoming.length) continue;
      const first = new Date(Math.min(...upcoming.map((d) => d.getTime())));
      const n = pending.filter((u) => deadlineOf(u, toPolicy(r)).getTime() === first.getTime()).length;
      // A machine the plan patches before its deadline: said, so the deadline does not read as a warning it is not.
      const p = plannedAt.get(s.id);
      const covered = p && p.getTime() < first.getTime();
      entries.push({
        at: first.toISOString(), until: null, kind: 'deadline', title: `${s.name}: the deadline of ${n} update${n === 1 ? '' : 's'} passes`,
        lines: [`Ring ${r.name}: ${r.deadlineDays} days after first seen.${covered ? ` The plan patches it before then (the window of ${formatWall(p, tz)}); if that succeeds, the deadline is met.` : ''}`],
        link: `/machines/${s.id}`, covered: !!covered,
      });
    }
  } catch (err) {
    errors.push(`deadlines: ${errorMessage(err)}`);
  }

  // ---- certificates that expire ----------------------------------------------------------------------------
  try {
    for (const c of (await certificateOverview(ctx)).certificates) {
      if (!c.cert) continue;
      const na = new Date(c.cert.notAfter);
      if (na.getTime() > end.getTime()) continue;
      entries.push({
        at: (na.getTime() < now.getTime() ? now : na).toISOString(), until: null, kind: 'certificate',
        title: na.getTime() < now.getTime() ? `${c.name}: the certificate has expired` : `${c.name}: the certificate expires`,
        lines: [`${c.sourceLabel}, valid until ${na.toISOString()}`], link: '/settings#certificates',
      });
    }
  } catch (err) {
    errors.push(`certificates: ${errorMessage(err)}`);
  }

  entries.sort((a, b) => a.at.localeCompare(b.at) || order(a.kind) - order(b.kind));
  return {
    from: now.toISOString(), to: end.toISOString(), timeZone: tz, entries, errors,
    assumptions: [
      'What the app knows now: updates that appear later are not in it, and none that is pending now disappears before its window.',
      'A machine patched in a window counts as patched in the later windows; a dry run counts as passed (the planner patches in the same window after it).',
      'A job that waits for approval stays waiting until you approve it.',
    ],
  };
}

const order = (k: PlanEntry['kind']) => ['approval', 'window', 'schedule', 'deadline', 'certificate'].indexOf(k);
