// Notifications (item 9). Two kinds of mail:
// - immediate: rollback performed, job stopped without a safety net (or by the
//   domain-controller rule), approval needed, target unreachable for longer than
//   a set time, deadline missed; optionally any failed or stopped job;
// - weekly: what was patched, rolled back, failed; open findings with a fix;
//   acknowledged findings due for review. Short when everything is fine.
// The job engine and the planner write events; this module mails them, so the
// engine never depends on SMTP (D-079).
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte } from 'drizzle-orm';
import type { AppContext } from '../context';
import { events, findings, jobs, pendingUpdates, rings, targets, targetStates } from '../db/schema';
import { emitEvent } from '../jobs/engine';
import { openJobSecrets, redactValues } from '../jobs/secrets';
import { errorMessage } from '../lib/log';
import { BRAND } from '../brand';
import { getSetting, getState, setState } from './settings';
import { evaluateAll } from './rings';
import { noRingCounts } from './onboarding';
import { mailBaseUrl, mailReady, sendMail } from './mail';
import { sentence } from '../lib/sentence';

/** Event types mailed at once, and how a group of them is named in a subject. */
export const IMMEDIATE: Record<string, string> = {
  rollback_performed: 'updates rolled back',
  rollback_failed: 'rollbacks that failed',
  safety_net_failed: 'jobs stopped: no safety net',
  dc_rollback_refused: 'jobs stopped: domain controller rule',
  approval_needed: 'jobs wait for your approval',
  target_unreachable: 'targets unreachable',
  deadline_missed: 'patch deadlines missed',
  // Item 16: a scheduled run that did not happen should reach the owner.
  schedule_missed: 'scheduled runs missed',
  schedule_failed: 'schedules that could not run',
  // Item 50: once per certificate and stage (services/certificates.ts).
  certificate_expiring: 'certificates about to expire',
  certificate_expired: 'certificates expired',
  // Item 54: made only when the owner turned the morning summary on, and only when something happened.
  morning_summary: 'morning summaries',
};
/** Mailed at once only when the owner turns it on; otherwise in the weekly mail. */
export const FAILURES: Record<string, string> = {
  job_failed: 'jobs failed',
  preflight_failed: 'jobs stopped in preflight',
  job_stopped: 'jobs stopped',
};

const MAX_ATTEMPTS = 6;
const DAY = 86400_000;

const when = (d: Date) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(d);
const day = (d: Date) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).format(d);
const indent = (s: string, pad = '  ') => s.split('\n').map((l) => (l ? pad + l : l)).join('\n');

/** One held-back version as the owner reads it: a package version, or a container's short image digest. */
export function heldLine(h: { name: string; version: string | null; subject: string; targetName: string }): string {
  const version = String(h.version ?? '');
  if (h.subject) {
    const digest = version.startsWith('sha256:') ? `image ${version.slice(7, 19)}` : `image ${version}`;
    return `${h.subject} on ${h.targetName}: ${digest}`;
  }
  return `${h.name} ${version} on ${h.targetName}`;
}

// ---------------------------------------------------------------------------
// Detection: conditions that are not job results become events here.
// ---------------------------------------------------------------------------

export interface UnreachableTarget {
  id: string;
  name: string;
  since: Date;
  error: string | null;
}

