// Item 54: last night, in plain sentences made by code from the job history (never by a language model): what was
// patched, what was rolled back and why, what was held back or stopped, and what needs a decision. On the overview,
// and, when the owner turns it on, as a morning message through the channels the app already has (mail, ntfy,
// Discord), only when something happened.
import { and, desc, eq, gte, inArray, isNotNull, lte } from 'drizzle-orm';
import type { AppContext } from '../context';
import { events, jobs, pendingUpdates, targets } from '../db/schema';
import { jobOutcome } from '../jobs/story';
import { instantOf, wallOf } from '../policy/timing';
import { getSetting, getState, setState } from './settings';
import { emitEvent } from '../jobs/engine';

export interface NightLine {
  kind: 'patched' | 'rolled_back' | 'stopped' | 'held' | 'ran' | 'decision';
  tone: 'ok' | 'warn' | 'bad' | 'info';
  /** Item 60b: one short sentence in plain words. */
  text: string;
  /** The whole of it (the command, the exit code), when the short sentence leaves something out. */
  detail?: string;
  link: string | null;
}
export interface NightSummary {
  from: string;
  to: string;
  lines: NightLine[];
  quiet: boolean;
  /** One sentence for a mail's subject or a channel's title. */
  headline: string;
}

const firstLine = (s: string | null | undefined) => String(s ?? '').split('\n')[0].trim();
const list = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lower = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** The evening before: 18:00 of the last day whose 18:00 is at least six hours ago, in the installation's time zone. */
export function eveningBefore(now: Date, tz: string): Date {
  const w = wallOf(new Date(now.getTime() - 6 * 3600_000), tz);
  let at = instantOf({ ...w, h: 18, mi: 0 }, tz);
  if (at.getTime() > now.getTime() - 6 * 3600_000) at = instantOf({ ...wallOf(new Date(at.getTime() - 24 * 3600_000), tz), h: 18, mi: 0 }, tz);
  return at;
}

