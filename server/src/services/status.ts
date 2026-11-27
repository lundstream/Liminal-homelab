// The status-first overview (item 11): one verdict for the whole homelab, either
// "on plan" or the list of things that need the owner, each with where to look.
// Computed from the data every time; nothing here is stored.
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, notInArray } from 'drizzle-orm';
import type { AppContext } from '../context';
import { findings, inventoryItems, jobs, pendingUpdates, safetyNets, targets, targetStates } from '../db/schema';
import { evaluateAll } from './rings';
import { noRingCounts } from './onboarding';
import { unreachableTargets } from './notify';
import { mailReady } from './mail';
import { scheduleAttention } from './schedules';
import { backupAttention } from './backups';
import { kevWaiting, someCves } from './update-fixes';
import { certificateAttention } from './certificates';
import { jobOutcome } from '../jobs/story';

export interface AttentionItem {
  key: string;
  severity: 'critical' | 'warning';
  title: string;
  detail: string;
  link: string;
}

export interface StatusFacts {
  targets: number;
  containers: number;
  /** Subjects (targets and containers in a ring) with nothing pending. */
  upToDate: number;
  /** Subjects whose updates wait for their ring delay. */
  waiting: number;
  /** Subjects whose updates run in the next window. */
  due: number;
  nextWindow: string | null;
  jobsActive: number;
  lastJob: { id: string; status: string; targetName: string | null; finishedAt: string } | null;
  lastCollectedAt: string | null;
  findingsWithFix: number;
}

export interface Status {
  onPlan: boolean;
  items: AttentionItem[];
  facts: StatusFacts;
}

const DAY = 86400_000;
const PATCH_TYPES = ['patch', 'container_update'];
/** Finding sources of the core; anything else came from a module. */
const CORE_SOURCES = ['trivy', 'apt', 'dnf', 'wua'];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (list: string[], max = 4) => list.slice(0, max).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '');
/** The first line of an error, without its trailing full stop, short enough for the verdict. */
const firstLine = (s: string) => (s.split('\n')[0] ?? '').replace(/[.\s]+$/, '').slice(0, 200);