/** Targets whose state could not be collected for longer than the configured time. */
export async function unreachableTargets(ctx: AppContext): Promise<UnreachableTarget[]> {
  const hours = await getSetting(ctx, 'notify.unreachableHours');
  const now = ctx.clock.now();
  const rows = await ctx.db.select({
    id: targets.id, name: targets.name, lastOkAt: targets.lastOkAt, ok: targetStates.ok, collectedAt: targetStates.collectedAt, error: targetStates.error,
    failingSince: targetStates.failingSince, kind: targets.kind, sshCredentialId: targets.sshCredentialId,
    lastDiscoveryAt: targets.lastDiscoveryAt, lastDiscoveryError: targets.lastDiscoveryError,
  }).from(targets).leftJoin(targetStates, eq(targetStates.targetId, targets.id)).where(isNotNull(targets.lastOkAt));
  const out: UnreachableTarget[] = [];
  for (const r of rows) {
    // A Proxmox node without an SSH key is "inventory only", as the guide sets it up: its state
    // is never collected over SSH, so only its discovery through the API says whether it answers
    // (item 29: on the lab the node's by-design collection error read as an outage and was
    // mailed as "unreachable for more than 4 hours" while its API answered every hour).
    if (r.kind === 'proxmox' && !r.sshCredentialId) {
      if (!r.lastDiscoveryError) continue;
      const since = r.lastDiscoveryAt ?? r.lastOkAt!;
      if (now.getTime() - since.getTime() > hours * 3600_000) out.push({ id: r.id, name: r.name, since, error: r.lastDiscoveryError });
      continue;
    }
    if (r.ok !== false) continue;
    // From the first failure the app saw, so its own downtime is not an outage (item 19).
    const since = r.failingSince ?? r.collectedAt ?? r.lastOkAt!;
    if (now.getTime() - since.getTime() > hours * 3600_000) out.push({ id: r.id, name: r.name, since, error: r.error });
  }
  return out;
}

export async function detectEvents(ctx: AppContext): Promise<void> {
  const hours = await getSetting(ctx, 'notify.unreachableHours');
  for (const t of await unreachableTargets(ctx)) {
    await emitEvent(ctx, {
      type: 'target_unreachable', severity: 'critical', targetId: t.id,
      title: `${t.name}: unreachable for more than ${hours} hours`,
      body: `Nothing could be collected from ${t.name} since ${when(t.since)}. Last error: ${sentence(t.error ?? 'unknown')} ` +
        'Updates, rollbacks and findings for this target wait until it answers again.',
      // One mail per outage: the key changes once the target has answered again.
      dedupeKey: `unreachable:${t.id}:${t.since.toISOString()}`,
    });
  }

  const ringNames = new Map((await ctx.db.select({ id: rings.id, name: rings.name }).from(rings)).map((r) => [r.id, r.name]));
  const hostNames = new Map((await ctx.db.select({ id: targets.id, name: targets.name }).from(targets)).map((r) => [r.id, r.name]));
  for (const s of await evaluateAll(ctx)) {
    const e = s.evaluation;
    if (e.status !== 'overdue' || !e.deadline) continue;
    const label = s.subjectType === 'container' ? `${s.name} on ${hostNames.get(s.targetId) ?? 'its host'}` : s.name;
    const names = e.overdue.slice(0, 10).map((u) => u.name).join(', ') + (e.overdue.length > 10 ? `, and ${e.overdue.length - 10} more` : '');
    const why = e.approvalRequired ? 'Its ring needs your approval before a job runs.'
      : e.nextWindowStart ? `The next maintenance window opens ${when(e.nextWindowStart)}.` : 'No maintenance window has run it yet.';
    await emitEvent(ctx, {
      type: 'deadline_missed', severity: 'warning', targetId: s.targetId,
      title: `${label}: patch deadline missed`,
      body: `${e.overdue.length} update(s) passed their deadline (${when(e.deadline)}) in ring ${ringNames.get(s.ringId ?? '') ?? 'unknown'}: ${names}. ${why}`,
      dedupeKey: `deadline:${s.subjectType}:${s.id}:${e.deadline.toISOString()}`,
    });
  }
}

// ---------------------------------------------------------------------------
// Immediate mail.
// ---------------------------------------------------------------------------

type EventRow = typeof events.$inferSelect;

export function eventText(e: EventRow, base: string): string {
  const lines = [e.title, '', e.body, ''];
  // A module's events ("<module id>.<type>") link to the module's page (item 19).
  const moduleId = /^([a-z0-9-]+)\./.exec(e.type)?.[1];
  if (base && e.jobId) lines.push(`Job: ${base}/jobs/${e.jobId}`);
  else if (base && moduleId) lines.push(`Details: ${base}/m/${moduleId}`);
  else if (base && e.targetId) lines.push(`Targets: ${base}/targets`);
  lines.push(`Time: ${when(e.createdAt)}`);
  return lines.join('\n');
}