export async function lastNight(ctx: AppContext, now = ctx.clock.now()): Promise<NightSummary> {
  const from = eveningBefore(now, ctx.cfg.timeZone);
  const rows = await ctx.db.select({
    id: jobs.id, type: jobs.type, status: jobs.status, subject: jobs.subject, summary: jobs.summary, error: jobs.error, memo: jobs.memo,
    params: jobs.params, finishedAt: jobs.finishedAt, name: targets.name, targetId: jobs.targetId, dryRun: jobs.dryRun,
  }).from(jobs).leftJoin(targets, eq(targets.id, jobs.targetId))
    .where(and(isNotNull(jobs.finishedAt), gte(jobs.finishedAt, from), lte(jobs.finishedAt, now), eq(jobs.dryRun, false)))
    .orderBy(jobs.finishedAt);
  const who = (j: (typeof rows)[number]) => `${j.subject ? `${j.subject} on ` : ''}${j.name ?? 'a removed machine'}`;
  const lines: NightLine[] = [];

  // One sentence part per machine, however many jobs it had: the last one says what happened.
  const byWho = (list0: typeof rows) => {
    const m = new Map<string, typeof rows>();
    for (const j of list0) m.set(who(j), [...(m.get(who(j)) ?? []), j]);
    return [...m.entries()].map(([name, js]) => ({ name, jobs: js, last: js[js.length - 1] }));
  };
  const times = (n: number) => (n > 1 ? `${n} times; the last ` : '');
  const patched = rows.filter((j) => j.status === 'succeeded' && (j.type === 'patch' || j.type === 'container_update'));
  if (patched.length) {
    const groups = byWho(patched);
    lines.push({
      kind: 'patched', tone: 'ok', link: patched.length === 1 ? `/jobs/${patched[0].id}` : '/jobs',
      text: `Patched ${plural(groups.length, 'machine')}: ${list(groups.map((g) => `${g.name} (${times(g.jobs.length)}${lower(firstLine(g.last.summary) || 'updated')})`))}.`,
    });
  }
  for (const g of byWho(rows.filter((x) => x.status === 'rolled_back'))) {
    const j = g.last;
    const o = jobOutcome(j as never);
    const m = (j.memo ?? {}) as Record<string, unknown>;
    const install = j.type === 'patch' || j.type === 'container_update' ? 'the install' : 'it';
    const why = o.cause === 'apply' ? `${install} failed (${firstLine(String(m.applyError ?? ''))})`
      : o.cause === 'reboot' ? `the reboot failed (${firstLine(String(m.rebootError ?? ''))})`
        : o.failedChecks.length ? `the health check failed (${o.failedChecks.join('; ')})` : 'the health check failed';
    // Item 60b: the short sentence names what failed, not the command; the whole of it is the line's detail.
    const shortWhy = o.cause === 'apply' ? `${install} failed` : o.cause === 'reboot' ? 'the reboot failed' : 'the health check failed';
    const healthy = o.kind !== 'rolled_back_unhealthy';
    // Only an update has versions to hold back; a script or an install has none.
    const held = j.type === 'patch' || j.type === 'container_update' ? ' and the versions it tried are held back' : '';
    const what = j.type === 'patch' || j.type === 'container_update' ? '' : ` (${j.type === 'script' ? 'a script' : 'an install'})`;
    const times = g.jobs.length > 1 ? ` ${g.jobs.length} times; the last time` : '';
    // Item 60a: how the machine is now, first; what was rolled back, after it.
    const say = (because: string) => (healthy
      ? `${g.name} is healthy again: it was rolled back${what}${times} after ${because}${held}.`
      : `${g.name} is not healthy: it was rolled back${what}${times} after ${because}, and it still fails. Look at it now.`);
    lines.push({
      kind: 'rolled_back', tone: healthy ? 'warn' : 'bad', link: `/jobs/${j.id}`,
      text: say(shortWhy), ...(why !== shortWhy ? { detail: `${why[0].toUpperCase()}${why.slice(1)}.` } : {}),
    });
  }
  for (const j of rows.filter((x) => x.status === 'stopped' || x.status === 'failed')) {
    const why = firstLine(j.summary ?? j.error ?? '');
    lines.push({
      kind: 'stopped', tone: 'bad', link: `/jobs/${j.id}`, text: `${who(j)}: the job ${j.status === 'stopped' ? 'stopped' : 'failed'}.`,
      ...(why ? { detail: why } : {}),
    });
  }
  const ran = rows.filter((j) => j.status === 'succeeded' && j.type !== 'patch' && j.type !== 'container_update' && j.type !== 'windows_helper');
  if (ran.length) {
    const groups = byWho(ran);
    lines.push({
      kind: 'ran', tone: 'info', link: '/jobs',
      text: ran.length <= 3
        ? `Ran ${plural(ran.length, 'scheduled job')}: ${list(ran.map((j) => `${who(j)} (${lower(firstLine(j.summary) || 'done')})`))}.`
        : `Ran ${ran.length} scheduled scripts and installs, all healthy: ${list(groups.map((g) => `${g.jobs.length} on ${g.name}`))}.`,
    });
  }
  // Versions held back in the night by a rollback are part of its sentence; holds still open are told once here.
  const held = await ctx.db.select({ targetId: pendingUpdates.targetId, n: pendingUpdates.id }).from(pendingUpdates)
    .where(and(isNotNull(pendingUpdates.heldAt), gte(pendingUpdates.heldAt, from), lte(pendingUpdates.heldAt, now)));
  if (held.length) {
    const ids = [...new Set(held.map((h) => h.targetId))];
    const names = (await ctx.db.select({ name: targets.name }).from(targets).where(inArray(targets.id, ids))).map((t) => t.name);
    lines.push({ kind: 'held', tone: 'info', link: ids.length === 1 ? `/machines/${ids[0]}#updates` : '/', text: `${plural(held.length, 'version')} held back on ${list(names)}: not tried again on their own; a newer version is offered as usual.` });
  }

  // What needs a decision now: approvals that wait, and deadlines or outages the night brought.
  const waiting = await ctx.db.select({ id: jobs.id, subject: jobs.subject, name: targets.name }).from(jobs).leftJoin(targets, eq(targets.id, jobs.targetId)).where(eq(jobs.status, 'awaiting_approval'));
  if (waiting.length) {
    lines.push({ kind: 'decision', tone: 'warn', link: waiting.length === 1 ? `/jobs/${waiting[0].id}` : '/jobs', text: `${plural(waiting.length, 'job waits', 'jobs wait')} for your approval: ${list(waiting.map((w) => `${w.subject ? `${w.subject} on ` : ''}${w.name ?? 'a removed machine'}`))}.` });
  }
  const ev = await ctx.db.select({ type: events.type, title: events.title, targetId: events.targetId }).from(events)
    .where(and(inArray(events.type, ['deadline_missed', 'target_unreachable', 'rollback_failed', 'certificate_expired']), gte(events.createdAt, from), lte(events.createdAt, now)))
    .orderBy(desc(events.createdAt)).limit(10);
  for (const e of ev) lines.push({ kind: 'decision', tone: 'bad', link: e.targetId ? `/machines/${e.targetId}` : '/', text: `${firstLine(e.title)}.` });

  const quiet = !lines.length;
  const counts = [
    patched.length && `${patched.length} patched`,
    rows.filter((j) => j.status === 'rolled_back').length && `${rows.filter((j) => j.status === 'rolled_back').length} rolled back`,
    lines.filter((l) => l.kind === 'stopped').length && `${lines.filter((l) => l.kind === 'stopped').length} stopped or failed`,
    lines.filter((l) => l.kind === 'decision').length && `${lines.filter((l) => l.kind === 'decision').length} for you to decide`,
  ].filter(Boolean);
  return {
    from: from.toISOString(), to: now.toISOString(), lines, quiet,
    headline: quiet ? 'A quiet night: nothing was patched, rolled back or stopped' : `Last night: ${counts.join(', ') || 'see the details'}`,
  };
}

/**
 * The morning message (off by default): once a day at the owner's hour, and only when something happened. It is an
 * event of its own kind, so mail, ntfy and Discord send it the way they send every event that goes out at once.
 */
export async function maybeSendMorning(ctx: AppContext): Promise<NightSummary | null> {
  if (!(await getSetting(ctx, 'notify.morningSummary'))) return null;
  const now = ctx.clock.now();
  const w = wallOf(now, ctx.cfg.timeZone);
  const hour = await getSetting(ctx, 'notify.morningHour');
  if (w.h < hour || w.h > hour + 2) return null; // in its hour, or soon after a restart; never in the evening
  const day = `${w.y}-${String(w.mo).padStart(2, '0')}-${String(w.d).padStart(2, '0')}`;
  if ((await getState<string>(ctx, 'notify.morningLastDay')) === day) return null;
  await setState(ctx, 'notify.morningLastDay', day);
  const s = await lastNight(ctx, now);
  if (s.quiet) return s;
  await emitEvent(ctx, {
    type: 'morning_summary', severity: 'info', title: s.headline,
    // Item 60b: the same short sentences as the overview; a mail has no click, so the whole of each follows it.
    body: s.lines.map((l) => `- ${l.text}${l.detail ? `\n  ${l.detail}` : ''}`).join('\n'), dedupeKey: `morning:${day}`,
  });
  return s;
}
