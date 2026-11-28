// The Status page (item 37): every machine and container the app knows, one state each, and when
// it is not healthy, why, in plain words. Nothing is probed for it: the reasons come from what the
// app already collected (connection tests, state collection, discovery), the job history (with each
// job's health-check results) and the planner. Computed on every request; nothing is stored.
import { and, desc, eq, gte, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { AppContext } from '../context';
import { inventoryItems, jobs, pendingUpdates, targets, targetStates } from '../db/schema';
import { jobType, type JobRow } from '../jobs/engine';
import { jobOutcome } from '../jobs/story';
import type { HealthResult } from '../providers/types';
import { evaluateAll, type SubjectPolicy } from './rings';
import { unreachableTargets } from './notify';
import { errorMessage } from '../lib/log';

/** Worst first. A row's state is its worst reason's. */
export const STATES = ['down', 'problem', 'busy', 'attention', 'ok', 'listed'] as const;
export type MachineState = (typeof STATES)[number];
/** The order of rows: problems first; a machine being worked on after the ones that need a look. */
const ROW_ORDER: MachineState[] = ['down', 'problem', 'attention', 'busy', 'ok', 'listed'];

export interface StatusReason {
  /** What this reason makes the row: its worst reason decides. */
  state: MachineState;
  /** A word or two for the row's state ("Rolled back", "Stopped"). */
  label: string;
  /** The reason in plain words, without a time: the page shows `at` beside it. */
  text: string;
  at: string | null;
  /** The word before the time: "since", "until", "seen"; "at" when left out. */
  when?: string;
  jobId: string | null;
  /**
   * Item 60a: 'last-job' marks what the last job did, not how the machine is now (a rollback that passed its check
   * again, the versions it held back). It is told after the health now and never decides the row's state.
   */
  about?: 'last-job';
  /** Item 60b: the reason in one short sentence in plain words, without commands, exit codes or job numbers. */
  short?: string;
}

export interface MachineRow {
  key: string;
  kind: 'proxmox' | 'linux' | 'windows' | 'docker' | 'vm' | 'lxc' | 'container';
  name: string;
  /** Where it runs: "VM 9002 on pve-p1", "on docker01". */
  where: string | null;
  state: MachineState;
  label: string;
  reasons: StatusReason[];
  /** The machine's place in the app. */
  link: string;
  /** The job that explains the state, if one does. */
  jobId: string | null;
}

export interface MachineStatus {
  generatedAt: string;
  rows: MachineRow[];
  counts: Record<MachineState, number>;
}

/** Further reasons a later item adds (item 39: backups), by target id. */
export type ExtraReasons = (ctx: AppContext) => Promise<Map<string, StatusReason[]>>;
const extras: ExtraReasons[] = [];
export function addStatusReasons(fn: ExtraReasons) {
  extras.push(fn);
}

/**
 * Item 50: a section the core adds below the machines, drawn like a module's (item 40), for what is
 * not a machine (the certificates of the backup server, the app, addresses added by hand). `link` is
 * the app's page where it is set up; a row's own `label` is the word on its badge.
 */
export interface CoreStatusSection {
  module: 'core'; moduleName: string; title: string; note: string | null; link: string; linkText: string;
  /** `at` is shown after `when` ("expires", "checked") in the browser's time zone; the text carries no time. */
  rows: Array<{ name: string; state: 'ok' | 'warning' | 'critical' | 'unknown'; label: string; text: string; at: string | null; when: string; link: null }>;
}
const sectionFns: Array<(ctx: AppContext) => Promise<CoreStatusSection | null>> = [];
export function addStatusSection(fn: (ctx: AppContext) => Promise<CoreStatusSection | null>) {
  sectionFns.push(fn);
}
/** The core's sections, for the Status page and the wall view; a failing one is left out and logged. */
export async function coreStatusSections(ctx: AppContext): Promise<CoreStatusSection[]> {
  const out: CoreStatusSection[] = [];
  for (const fn of sectionFns) {
    try {
      const s = await fn(ctx);
      if (s) out.push(s);
    } catch (err) {
      ctx.log.warn('status section failed', { err: errorMessage(err) });
    }
  }
  return out;
}

const DAY = 86400_000;
const BAD_JOB = ['rolled_back', 'failed', 'stopped'];
const firstLine = (s: string | null | undefined) => (s ?? '').split('\n')[0].replace(/[.\s]+$/, '').slice(0, 240);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function typeTitle(type: string): string {
  try { return jobType(type).title; } catch { return type; /* a type of a module that is off */ }
}
function title(j: Pick<JobRow, 'type' | 'subject'>, targetName: string): string {
  return `${typeTitle(j.type)}: ${j.subject ? `${j.subject} on ` : ''}${targetName}`;
}
/** What a job changed, in two words, for the short sentences (item 60b). */
const CHANGE: Record<string, string> = { patch: 'An update', container_update: 'An image update', script: 'A script', 'software.package': 'An install' };

/** The checks of a health result that failed, by name and detail. */
function failed(h: unknown): string[] {
  return ((h as HealthResult | undefined)?.checks ?? []).filter((c) => !c.ok && !c.warning).map((c) => `${c.name}: ${c.detail}`);
}

/** What the last finished job of each kind says about one subject, when it went wrong. */
function jobReasons(finished: JobRow[], targetName: string, now: Date): StatusReason[] {
  const out: StatusReason[] = [];
  const latest = new Map<string, JobRow>();
  for (const j of finished) if (!latest.has(j.type)) latest.set(j.type, j); // newest first
  for (const j of latest.values()) {
    if (!BAD_JOB.includes(j.status) || !j.finishedAt || now.getTime() - j.finishedAt.getTime() > 7 * DAY) continue;
    const name = title(j, targetName);
    const m = (j.memo ?? {}) as Record<string, unknown>;
    const at = iso(j.finishedAt);
    if (j.status === 'rolled_back') {
      const o = jobOutcome(j);
      const why = o.cause === 'apply' ? `the install failed (${firstLine(String(m.applyError ?? ''))})`
        : o.cause === 'reboot' ? `the reboot failed (${firstLine(String(m.rebootError ?? ''))})`
          : o.failedChecks.length ? `the health check failed: ${o.failedChecks.join('; ')}` : 'the health check failed';
      // A script that failed did not "fail to install": only updates and packages install.
      const installs = j.type === 'patch' || j.type === 'container_update' || j.type === 'software.package';
      const shortWhy = o.cause === 'apply' ? (installs ? 'it failed to install' : 'it failed') : o.cause === 'reboot' ? 'the reboot failed' : 'the health check failed';
      const change = CHANGE[j.type] ?? 'A job';
      if (o.kind === 'rolled_back_unhealthy') {
        // Not healthy now: said first, as the machine's state (item 60a).
        const still = failed(m.recheck);
        const down = still.some((c) => c.startsWith('Reachable'));
        out.push({
          state: down ? 'down' : 'problem', label: down ? 'Not back' : 'Check failing', at, jobId: j.id,
          short: down ? 'It does not answer after a rollback' : 'Its health check still fails after a rollback',
          text: down ? `Does not answer after the rollback by ${name}, after ${why}`
            : `Answers, but its health check still fails after the rollback by ${name}: ${still.join('; ') || 'a check failed'}`,
        });
      } else {
        // Healthy again: that is the machine's state; the rollback is what its last job did (item 60a).
        out.push({
          state: 'attention', label: 'Rolled back', at, jobId: j.id, about: 'last-job',
          short: `${change} was rolled back after ${shortWhy}; it passed its check again`,
          text: `Rolled back by ${name} after ${why}; healthy again`,
        });
      }
    } else {
      // A failed or stopped job leaves a state nobody chose (a failed rollback, a domain controller left changed):
      // not healthy, said first, as before.
      const word = j.status === 'stopped' ? 'stopped' : 'failed';
      out.push({
        state: 'problem', label: j.status === 'stopped' ? 'Job stopped' : 'Job failed', at, jobId: j.id,
        short: `The last ${typeTitle(j.type).toLowerCase()} job ${word}`,
        text: `${name} ${word}: ${firstLine(j.summary ?? j.error ?? j.status)}`,
      });
    }
  }
  return out;
}

function activeReasons(active: JobRow[], targetName: string): StatusReason[] {
  return active.map((j) => {
    const name = title(j, targetName);
    if (j.status === 'awaiting_approval') return { state: 'attention' as const, label: 'Waiting for you', text: `${name} waits for your approval`, at: iso(j.createdAt), jobId: j.id };
    const what = j.dryRun ? 'A dry run is running' : j.type === 'patch' ? 'Being patched now' : j.type === 'container_update' ? 'Being updated now' : 'A job is running';
    return { state: 'busy' as const, label: j.dryRun ? 'Dry run' : j.type === 'patch' ? 'Being patched' : j.type === 'container_update' ? 'Being updated' : 'Job running', text: `${what}: ${name}${j.status === 'queued' ? ' (queued)' : j.status === 'waiting' ? ' (waiting for its next step)' : ''}`, at: iso(j.startedAt ?? j.createdAt), jobId: j.id, when: j.startedAt ? 'started' : 'queued' };
  });
}

function policyReasons(p: SubjectPolicy | undefined): StatusReason[] {
  if (!p) return [];
  const e = p.evaluation;
  const r = (state: MachineState, label: string, text: string, at: Date | null = null, when?: string): StatusReason => ({ state, label, text, at: iso(at), jobId: null, ...(when ? { when } : {}) });
  switch (e.status) {
    case 'overdue': return [r('attention', 'Past deadline', `Past its patch deadline: ${plural(e.overdue.length, 'update')} should have been installed by now`, e.deadline, 'since')];
    case 'due': return [r('ok', 'Healthy', `${plural(e.due.length, 'update')} due; ${e.approvalRequired ? 'they wait for your approval in' : 'they run in'} the next maintenance window`, e.nextWindowStart, 'next window')];
    case 'waiting': return [r('ok', 'Healthy', `${plural(e.waiting.length, 'update')} waiting for the ring's delay`, e.nextDueAt, 'until')];
    case 'no_ring': return [r('ok', 'Healthy', 'Not in a ring: listed and checked, never patched automatically')];
    case 'excluded': return [r('ok', 'Healthy', `Excluded from patching${p.excludeReason ? `: ${p.excludeReason}` : ''}`)];
    case 'up_to_date': return [r('ok', 'Healthy', 'Up to date')];
    default: return [];
  }
}

function heldReason(rows: Array<{ name: string; heldAt: Date | null }>): StatusReason[] {
  if (!rows.length) return [];
  const first = rows.map((h) => h.heldAt!).sort((a, b) => a.getTime() - b.getTime())[0];
  const names = rows.slice(0, 3).map((h) => h.name).join(', ') + (rows.length > 3 ? ` and ${rows.length - 3} more` : '');
  // What a rollback left behind (item 60a): told after the health now, never deciding the row.
  return [{
    state: 'attention', label: 'Held back', about: 'last-job', at: iso(first), jobId: null, when: 'since',
    short: `${plural(rows.length, 'version')} held back after a rollback; newer versions are offered as usual`,
    text: `${plural(rows.length, 'version')} held back after a rollback (${names}); newer versions are offered as usual`,
  }];
}

function decide(key: string, kind: MachineRow['kind'], name: string, where: string | null, link: string, reasons: StatusReason[]): MachineRow {
  const rank = (s: MachineState) => STATES.indexOf(s);
  const byRank = (a: StatusReason, b: StatusReason) => rank(a.state) - rank(b.state);
  // Item 60a: the machine's health now decides the row and is told first; what its last job did comes after.
  const now = reasons.filter((r) => r.about !== 'last-job').sort(byRank);
  const sorted = [...now, ...reasons.filter((r) => r.about === 'last-job').sort(byRank)];
  const main = now[0];
  const state = main?.state ?? 'ok';
  // The job that explains the row: the main reason's, or the first that has one.
  const jobId = main?.jobId ?? sorted.find((r) => r.jobId && r.state !== 'ok')?.jobId ?? null;
  return { key, kind, name, where, state, label: main?.label ?? 'Healthy', reasons: sorted, link, jobId };
}

export async function machineStatus(ctx: AppContext): Promise<MachineStatus> {
  const now = ctx.clock.now();
  const all = await ctx.db.select().from(targets);
  const byId = new Map(all.map((t) => [t.id, t]));
  const items = await ctx.db.select().from(inventoryItems);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const states = new Map((await ctx.db.select().from(targetStates)).map((s) => [s.targetId, s]));
  const unreachable = new Map((await unreachableTargets(ctx)).map((u) => [u.id, u]));
  const active = await ctx.db.select().from(jobs).where(inArray(jobs.status, ['queued', 'running', 'waiting', 'awaiting_approval']));
  const finished = (await ctx.db.select().from(jobs)
    .where(and(isNotNull(jobs.finishedAt), eq(jobs.dryRun, false), gte(jobs.finishedAt, new Date(now.getTime() - 8 * DAY))))
    .orderBy(desc(jobs.finishedAt), desc(jobs.createdAt))).filter((j) => j.status !== 'cancelled');
  const held = await ctx.db.select({ targetId: pendingUpdates.targetId, subject: pendingUpdates.subject, name: pendingUpdates.name, heldAt: pendingUpdates.heldAt })
    .from(pendingUpdates).where(and(isNotNull(pendingUpdates.heldAt), isNull(pendingUpdates.resolvedAt)));
  const policy = await evaluateAll(ctx);
  const polTarget = new Map(policy.filter((p) => p.subjectType === 'target').map((p) => [p.id, p]));
  const polContainer = new Map(policy.filter((p) => p.subjectType === 'container').map((p) => [p.id, p]));
  const extra = new Map<string, StatusReason[]>();
  for (const fn of extras) for (const [k, v] of await fn(ctx)) extra.set(k, [...(extra.get(k) ?? []), ...v]);

  const of = (targetId: string, subject: string) => ({
    active: active.filter((j) => j.targetId === targetId && j.subject === subject),
    finished: finished.filter((j) => j.targetId === targetId && j.subject === subject),
    held: held.filter((h) => h.targetId === targetId && h.subject === subject),
  });
  const rows: MachineRow[] = [];

  // Whether each Proxmox target's API answers (its discovery), for its own row and its guests'.
  const nodeDown = (t: (typeof all)[number]): StatusReason | null => {
    const u = unreachable.get(t.id);
    if (t.kind === 'proxmox' && u) return { state: 'down', label: 'Unreachable', short: 'Its API does not answer', text: `Its API does not answer: ${firstLine(u.error)}`, at: iso(u.since), jobId: null, when: 'since' };
    return null;
  };

  for (const t of all) {
    const r: StatusReason[] = [];
    const own = of(t.id, '');
    r.push(...activeReasons(own.active, t.name));
    // The connection test's verdict, kept on the target.
    const msg = firstLine(t.statusMessage);
    if (t.status === 'untrusted') r.push({ state: 'problem', label: 'Identity changed', short: "Its identity is not the one trusted: confirm it with the machine's Test", text: `Its identity is not the one trusted: compare it and confirm it with the machine's Test${msg ? ` (${msg})` : ''}`, at: iso(t.lastCheckedAt), jobId: null });
    else if (t.status === 'auth_failed') r.push({ state: 'problem', label: 'Sign-in fails', short: 'It answers, but signing in fails', text: `It answers, but signing in fails${msg ? `: ${msg}` : ''}`, at: iso(t.lastCheckedAt), jobId: null });
    else if (t.status === 'unreachable') r.push({ state: 'down', label: 'Unreachable', short: 'It does not answer', text: `It does not answer${msg ? `: ${msg}` : ''}`, at: iso(t.lastCheckedAt), jobId: null });
    else if (t.status === 'error') r.push({ state: 'problem', label: 'Test failed', short: 'The last connection test failed', text: `The last connection test failed${msg ? `: ${msg}` : ''}`, at: iso(t.lastCheckedAt), jobId: null });

    if (t.kind === 'proxmox') {
      const down = nodeDown(t);
      if (down) r.push(down);
      else if (t.lastDiscoveryError) r.push({ state: 'attention', label: 'Discovery failed', short: 'The last discovery through its API failed', text: `The last discovery through its API failed: ${firstLine(t.lastDiscoveryError)}`, at: iso(t.lastDiscoveryAt), jobId: null });
      for (const n of items.filter((i) => i.targetId === t.id && i.kind === 'node' && !i.vanishedAt)) {
        if (n.data.status && n.data.status !== 'online') r.push({ state: 'down', label: 'Node offline', text: `The node ${n.name} is ${String(n.data.status)} in Proxmox`, at: iso(n.lastSeenAt), jobId: null });
      }
      if (!r.length && t.lastDiscoveryAt) r.push({ state: 'ok', label: 'Healthy', text: 'Its API answered at the last discovery', at: iso(t.lastDiscoveryAt), jobId: null });
    }
    // State collection: an outage after the setting's hours; a single failure before that.
    const u = unreachable.get(t.id);
    const st = states.get(t.id);
    if (u && t.kind !== 'proxmox') r.push({ state: 'down', label: 'Unreachable', short: 'It does not answer', text: `No answer to the state collection: ${firstLine(u.error)}`, at: iso(u.since), jobId: null, when: 'since' });
    else if (st && st.ok === false && t.kind !== 'proxmox') r.push({ state: 'attention', label: 'Collection failed', short: 'The last state collection failed', text: `The last state collection failed: ${firstLine(st.error)}`, at: iso(st.failingSince ?? st.collectedAt), jobId: null });
    if (st?.state?.os?.eol?.isEol) r.push({ state: 'attention', label: 'End of life', text: 'Past end of life: no more security updates from the vendor', at: null, jobId: null });

    // The Proxmox guest it runs in, as the last discovery saw it.
    let where: string | null = null;
    const g = t.guestItemId ? itemById.get(t.guestItemId) : undefined;
    if (g) {
      const node = byId.get(g.targetId);
      where = `${g.kind === 'lxc' ? 'Container' : 'VM'} ${String(g.data.vmid ?? '')} on ${String(g.data.node ?? node?.name ?? '')}`.trim();
      if (g.vanishedAt) r.push({ state: 'down', label: 'Gone', text: 'Gone from Proxmox: the last discovery did not find its guest', at: iso(g.vanishedAt), jobId: null });
      else if (g.data.status && g.data.status !== 'running') r.push({ state: 'down', label: 'Stopped', text: `Stopped in Proxmox (the guest is ${String(g.data.status)})`, at: iso(g.lastSeenAt), jobId: null, when: 'seen' });
      const nd = node ? nodeDown(node) : null;
      if (nd) r.push({ state: 'attention', label: 'Node unreachable', text: `Its Proxmox node ${node!.name} does not answer, so no snapshot can be taken until it does`, at: nd.at, jobId: null });
    }
    r.push(...jobReasons(own.finished, t.name, now));
    r.push(...heldReason(own.held));
    if (t.kind !== 'proxmox') r.push(...policyReasons(polTarget.get(t.id)));
    r.push(...(extra.get(t.id) ?? []));
    // Item 53: every list links to the machine's own page.
    rows.push(decide(`target:${t.id}`, t.kind, t.name, where, `/machines/${t.id}`, r));

    // Its containers (Docker hosts).
    for (const c of items.filter((i) => i.targetId === t.id && i.kind === 'container' && !i.vanishedAt)) {
      const cr: StatusReason[] = [];
      const sub = of(t.id, c.name);
      cr.push(...activeReasons(sub.active, t.name));
      if (u) cr.push({ state: 'attention', label: 'Host unreachable', text: `Its Docker host ${t.name} does not answer, so its state is not known`, at: iso(u.since), jobId: null });
      else if (c.data.state && c.data.state !== 'running') cr.push({ state: 'down', label: 'Not running', short: 'Not running in Docker', text: `Not running in Docker: ${String(c.data.status ?? c.data.state)}`, at: iso(c.lastSeenAt), jobId: null });
      cr.push(...jobReasons(sub.finished, t.name, now));
      cr.push(...heldReason(sub.held));
      if (c.data.self) cr.push({ state: 'ok', label: 'Healthy', text: 'Part of this app', at: null, jobId: null });
      else cr.push(...policyReasons(polContainer.get(c.id)));
      cr.push(...(extra.get(c.id) ?? []));
      rows.push(decide(`container:${c.id}`, 'container', c.name, `on ${t.name}`, `/machines/${t.id}#containers`, cr));
    }
  }

  // Guests Proxmox reports that are not targets: listed, not managed.
  const linked = new Set(all.map((t) => t.guestItemId).filter(Boolean));
  for (const g of items.filter((i) => (i.kind === 'vm' || i.kind === 'lxc') && !i.vanishedAt && !linked.has(i.id) && !i.data.template)) {
    const node = byId.get(g.targetId);
    const running = g.data.status === 'running';
    const nd = node ? nodeDown(node) : null;
    rows.push(decide(`guest:${g.id}`, g.kind as 'vm' | 'lxc', g.name, `${g.kind === 'lxc' ? 'Container' : 'VM'} ${String(g.data.vmid ?? '')} on ${String(g.data.node ?? node?.name ?? '')}`, '/', [
      { state: 'listed', label: running ? 'Running' : 'Stopped', text: `${running ? 'Running' : `Stopped (${String(g.data.status ?? 'unknown')})`} in Proxmox; not added under Machines, so only listed${nd ? `; its node ${node!.name} does not answer` : ''}`, at: iso(g.lastSeenAt), jobId: null, when: 'seen' },
    ]));
  }

  rows.sort((a, b) => ROW_ORDER.indexOf(a.state) - ROW_ORDER.indexOf(b.state) || a.name.localeCompare(b.name));
  const counts = Object.fromEntries(STATES.map((s) => [s, rows.filter((r) => r.state === s).length])) as Record<MachineState, number>;
  return { generatedAt: now.toISOString(), rows, counts };
}