function mailFooter(base: string): string {
  return `\n--\n${BRAND.name}${base ? `: ${base}/` : ''}\nMail settings: ${base ? `${base}/settings` : 'Settings, Mail'}`;
}

export function composeEventMail(group: EventRow[], label: string, base: string, opts: { footer?: boolean } = {}): { subject: string; text: string } {
  // Item 42: the same text for ntfy and Discord, without the mail footer (it names the mail settings).
  const footer = (b: string) => (opts.footer === false ? '' : mailFooter(b));
  if (group.length === 1) return { subject: group[0].title, text: eventText(group[0], base) + footer(base) };
  const parts = group.map((e) => `* ${indent(eventText(e, base)).trimStart()}`);
  return { subject: `${group.length} ${label}`, text: `${parts.join('\n\n')}\n${footer(base)}` };
}

export interface SendSummary {
  sent: number;
  failed: number;
  skipped: number;
}

/** Which events go out at once, and under which heading: the same for mail and the other channels (item 42). */
export async function immediateLabel(ctx: Pick<AppContext, 'db'>): Promise<(e: { type: string; mailNow: boolean }) => string | undefined> {
  const failuresToo = await getSetting(ctx, 'notify.immediateJobFailures');
  return (e) => IMMEDIATE[e.type] ?? (failuresToo ? FAILURES[e.type] : undefined) ?? (e.mailNow ? 'notifications from modules' : undefined);
}

/** Mails pending events. Failures are retried with growing delays, then given up and logged. */
export async function sendPendingMail(ctx: AppContext): Promise<SendSummary> {
  const now = ctx.clock.now();
  const pending = await ctx.db.select().from(events).where(isNull(events.notifiedAt)).orderBy(asc(events.createdAt)).limit(500);
  const summary: SendSummary = { sent: 0, failed: 0, skipped: 0 };
  if (!pending.length) return summary;
  const labelOf = await immediateLabel(ctx);

  const notMail = pending.filter((e) => !labelOf(e));
  if (notMail.length) {
    await ctx.db.update(events).set({ notifiedAt: now, mailStatus: 'not_mailed' }).where(inArray(events.id, notMail.map((e) => e.id)));
  }
  const mail = pending.filter((e) => labelOf(e));
  if (!mail.length) return summary;
  if (!(await mailReady(ctx))) {
    // Mail not set up (or off): the events stay visible in the app, and nothing piles up for later.
    await ctx.db.update(events).set({ notifiedAt: now, mailStatus: 'mail_off' }).where(inArray(events.id, mail.map((e) => e.id)));
    summary.skipped = mail.length;
    return summary;
  }

  // Back off after a failure: 1, 2, 4, 8, 16 minutes.
  const eligible = mail.filter((e) => !e.lastMailAttemptAt || now.getTime() - e.lastMailAttemptAt.getTime() >= 60_000 * 2 ** Math.max(0, e.mailAttempts - 1));
  const groups = new Map<string, EventRow[]>();
  for (const e of eligible) {
    const label = labelOf(e)!;
    groups.set(label, [...(groups.get(label) ?? []), e]);
  }
  const base = await mailBaseUrl(ctx);
  // Secret parameter values of the events' jobs are replaced once more before anything is mailed (item 16.2).
  const jobIds = [...new Set(eligible.map((e) => e.jobId).filter((x): x is string => !!x))];
  const jobRows = jobIds.length ? await ctx.db.select({ id: jobs.id, params: jobs.params }).from(jobs).where(inArray(jobs.id, jobIds)) : [];
  const secretValues = jobRows.flatMap((j) => Object.values(openJobSecrets(ctx, j)));
  for (const [label, group] of groups) {
    const ids = group.map((e) => e.id);
    try {
      const mail = composeEventMail(group, label, base);
      await sendMail(ctx, { subject: redactValues(mail.subject, secretValues), text: redactValues(mail.text, secretValues) });
      await ctx.db.update(events).set({ notifiedAt: now, mailStatus: 'sent', mailError: null, lastMailAttemptAt: now }).where(inArray(events.id, ids));
      summary.sent += group.length;
    } catch (err) {
      const message = errorMessage(err);
      const attempts = Math.max(...group.map((e) => e.mailAttempts)) + 1;
      const giveUp = attempts >= MAX_ATTEMPTS;
      await ctx.db.update(events).set({
        mailAttempts: attempts, lastMailAttemptAt: now, mailError: message,
        ...(giveUp ? { notifiedAt: now, mailStatus: 'failed' as const } : {}),
      }).where(inArray(events.id, ids));
      ctx.log.warn(giveUp ? 'giving up on a notification mail' : 'notification mail failed; will retry', { subject: label, attempts, err: message });
      summary.failed += group.length;
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Weekly summary.
// ---------------------------------------------------------------------------

/** The latest weekly slot (day of week, hour, server time) at or before `now`. */
export function weeklySlot(now: Date, weekday: number, hour: number): Date {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - weekday + 7) % 7));
  if (d.getTime() > now.getTime()) d.setDate(d.getDate() - 7);
  return d;
}