export async function computeStatus(ctx: AppContext): Promise<Status> {
  const now = ctx.clock.now();
  const items: AttentionItem[] = [];

  // Jobs that went wrong in the last week and were not followed by a success. Jobs of a
  // schedule are told per schedule below, with a link to it (item 16.5).
  const recent = (await ctx.db.select({
    id: jobs.id, type: jobs.type, status: jobs.status, dryRun: jobs.dryRun, targetId: jobs.targetId, subject: jobs.subject,
    finishedAt: jobs.finishedAt, summary: jobs.summary, targetName: targets.name, scheduleId: jobs.scheduleId, memo: jobs.memo,
  }).from(jobs).leftJoin(targets, eq(targets.id, jobs.targetId))
    .where(and(isNotNull(jobs.finishedAt), gte(jobs.finishedAt, new Date(now.getTime() - 7 * DAY))))
    // Jobs that finished in the same instant: the later one counts as the last (D-174).
    .orderBy(desc(jobs.finishedAt), desc(jobs.createdAt))).filter((j) => !j.scheduleId);
  const later = (j: (typeof recent)[number]) => recent.some((o) => o.targetId === j.targetId && o.subject === j.subject && o.type === j.type
    && o.status === 'succeeded' && !o.dryRun && o.id !== j.id && o.finishedAt! >= j.finishedAt!);
  const who = (j: (typeof recent)[number]) => `${j.subject ? `${j.subject} on ` : ''}${j.targetName ?? 'a removed machine'}`;
  // Each machine once, with how often (found on the lab in item 45: "lab-linux, lab-linux, lab-linux").
  const each = (list: Array<(typeof recent)[number]>) => {
    const n = new Map<string, number>();
    for (const j of list) n.set(who(j), (n.get(who(j)) ?? 0) + 1);
    return [...n].map(([name, c]) => (c > 1 ? `${name} (${c} times)` : name));
  };
  const rolledBack = recent.filter((j) => j.status === 'rolled_back' && !later(j));
  // Item 60a: the machine's health first. A rollback whose check still fails leaves a machine that is not healthy; one
  // that passed its check again leaves a healthy machine, and that the update was rolled back is said after it.
  const stillBad = rolledBack.filter((j) => jobOutcome(j as never).kind === 'rolled_back_unhealthy');
  const healthyAgain = rolledBack.filter((j) => !stillBad.includes(j));
  if (stillBad.length) {
    items.push({
      key: 'rolled_back_unhealthy', severity: 'critical', link: stillBad.length === 1 ? `/jobs/${stillBad[0].id}` : '/status',
      title: `${plural(each(stillBad).length, 'machine')} not healthy after a rollback`,
      detail: `${names(each(stillBad))}. The safety net was restored, but the health check still fails or the machine does not answer: look at it now.`,
    });
  }
  if (healthyAgain.length) {
    items.push({
      key: 'rolled_back', severity: 'warning', link: healthyAgain.length === 1 ? `/jobs/${healthyAgain[0].id}` : '/jobs',
      title: `${plural(each(healthyAgain).length, 'machine')} healthy again after ${healthyAgain.length === 1 ? 'an update was' : `${healthyAgain.length} updates were`} rolled back this week`,
      detail: `${names(each(healthyAgain))}. The safety net was restored and the health check passed. The versions that were part of the failed run are held back, since which of them made the check fail is not known; newer versions are offered as usual.`,
    });
  }
  const failed = recent.filter((j) => (j.status === 'failed' || j.status === 'stopped') && !later(j));
  if (failed.length) {
    items.push({
      key: 'failed', severity: 'critical', link: failed.length === 1 ? `/jobs/${failed[0].id}` : '/jobs',
      title: `${plural(failed.length, 'job')} failed or stopped this week`,
      detail: failed.slice(0, 3).map((j) => `${who(j)}: ${j.summary ?? j.status}`).join(' · '),
    });
  }

  // Targets that cannot be reached, by connection test or by state collection.
  const all = await ctx.db.select().from(targets);
  const broken = all.filter((t) => ['unreachable', 'auth_failed', 'error', 'untrusted'].includes(t.status));
  const unreachable = (await unreachableTargets(ctx)).filter((u) => !broken.some((b) => b.id === u.id));
  if (broken.length || unreachable.length) {
    const list = [
      ...broken.map((t) => `${t.name} (${t.status === 'untrusted' ? 'identity to confirm' : t.status.replace('_', ' ')})`),
      ...unreachable.map((u) => `${u.name} (no answer since ${u.since.toISOString().slice(0, 16).replace('T', ' ')} UTC)`),
    ];
    items.push({
      key: 'unreachable', severity: 'critical', link: '/status',
      title: `${plural(list.length, 'machine')} cannot be reached`,
      detail: `${names(list)}. Nothing is patched there until it answers.`,
    });
  }

  const waitingApproval = await ctx.db.select({ id: jobs.id, subject: jobs.subject, targetName: targets.name })
    .from(jobs).leftJoin(targets, eq(targets.id, jobs.targetId)).where(and(eq(jobs.status, 'awaiting_approval'), isNull(jobs.scheduleId)));
  if (waitingApproval.length) {
    items.push({
      key: 'approval', severity: 'warning', link: waitingApproval.length === 1 ? `/jobs/${waitingApproval[0].id}` : '/jobs',
      title: `${plural(waitingApproval.length, 'job')} waiting for your approval`,
      detail: names(waitingApproval.map((w) => `${w.subject ? `${w.subject} on ` : ''}${w.targetName ?? ''}`)),
    });
  }

  // Schedules (item 16.5): what failed in its latest run, what waits for approval, missed
  // runs, and schedules that cannot run at all. Each links to its schedule.
  for (const a of await scheduleAttention(ctx)) {
    const s = a.schedule;
    const link = `/schedules/${s.id}`;
    if (a.problem) {
      items.push({ key: `schedule_problem:${s.id}`, severity: 'critical', link, title: `Schedule ${s.name} cannot run`, detail: a.problem });
    }
    if (a.failed.length) {
      items.push({
        key: `schedule_failed:${s.id}`, severity: 'critical', link: a.failed.length === 1 ? `/jobs/${a.failed[0].jobId}` : link,
        title: `Schedule ${s.name}: ${a.failed.length === 1 ? 'it failed' : `failed on ${a.failed.length} machines`} in its last run`,
        detail: a.failed.slice(0, 3).map((f) => `${f.targetName}: ${f.summary ?? f.status}`).join(' · '),
      });
    }
    if (a.waiting) {
      items.push({
        key: `schedule_waiting:${s.id}`, severity: 'warning', link,
        title: `Schedule ${s.name}: ${plural(a.waiting, 'job')} waiting for your approval`,
        detail: a.waitingReasons.slice(0, 2).join(' · '),
      });
    }
    if (a.missed) {
      items.push({ key: `schedule_missed:${s.id}`, severity: 'warning', link, title: `Schedule ${s.name} missed its last run`, detail: `${a.missed}. Run it now from the schedule if it should not wait for the next one.` });
    }
  }

  // Policy: overdue, held, and what is planned.
  const subjects = await evaluateAll(ctx);
  const hostName = new Map(all.map((t) => [t.id, t.name]));
  const label = (s: (typeof subjects)[number]) => (s.subjectType === 'container' ? `${s.name} on ${hostName.get(s.targetId) ?? ''}` : s.name);
  const overdue = subjects.filter((s) => s.evaluation.status === 'overdue');
  if (overdue.length) {
    items.push({
      key: 'overdue', severity: 'warning', link: '/rings',
      title: `${plural(overdue.length, 'machine or container', 'machines or containers')} past the patch deadline`,
      detail: names(overdue.map(label)),
    });
  }
  const held = await ctx.db.select({ name: pendingUpdates.name, subject: pendingUpdates.subject, targetName: targets.name })
    .from(pendingUpdates).innerJoin(targets, eq(targets.id, pendingUpdates.targetId))
    .where(and(isNotNull(pendingUpdates.heldAt), isNull(pendingUpdates.resolvedAt)));
  if (held.length) {
    items.push({
      key: 'held', severity: 'warning', link: '/',
      title: `${plural(held.length, 'update')} held back after a rollback`,
      detail: `${names(held.map((h) => `${h.name} on ${h.subject ? `${h.subject} on ` : ''}${h.targetName}`))}. Newer versions are offered as usual; release a hold under the machine's updates.`,
    });
  }

  // Safety-net snapshots the cleanup could not delete (D-100, D-177): they would pile up on
  // the storage unseen. The job page says why and what to do; the cleanup keeps trying.
  const stuck = await ctx.db.select({ jobId: safetyNets.jobId, ref: safetyNets.ref, vmid: safetyNets.vmid, node: safetyNets.node, guestType: safetyNets.guestType, error: safetyNets.deleteError, targetName: targets.name })
    .from(safetyNets).innerJoin(targets, eq(targets.id, safetyNets.targetId))
    .where(and(isNull(safetyNets.deletedAt), isNotNull(safetyNets.deleteError)));
  if (stuck.length) {
    const first = stuck[0];
    items.push({
      key: 'safety_net_delete', severity: 'warning',
      link: stuck.length === 1 && first.jobId ? `/jobs/${first.jobId}` : '/jobs',
      title: `${plural(stuck.length, 'safety-net snapshot')} could not be deleted`,
      detail: `${names(stuck.map((s) => `${s.ref} of ${s.targetName} (${s.guestType === 'lxc' ? 'container' : 'VM'} ${s.vmid} on ${s.node})`), 2)}: ${firstLine(first.error ?? '')}. `
        + 'The app tries again every 15 minutes; a snapshot you delete in Proxmox yourself counts as deleted.',
    });
  }

  // Guests that would stop at the safety net.
  const unlinked = all.filter((t) => (t.kind === 'linux' || t.kind === 'windows') && !t.excluded && !t.guestItemId);
  if (unlinked.length) {
    items.push({
      key: 'no_safety_net', severity: 'warning', link: '/machines',
      title: `${plural(unlinked.length, 'guest')} without a safety net`,
      detail: `${names(unlinked.map((t) => t.name))} ${unlinked.length === 1 ? 'is' : 'are'} not linked to a Proxmox VM, so a patch job stops before changing anything.`,
    });
  }

  const noRing = await noRingCounts(ctx);
  if (noRing.targets || noRing.containers) {
    const parts = [noRing.targets ? plural(noRing.targets, 'machine') : '', noRing.containers ? plural(noRing.containers, 'container') : ''].filter(Boolean);
    items.push({
      key: 'no_ring', severity: 'warning', link: '/rings',
      title: `${parts.join(' and ')} without a ring`,
      detail: 'Listed and checked, but never patched automatically.',
    });
  }

  // Findings.
  const fixable = await ctx.db.select({ severity: findings.severity }).from(findings)
    .where(and(isNull(findings.resolvedAt), isNull(findings.ackAt), eq(findings.fixAvailable, true)));
  const serious = fixable.filter((f) => f.severity === 'CRITICAL' || f.severity === 'HIGH').length;
  if (serious) {
    items.push({
      key: 'findings', severity: 'warning', link: '/findings',
      title: `${plural(serious, 'critical or high finding', 'critical or high findings')} with a fix`,
      detail: 'Patching fixes most of them; acknowledge the others with a reason.',
    });
  }
  // Findings reported by modules (log analysis) have no "fix"; the high ones still need the owner.
  const moduleHigh = await ctx.db.select({ source: findings.source }).from(findings)
    .where(and(isNull(findings.resolvedAt), isNull(findings.ackAt), notInArray(findings.source, CORE_SOURCES), inArray(findings.severity, ['CRITICAL', 'HIGH'])));
  if (moduleHigh.length) {
    items.push({
      key: 'module_findings', severity: 'warning', link: '/findings',
      title: `${plural(moduleHigh.length, 'high finding', 'high findings')} from ${[...new Set(moduleHigh.map((f) => f.source.replace(/-/g, ' ')))].join(' and ')}`,
      detail: 'Read the explanation and suggested action; acknowledge with a reason what you accept.',
    });
  }
  const reviews = await ctx.db.select({ id: findings.id }).from(findings)
    .where(and(isNull(findings.resolvedAt), isNotNull(findings.ackAt), isNotNull(findings.reviewAt), lte(findings.reviewAt, now)));
  if (reviews.length) {
    items.push({
      key: 'reviews', severity: 'warning', link: '/findings',
      title: `${plural(reviews.length, 'acknowledged finding')} due for review`,
      detail: 'Their review date has passed.',
    });
  }

  // Item 39: guests without a backup newer than the owner's limit, and a backup server that cannot be read.
  for (const b of await backupAttention(ctx)) items.push({ ...b, severity: 'warning', link: '/settings#backups' });
  // Item 50: certificates that expired, have fewer days left than the owner's number, or cannot be read.
  for (const c of await certificateAttention(ctx)) items.push({ ...c, link: '/settings#certificates' });

  // Item 47: machines where a pending update fixes a known exploited vulnerability (CISA), as a
  // source the owner confirmed says; with that source and when it was fetched.
  const kev = await kevWaiting(ctx);
  if (kev.length) {
    items.push({
      key: 'kev_waiting', severity: 'warning', link: '/findings',
      title: `${plural(kev.length, 'machine has', 'machines have')} a known exploited vulnerability waiting`,
      detail: `${names(kev.map((m) => `${m.targetName} (${someCves(m.kev, 2)})`))}: a pending update fixes it. Source: ${[...new Set(kev.flatMap((m) => m.sources))].join(', ')}; CISA's catalogue.`,
    });
  }

  const states = await ctx.db.select({ targetId: targetStates.targetId, state: targetStates.state, collectedAt: targetStates.collectedAt }).from(targetStates);
  const eol = states.filter((s) => s.state?.os?.eol?.isEol).map((s) => hostName.get(s.targetId) ?? '').filter(Boolean);
  if (eol.length) {
    items.push({
      key: 'eol', severity: 'warning', link: '/',
      title: `${plural(eol.length, 'system')} past end of life`,
      detail: `${names(eol)}: no more security updates from the vendor.`,
    });
  }

  // Item 44: the demo sends no mail and its mail settings are switched off, so it does not ask for them.
  if (all.length && !ctx.cfg.demo && !(await mailReady(ctx))) {
    items.push({
      key: 'mail', severity: 'warning', link: '/settings',
      title: 'Mail is not set up',
      detail: 'Rollbacks, stopped jobs and approvals are only shown here until it is.',
    });
  }

  // Facts for the line under the verdict.
  const containers = await ctx.db.select({ id: inventoryItems.id }).from(inventoryItems)
    .where(and(eq(inventoryItems.kind, 'container'), isNull(inventoryItems.vanishedAt)));
  const inRing = subjects.filter((s) => s.ringId && !s.excluded);
  const due = inRing.filter((s) => s.evaluation.status === 'due' || s.evaluation.status === 'overdue');
  const nextWindow = due.map((s) => s.evaluation.nextWindowStart).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  const active = await ctx.db.select({ id: jobs.id }).from(jobs).where(inArray(jobs.status, ['queued', 'running', 'waiting']));
  const last = recent.find((j) => PATCH_TYPES.includes(j.type) && !j.dryRun) ?? null;
  const collected = states.map((s) => s.collectedAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;

  items.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1));
  return {
    onPlan: items.length === 0,
    items,
    facts: {
      targets: all.length,
      containers: containers.length,
      upToDate: inRing.filter((s) => s.evaluation.status === 'up_to_date').length,
      waiting: inRing.filter((s) => s.evaluation.status === 'waiting').length,
      due: due.length,
      nextWindow: nextWindow?.toISOString() ?? null,
      jobsActive: active.length,
      lastJob: last ? { id: last.id, status: last.status, targetName: last.targetName, finishedAt: last.finishedAt!.toISOString() } : null,
      lastCollectedAt: collected?.toISOString() ?? null,
      findingsWithFix: fixable.length,
    },
  };
}