export interface WeeklyReport {
  fine: boolean;
  subject: string;
  text: string;
  from: string;
  to: string;
  counts: Record<string, number>;
}

const SEVERITY_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
const PATCH_TYPES = ['patch', 'container_update'];

/**
 * What happened in a period and what waits now, as data: the weekly mail tells it, and modules
 * with summary.read get it to tell it their way (item 33: the language-model reports).
 */
export async function collectPeriod(ctx: AppContext, from: Date, to: Date) {
  const finished = await ctx.db.select({
    id: jobs.id, type: jobs.type, status: jobs.status, dryRun: jobs.dryRun, subject: jobs.subject, summary: jobs.summary,
    finishedAt: jobs.finishedAt, memo: jobs.memo, targetName: targets.name,
  }).from(jobs).leftJoin(targets, eq(targets.id, jobs.targetId))
    .where(and(isNotNull(jobs.finishedAt), gte(jobs.finishedAt, from), lt(jobs.finishedAt, to)))
    .orderBy(asc(jobs.finishedAt));
  const who = (j: { targetName: string | null; subject: string }) => `${j.subject ? `${j.subject} on ` : ''}${j.targetName ?? 'a removed target'}`;
  const patched = finished.filter((j) => PATCH_TYPES.includes(j.type) && j.status === 'succeeded' && !j.dryRun && !j.memo?.nothingToDo && !j.memo?.unchanged);
  const rolledBack = finished.filter((j) => j.status === 'rolled_back');
  const failed = finished.filter((j) => j.status === 'failed' || j.status === 'stopped');

  const openFix = await ctx.db.select({
    vulnId: findings.vulnId, severity: findings.severity, pkg: findings.pkg, installed: findings.installedVersion, fixed: findings.fixedVersion,
    subject: findings.subject, targetName: targets.name,
  }).from(findings).innerJoin(targets, eq(targets.id, findings.targetId))
    .where(and(isNull(findings.resolvedAt), isNull(findings.ackAt), eq(findings.fixAvailable, true)));
  openFix.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.vulnId.localeCompare(b.vulnId));
  const reviews = await ctx.db.select({
    vulnId: findings.vulnId, severity: findings.severity, pkg: findings.pkg, reason: findings.ackReason, reviewAt: findings.reviewAt,
    subject: findings.subject, targetName: targets.name,
  }).from(findings).innerJoin(targets, eq(targets.id, findings.targetId))
    .where(and(isNull(findings.resolvedAt), isNotNull(findings.ackAt), isNotNull(findings.reviewAt), lte(findings.reviewAt, to)))
    .orderBy(asc(findings.reviewAt));
  const waiting = await ctx.db.select({ id: jobs.id, subject: jobs.subject, targetName: targets.name, createdAt: jobs.createdAt })
    .from(jobs).leftJoin(targets, eq(targets.id, jobs.targetId)).where(eq(jobs.status, 'awaiting_approval')).orderBy(desc(jobs.createdAt));
  const unreachable = await unreachableTargets(ctx);
  const held = await ctx.db.select({ name: pendingUpdates.name, version: pendingUpdates.newVersion, subject: pendingUpdates.subject, targetName: targets.name })
    .from(pendingUpdates).innerJoin(targets, eq(targets.id, pendingUpdates.targetId))
    .where(and(isNotNull(pendingUpdates.heldAt), isNull(pendingUpdates.resolvedAt)));
  const noRing = await noRingCounts(ctx);
  return { finished, patched, rolledBack, failed, openFix, reviews, waiting, unreachable, held, noRing };
}

export async function buildWeeklyReport(ctx: AppContext, from: Date, to: Date): Promise<WeeklyReport> {
  const base = await mailBaseUrl(ctx);
  const link = (path: string) => (base ? ` ${base}${path}` : '');
  const who = (j: { targetName: string | null; subject: string }) => `${j.subject ? `${j.subject} on ` : ''}${j.targetName ?? 'a removed target'}`;
  const { patched, rolledBack, failed, openFix, reviews, waiting, unreachable, held, noRing } = await collectPeriod(ctx, from, to);
  // Sections from enabled modules (item 15); one that needs attention makes the week not fine.
  const moduleSections = await ctx.modules.weeklySections(from, to);

  const counts = {
    patched: patched.length, rolledBack: rolledBack.length, failed: failed.length, openWithFix: openFix.length,
    reviewsDue: reviews.length, awaitingApproval: waiting.length, unreachable: unreachable.length, held: held.length,
    noRingTargets: noRing.targets, noRingContainers: noRing.containers,
  };
  const fine = !rolledBack.length && !failed.length && !openFix.length && !reviews.length && !waiting.length && !unreachable.length && !held.length
    && !moduleSections.some((s) => s.attention);
  const period = `${day(from)} to ${day(to)}`;
  const noRingLine = noRing.targets || noRing.containers
    ? `${noRing.targets} target(s) and ${noRing.containers} container(s) have no ring, so they are not patched automatically.${link('/rings')}`
    : '';

  if (fine) {
    const hosts = new Set(patched.map((j) => j.targetName)).size;
    const text = [
      `All fine this week (${period}).`,
      '',
      patched.length ? `${patched.length} job(s) installed updates on ${hosts} target(s). Nothing was rolled back, no job failed, and there are no open findings with a fix.`
        : 'Nothing needed patching. Nothing was rolled back, no job failed, and there are no open findings with a fix.',
      noRingLine ? `\nNote: ${noRingLine}` : '',
    ].join('\n') + mailFooter(base);
    return { fine, subject: 'Weekly: all fine', text, from: from.toISOString(), to: to.toISOString(), counts };
  }

  const out: string[] = [`Week of ${period}`];
  const section = (title: string, lines: string[]) => {
    if (lines.length) out.push('', title, ...lines);
  };
  const attention: string[] = [];
  for (const w of waiting) attention.push(`- Waiting for your approval: ${who(w)}${link(`/jobs/${w.id}`)}`);
  for (const u of unreachable) attention.push(`- Unreachable since ${when(u.since)}: ${u.name}`);
  for (const h of held) attention.push(`- Held back after a rollback: ${heldLine(h)}`);
  section('NEEDS ATTENTION', attention);
  section(`ROLLED BACK (${rolledBack.length})`, rolledBack.map((j) => `- ${who(j)}: ${j.summary ?? ''}${link(`/jobs/${j.id}`)}`));
  section(`FAILED OR STOPPED (${failed.length})`, failed.map((j) => `- ${who(j)}: ${j.summary ?? j.status}${link(`/jobs/${j.id}`)}`));
  section(`PATCHED (${patched.length})`, patched.map((j) => `- ${who(j)}: ${j.summary ?? 'updated'}`));
  if (openFix.length) {
    const bySeverity = SEVERITY_ORDER.map((s) => [s, openFix.filter((f) => f.severity === s).length] as const).filter(([, n]) => n)
      .map(([s, n]) => `${n} ${s.toLowerCase()}`).join(', ');
    const shown = openFix.slice(0, 15).map((f) => `- ${f.vulnId} (${f.severity.toLowerCase()}) ${[f.pkg, f.installed].filter(Boolean).join(' ')} on ${f.subject ? `${f.subject} on ` : ''}${f.targetName}: fixed in ${f.fixed ?? 'a newer version'}`);
    if (openFix.length > 15) shown.push(`- and ${openFix.length - 15} more${link('/findings')}`);
    section(`OPEN FINDINGS WITH A FIX (${openFix.length}: ${bySeverity})`, shown);
  }
  section(`ACKNOWLEDGED FINDINGS DUE FOR REVIEW (${reviews.length})`, reviews.slice(0, 15).map((f) =>
    `- ${f.vulnId} (${f.severity.toLowerCase()}) ${f.pkg} on ${f.subject ? `${f.subject} on ` : ''}${f.targetName}: review was due ${day(f.reviewAt!)}; acknowledged because "${f.reason ?? ''}"`));
  for (const s of moduleSections) section(`${s.title.toUpperCase()} (${s.module})`, s.lines);
  if (noRingLine) section('NOT IN A RING', [`- ${noRingLine}`]);

  const subjectParts = [
    rolledBack.length && `${rolledBack.length} rolled back`,
    failed.length && `${failed.length} failed`,
    waiting.length && `${waiting.length} waiting for approval`,
    unreachable.length && `${unreachable.length} unreachable`,
    openFix.length && `${openFix.length} open findings with a fix`,
    reviews.length && `${reviews.length} reviews due`,
    held.length && `${held.length} held back`,
    ...moduleSections.filter((s) => s.attention).map((s) => s.title.toLowerCase()),
  ].filter(Boolean) as string[];
  return { fine, subject: `Weekly: ${subjectParts.join(', ')}`, text: out.join('\n') + '\n' + mailFooter(base), from: from.toISOString(), to: to.toISOString(), counts };
}

/** Sends the weekly mail once per slot. The first slot after install is skipped (no backlog). */
export async function maybeSendWeekly(ctx: AppContext): Promise<WeeklyReport | null> {
  const now = ctx.clock.now();
  const slot = weeklySlot(now, await getSetting(ctx, 'notify.weeklyDay'), await getSetting(ctx, 'notify.weeklyHour'));
  const last = await getState<string>(ctx, 'notify.weeklyLastSlot');
  if (!last) {
    await setState(ctx, 'notify.weeklyLastSlot', slot.toISOString());
    return null;
  }
  if (new Date(last).getTime() >= slot.getTime()) return null;
  // Mail off, or the app was down for days: skip this week rather than mail late.
  if (!(await mailReady(ctx)) || now.getTime() - slot.getTime() > 2 * DAY) {
    await setState(ctx, 'notify.weeklyLastSlot', slot.toISOString());
    return null;
  }
  const lastTry = await getState<string>(ctx, 'notify.weeklyLastAttempt');
  if (lastTry && now.getTime() - new Date(lastTry).getTime() < 15 * 60_000) return null;
  const report = await buildWeeklyReport(ctx, new Date(slot.getTime() - 7 * DAY), slot);
  try {
    await sendMail(ctx, { subject: report.subject, text: report.text });
    await setState(ctx, 'notify.weeklyLastSlot', slot.toISOString());
    await setState(ctx, 'notify.weeklySentAt', now.toISOString());
    return report;
  } catch (err) {
    await setState(ctx, 'notify.weeklyLastAttempt', now.toISOString());
    ctx.log.warn('weekly mail failed; will retry', { err: errorMessage(err) });
    return null;
  }
}
