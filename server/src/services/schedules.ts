// Schedules (item 16.1): the core's scheduler for scripts and software installs.
// A schedule pins one version of one item, names its machines by rule (machines,
// ring, tag, zone, OS type), and runs at wall-clock times in the installation's time
// zone. Machines are resolved again at every run; one the owner did not see when
// saving waits for approval. Every new schedule and every moved version starts with
// a dry run. When the app was down at a run time, nothing is caught up. Decisions
// D-139 to D-144.
import { selfUpdateActive } from './self-update';
import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, lte } from 'drizzle-orm';
import type { AppContext } from '../context';
import {
  inventoryItems, jobs, rings, scheduleRuns, schedules, targets, zones,
  type ScheduleRunTarget, type ScheduleTargeting, type ScheduleWhat,
} from '../db/schema';
import { describeTiming, formatWall, nextRun, runsBetween, validateTiming, type Timing } from '../policy/timing';
import { nextWindowStart, windowContaining } from '../policy/policy';
import { createJob, emitEvent, type JobRow } from '../jobs/engine';
import { hasActiveJob, nodeKeyFor, WINDOW_RING } from '../jobs/planner';
import { WorkError, workKind, workKinds, type Platform, type WorkDescription } from '../jobs/work';
import { refWithGuest, type TargetRow } from './targets';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { badRequest, conflict, HttpError, notFound } from '../http/errors';

export type ScheduleRow = typeof schedules.$inferSelect;
export type ScheduleRunRow = typeof scheduleRuns.$inferSelect;

/** A run time older than this when the scheduler sees it was missed (the app was not running). */
export const MISSED_GRACE_MS = 10 * 60_000;
/** A secret shorter than this could not be redacted from output reliably. */
export const MIN_SECRET_LENGTH = 4;

// ---------------------------------------------------------------------------
// Which machines a schedule means, right now.
// ---------------------------------------------------------------------------
export interface ResolvedTarget {
  id: string;
  name: string;
  kind: string;
  zoneId: string;
  /** Why it is included ("tag web, from Proxmox"). */
  via: string;
}

export interface Resolution {
  included: ResolvedTarget[];
  /** Machines the rule names that will not run, and why. */
  left: Array<{ id: string; name: string; reason: string }>;
}

const lower = (s: string) => s.trim().toLowerCase();

/** The owner's tags and the Proxmox tags of the linked guest. */
async function tagsOf(ctx: AppContext, rows: TargetRow[]): Promise<Map<string, { own: string[]; proxmox: string[] }>> {
  const guestIds = rows.map((r) => r.guestItemId).filter((x): x is string => !!x);
  const guests = guestIds.length ? await ctx.db.select({ id: inventoryItems.id, data: inventoryItems.data }).from(inventoryItems).where(inArray(inventoryItems.id, guestIds)) : [];
  const byId = new Map(guests.map((g) => [g.id, g.data]));
  const out = new Map<string, { own: string[]; proxmox: string[] }>();
  for (const r of rows) {
    const raw = r.guestItemId ? byId.get(r.guestItemId)?.tags : null;
    const proxmox = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/[;,\s]+/).filter(Boolean) : [];
    out.set(r.id, { own: (r.settings.tags ?? []).map(String), proxmox });
  }
  return out;
}

export async function resolveTargets(ctx: AppContext, targeting: ScheduleTargeting, platforms: Platform[]): Promise<Resolution> {
  const all = await ctx.db.select().from(targets).orderBy(asc(targets.name));
  const out: Resolution = { included: [], left: [] };
  const group = targeting.kind !== 'targets';
  let candidates: Array<{ row: TargetRow; via: string }> = [];
  if (targeting.kind === 'targets') {
    candidates = all.filter((t) => targeting.ids.includes(t.id)).map((row) => ({ row, via: 'named' }));
  } else if (targeting.kind === 'ring') {
    candidates = all.filter((t) => t.ringId === targeting.ringId).map((row) => ({ row, via: 'in the ring' }));
  } else if (targeting.kind === 'zone') {
    candidates = all.filter((t) => t.zoneId === targeting.zoneId).map((row) => ({ row, via: 'in the zone' }));
  } else if (targeting.kind === 'os') {
    candidates = all.filter((t) => t.kind === targeting.os).map((row) => ({ row, via: targeting.os === 'linux' ? 'a Linux target' : 'a Windows target' }));
  } else {
    const tags = await tagsOf(ctx, all);
    const want = lower(targeting.tag);
    for (const row of all) {
      const t = tags.get(row.id)!;
      if (t.own.some((x) => lower(x) === want)) candidates.push({ row, via: `tag ${targeting.tag}` });
      else if (t.proxmox.some((x) => lower(x) === want)) candidates.push({ row, via: `tag ${targeting.tag}, from Proxmox` });
    }
  }
  for (const { row, via } of candidates) {
    if (row.kind !== 'linux' && row.kind !== 'windows') {
      out.left.push({ id: row.id, name: row.name, reason: `${row.kind === 'docker' ? 'a Docker host' : 'a Proxmox node'}: scripts and installs run on Linux and Windows targets` });
    } else if (!platforms.includes(row.kind)) {
      out.left.push({ id: row.id, name: row.name, reason: `${row.kind === 'linux' ? 'Linux' : 'Windows'}: this runs on ${platforms.map((p) => (p === 'linux' ? 'Linux' : 'Windows')).join(' and ')} only` });
    } else if (group && row.excluded) {
      // Excluded targets are left out of group rules; naming one includes it (decisions D-141).
      out.left.push({ id: row.id, name: row.name, reason: `excluded from automatic work${row.excludeReason ? ` (${row.excludeReason})` : ''}; name it on its own to include it` });
    } else {
      out.included.push({ id: row.id, name: row.name, kind: row.kind, zoneId: row.zoneId, via });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Saving.
// ---------------------------------------------------------------------------
export interface ScheduleInput {
  name: string;
  description?: string;
  what: ScheduleWhat;
  targeting: ScheduleTargeting;
  timing: Timing;
  safetyNet?: boolean;
  allowWithoutSnapshot?: boolean;
  missedPolicy?: 'skip' | 'run_once';
  /** Exactly the machines the owner was shown (from the preview); saving is refused if they changed. */
  confirmedTargetIds: string[];
  /** Plain values of secret parameters to seal; null removes one; a missing name keeps it. */
  secrets?: Record<string, string | null>;
}

const secretContext = (scheduleId: string, name: string) => `schedule:${scheduleId}:secret:${name}`;
export const jobSecretContext = (jobId: string, name: string) => `job:${jobId}:secret:${name}`;

/** What a run pins: the item, its version and operation, and a fingerprint of the plain parameters. */
export function pinOf(what: ScheduleWhat): string {
  const params = Object.entries(what.params ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const h = crypto.createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 10);
  return `${what.kind}:${what.itemId}:v${what.version}:${what.op ?? 'run'}:${h}`;
}

async function validateTargeting(ctx: AppContext, t: ScheduleTargeting): Promise<void> {
  if (!t || typeof t !== 'object') throw badRequest('Choose the machines');
  if (t.kind === 'targets') {
    if (!Array.isArray(t.ids) || !t.ids.length) throw badRequest('Pick at least one machine');
  } else if (t.kind === 'ring') {
    const [r] = await ctx.db.select({ id: rings.id }).from(rings).where(eq(rings.id, t.ringId));
    if (!r) throw badRequest('That ring does not exist');
  } else if (t.kind === 'zone') {
    const [z] = await ctx.db.select({ id: zones.id }).from(zones).where(eq(zones.id, t.zoneId));
    if (!z) throw badRequest('That zone does not exist');
  } else if (t.kind === 'tag') {
    if (!String(t.tag ?? '').trim()) throw badRequest('Name the tag');
  } else if (t.kind === 'os') {
    if (t.os !== 'linux' && t.os !== 'windows') throw badRequest('The OS type is Linux or Windows');
  } else {
    throw badRequest('Unknown way of choosing machines');
  }
}

async function describeWork(ctx: AppContext, what: ScheduleWhat): Promise<WorkDescription> {
  try {
    const d = await workKind(what.kind).describe(ctx, what);
    const op = what.op ?? 'run';
    if (!d.ops.includes(op)) throw new WorkError(`${d.label} cannot ${op}; it offers ${d.ops.join(' and ')}`);
    return d;
  } catch (err) {
    if (err instanceof WorkError) throw badRequest(err.message);
    throw err;
  }
}

function checkParams(d: WorkDescription, what: ScheduleWhat, secretsSet: (name: string) => boolean) {
  const known = new Set(d.params.map((p) => p.name));
  for (const name of Object.keys(what.params ?? {})) {
    if (!known.has(name)) throw badRequest(`${d.label} has no parameter "${name}"`);
    if (d.params.find((p) => p.name === name)?.secret) throw badRequest(`"${name}" is secret: give it as a secret, not a plain value`);
  }
  for (const p of d.params) {
    if (!p.required) continue;
    const given = p.secret ? secretsSet(p.name) : !!what.params?.[p.name]?.trim();
    if (!given && !p.hasDefault) throw badRequest(`The parameter "${p.name}" needs a value`);
  }
}

function sameSet(a: string[], b: string[]): boolean {
  const s = new Set(a);
  return a.length === b.length && b.every((x) => s.has(x));
}

/** Window schedules: the earliest next window among the machines that have not had their run. */
async function nextWindowRun(ctx: AppContext, s: Pick<ScheduleRow, 'targeting' | 'what' | 'state'>, after: Date): Promise<Date | null> {
  const d = await describeWork(ctx, s.what).catch(() => null);
  if (!d) return null;
  const res = await resolveTargets(ctx, s.targeting, d.platforms);
  const done = new Set(s.state.windowDone ?? []);
  const ringRows = await ctx.db.select().from(rings);
  const rows = res.included.length ? await ctx.db.select().from(targets).where(inArray(targets.id, res.included.map((t) => t.id))) : [];
  let best: Date | null = null;
  for (const t of rows) {
    if (done.has(t.id)) continue;
    const ring = ringRows.find((r) => r.id === t.ringId);
    if (!ring) continue;
    const at = nextWindowStart(ring.window, after);
    if (!best || at < best) best = at;
  }
  return best;
}

async function computeNext(ctx: AppContext, s: Pick<ScheduleRow, 'timing' | 'targeting' | 'what' | 'state' | 'enabled'>, after: Date): Promise<Date | null> {
  if (!s.enabled) return null;
  if (s.timing.kind === 'window') return nextWindowRun(ctx, s, after);
  return nextRun(s.timing, after, ctx.cfg.timeZone);
}

async function assertConfirmed(ctx: AppContext, input: ScheduleInput, d: WorkDescription): Promise<Resolution> {
  const res = await resolveTargets(ctx, input.targeting, d.platforms);
  if (!Array.isArray(input.confirmedTargetIds) || !sameSet(res.included.map((t) => t.id), input.confirmedTargetIds)) {
    throw new HttpError(409, 'The machines this schedule means have changed since you looked: check the list again before saving', { resolution: res });
  }
  return res;
}

function sealSecrets(ctx: AppContext, scheduleId: string, d: WorkDescription, prev: Record<string, string>, given: Record<string, string | null> | undefined): Record<string, string> {
  const out = { ...prev };
  const secretNames = new Set(d.params.filter((p) => p.secret).map((p) => p.name));
  for (const [name, value] of Object.entries(given ?? {})) {
    if (!secretNames.has(name)) throw badRequest(`"${name}" is not a secret parameter of ${d.label}`);
    if (value === null || value === '') {
      delete out[name];
      continue;
    }
    if (value.length < MIN_SECRET_LENGTH) throw badRequest(`The secret "${name}" is too short: with fewer than ${MIN_SECRET_LENGTH} characters it could not be hidden reliably in output`);
    out[name] = ctx.box.seal(value, secretContext(scheduleId, name));
  }
  // A secret the item no longer has is dropped.
  for (const name of Object.keys(out)) if (!secretNames.has(name)) delete out[name];
  return out;
}

export async function createSchedule(ctx: AppContext, userId: string, input: ScheduleInput): Promise<ScheduleRow> {
  const name = String(input.name ?? '').trim();
  if (!name) throw badRequest('Give the schedule a name');
  const timingProblem = validateTiming(input.timing);
  if (timingProblem) throw badRequest(timingProblem);
  await validateTargeting(ctx, input.targeting);
  const d = await describeWork(ctx, input.what);
  checkParams(d, input.what, (n) => !!input.secrets?.[n]);
  const res = await assertConfirmed(ctx, input, d);
  const now = ctx.clock.now();
  if (input.timing.kind === 'once' && !nextRun(input.timing, now, ctx.cfg.timeZone)) throw badRequest('That time has already passed');

  const id = crypto.randomUUID();
  const what: ScheduleWhat = { kind: input.what.kind, itemId: input.what.itemId, version: input.what.version, op: input.what.op ?? 'run', params: input.what.params ?? {} };
  const base = { timing: input.timing, targeting: input.targeting, what, state: {}, enabled: true };
  let row: ScheduleRow;
  try {
    [row] = await ctx.db.insert(schedules).values({
      id, name, description: input.description?.trim() ?? '', what, targeting: input.targeting, timing: input.timing,
      safetyNet: input.safetyNet ?? true, allowWithoutSnapshot: input.allowWithoutSnapshot ?? false, missedPolicy: input.missedPolicy ?? 'skip',
      confirmedTargetIds: res.included.map((t) => t.id), secrets: sealSecrets(ctx, id, d, {}, input.secrets),
      nextRunAt: await computeNext(ctx, base, now), createdBy: userId, createdAt: now, updatedBy: userId, updatedAt: now,
    }).returning();
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict(`A schedule named "${name}" already exists`);
    throw err;
  }
  await audit(ctx, {
    userId, action: 'schedule.create', subjectType: 'schedule', subjectId: id,
    details: { name, what: d.label, pin: pinOf(what), timing: describeTiming(input.timing), machines: res.included.map((t) => t.name), safetyNet: row.safetyNet, allowWithoutSnapshot: row.allowWithoutSnapshot },
  });
  // Every new schedule starts with a dry run (D-142).
  await startRun(ctx, row, { kind: 'dry_run', userId });
  return row;
}

export async function updateSchedule(ctx: AppContext, userId: string, id: string, input: ScheduleInput): Promise<ScheduleRow> {
  const prev = await getSchedule(ctx, id);
  const name = String(input.name ?? '').trim();
  if (!name) throw badRequest('Give the schedule a name');
  const timingProblem = validateTiming(input.timing);
  if (timingProblem) throw badRequest(timingProblem);
  await validateTargeting(ctx, input.targeting);
  const d = await describeWork(ctx, input.what);
  checkParams(d, input.what, (n) => (input.secrets && n in input.secrets ? !!input.secrets[n] : !!prev.secrets[n]));
  const res = await assertConfirmed(ctx, input, d);
  const now = ctx.clock.now();
  if (input.timing.kind === 'once' && JSON.stringify(input.timing) !== JSON.stringify(prev.timing) && !nextRun(input.timing, now, ctx.cfg.timeZone)) throw badRequest('That time has already passed');

  const what: ScheduleWhat = { kind: input.what.kind, itemId: input.what.itemId, version: input.what.version, op: input.what.op ?? 'run', params: input.what.params ?? {} };
  const pinMoved = pinOf(what) !== pinOf(prev.what);
  const machinesChanged = !sameSet(res.included.map((t) => t.id), prev.confirmedTargetIds);
  const timingChanged = JSON.stringify(input.timing) !== JSON.stringify(prev.timing) || JSON.stringify(input.targeting) !== JSON.stringify(prev.targeting);
  const state = timingChanged || pinMoved ? {} : prev.state;
  const base = { timing: input.timing, targeting: input.targeting, what, state, enabled: prev.enabled };
  let row: ScheduleRow;
  try {
    [row] = await ctx.db.update(schedules).set({
      name, description: input.description?.trim() ?? '', what, targeting: input.targeting, timing: input.timing,
      safetyNet: input.safetyNet ?? prev.safetyNet, allowWithoutSnapshot: input.allowWithoutSnapshot ?? prev.allowWithoutSnapshot,
      missedPolicy: input.missedPolicy ?? prev.missedPolicy, confirmedTargetIds: res.included.map((t) => t.id),
      secrets: sealSecrets(ctx, id, d, prev.secrets, input.secrets), state,
      nextRunAt: await computeNext(ctx, base, now), updatedBy: userId, updatedAt: now,
    }).where(eq(schedules.id, id)).returning();
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict(`A schedule named "${name}" already exists`);
    throw err;
  }
  await audit(ctx, {
    userId, action: 'schedule.update', subjectType: 'schedule', subjectId: id,
    details: { name, what: d.label, pin: pinOf(what), pinMoved, machines: res.included.map((t) => t.name), secretsChanged: Object.keys(input.secrets ?? {}), safetyNet: row.safetyNet, allowWithoutSnapshot: row.allowWithoutSnapshot },
  });
  // A moved version (or a new set of machines) starts with a dry run again.
  if (pinMoved || machinesChanged) await startRun(ctx, row, { kind: 'dry_run', userId });
  return row;
}

export async function getSchedule(ctx: AppContext, id: string): Promise<ScheduleRow> {
  const [row] = await ctx.db.select().from(schedules).where(eq(schedules.id, id));
  if (!row) throw notFound('Schedule not found');
  return row;
}

export async function setSchedulePaused(ctx: AppContext, userId: string, id: string, paused: boolean): Promise<ScheduleRow> {
  const s = await getSchedule(ctx, id);
  const enabled = !paused;
  // Resuming counts from now: runs that fell while paused are not "missed".
  const nextRunAt = await computeNext(ctx, { ...s, enabled }, ctx.clock.now());
  const [row] = await ctx.db.update(schedules).set({ enabled, nextRunAt, updatedBy: userId, updatedAt: ctx.clock.now() }).where(eq(schedules.id, id)).returning();
  await audit(ctx, { userId, action: paused ? 'schedule.pause' : 'schedule.resume', subjectType: 'schedule', subjectId: id, details: { name: s.name } });
  return row;
}

export async function deleteSchedule(ctx: AppContext, userId: string, id: string): Promise<void> {
  const s = await getSchedule(ctx, id);
  const active = await ctx.db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.scheduleId, id), inArray(jobs.status, ['queued', 'running', 'waiting'])));
  if (active.length) throw conflict('This schedule has jobs that are still running; delete it when they have finished');
  await ctx.db.delete(schedules).where(eq(schedules.id, id));
  await audit(ctx, { userId, action: 'schedule.delete', subjectType: 'schedule', subjectId: id, details: { name: s.name } });
}

// ---------------------------------------------------------------------------
// Running.
// ---------------------------------------------------------------------------
interface RunOptions {
  kind: 'scheduled' | 'manual' | 'dry_run';
  userId?: string | null;
  scheduledFor?: Date | null;
  /** Window schedules: only these machines, and when their window closes. */
  only?: Map<string, Date>;
  /** Window schedules: the ring whose window each machine runs in (item 59a: stored on its job). */
  windowRings?: Map<string, string>;
  note?: string;
}

/** True when a job of this schedule with this pin already succeeded on the machine (real or dry run). */
async function verifiedOn(ctx: AppContext, scheduleId: string, targetId: string, pin: string): Promise<boolean> {
  const rows = await ctx.db.select({ params: jobs.params }).from(jobs)
    .where(and(eq(jobs.scheduleId, scheduleId), eq(jobs.targetId, targetId), eq(jobs.status, 'succeeded')));
  return rows.some((r) => r.params.pin === pin);
}

export interface StartedRun {
  run: ScheduleRunRow;
  jobs: JobRow[];
}

/** Creates one run of a schedule: a job per machine, or the reason a machine has none. */
export async function startRun(ctx: AppContext, s: ScheduleRow, opts: RunOptions): Promise<StartedRun> {
  const now = ctx.clock.now();
  const pin = pinOf(s.what);
  const record = async (kind: ScheduleRunRow['kind'], summary: string, list: ScheduleRunTarget[] = []) => {
    const [run] = await ctx.db.insert(scheduleRuns).values({
      scheduleId: s.id, kind, scheduledFor: opts.scheduledFor ?? null, createdAt: now, pin, summary, targets: list, createdBy: opts.userId ?? null,
    }).returning();
    return run;
  };

  // A schedule never overlaps itself.
  if (opts.kind !== 'dry_run') {
    const running = await ctx.db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.scheduleId, s.id), inArray(jobs.status, ['queued', 'running', 'waiting'])));
    if (running.length) {
      const run = await record('skipped', `Not started: the previous run still has ${running.length} job${running.length === 1 ? '' : 's'} queued or running`);
      return { run, jobs: [] };
    }
  }

  let d: WorkDescription;
  try {
    d = await describeWork(ctx, s.what);
  } catch (err) {
    const message = errorMessage(err);
    const run = await record('skipped', `Not started: ${message}`);
    await emitEvent(ctx, { type: 'schedule_failed', severity: 'warning', title: `Schedule ${s.name} could not run`, body: message, dedupeKey: `schedule_failed:${s.id}:${pin}` });
    return { run, jobs: [] };
  }
  const kind = workKind(s.what.kind);
  const res = await resolveTargets(ctx, s.targeting, d.platforms);
  const [run] = await ctx.db.insert(scheduleRuns).values({
    scheduleId: s.id, kind: opts.kind, scheduledFor: opts.scheduledFor ?? null, createdAt: now, pin, summary: '', targets: [], createdBy: opts.userId ?? null,
  }).returning();

  const list: ScheduleRunTarget[] = [];
  const created: JobRow[] = [];
  const confirmed = new Set(s.confirmedTargetIds);
  for (const t of res.included) {
    if (opts.only && !opts.only.has(t.id)) continue;
    const [row] = await ctx.db.select().from(targets).where(eq(targets.id, t.id));
    if (!row) continue;
    const busy = await hasActiveJob(ctx, row.id);
    if (busy) {
      list.push({ targetId: row.id, name: row.name, jobId: null, note: `not run: another job is active on this machine (${busy.type}, ${busy.status.replace('_', ' ')})` });
      continue;
    }
    try {
      const dryRun = opts.kind === 'dry_run' || !(await verifiedOn(ctx, s.id, row.id, pin));
      const newMachine = !confirmed.has(row.id);
      const { executor } = await ctx.executors.forZone(row.zoneId);
      const { guestProblem } = await refWithGuest(ctx, row, executor.id);
      const reasons: string[] = [];
      if (newMachine) reasons.push('it was not among the machines you confirmed for this schedule');
      if (!dryRun && guestProblem && !s.allowWithoutSnapshot) reasons.push(`it has no snapshot path (${guestProblem})`);
      const awaiting = reasons.length > 0;
      const job = await kind.forTarget(ctx, s.what, row);
      const jobId = crypto.randomUUID();
      const secrets: Record<string, string> = {};
      for (const [name, sealed] of Object.entries(s.secrets)) secrets[name] = ctx.box.reseal(sealed, secretContext(s.id, name), jobSecretContext(jobId, name));
      const created1 = await createJob(ctx, {
        id: jobId, type: kind.jobType, target: row, dryRun, trigger: 'schedule', createdBy: opts.userId ?? null,
        params: {
          ...job.params, pin, schedule: { id: s.id, name: s.name, run: opts.kind }, secrets,
          safetyNet: s.safetyNet, allowWithoutSnapshot: s.allowWithoutSnapshot, newMachine, approvalReason: reasons.join('; ') || null,
          ...(opts.windowRings?.has(row.id) ? { [WINDOW_RING]: opts.windowRings.get(row.id) } : {}),
        },
        awaitingApproval: awaiting, nodeKey: await nodeKeyFor(ctx, row), notAfter: opts.only?.get(row.id) ?? null,
        scheduleId: s.id, scheduleRunId: run.id, stepTitles: job.stepTitles,
      });
      created.push(created1);
      await audit(ctx, { userId: opts.userId ?? null, action: 'job.create', subjectType: 'job', subjectId: jobId, zoneId: row.zoneId, executor: created1.executor, details: { type: kind.jobType, target: row.name, dryRun, trigger: 'schedule', schedule: s.name, pin, awaitingApproval: awaiting } });
      const notes = [dryRun && opts.kind !== 'dry_run' ? 'dry run first: no successful dry run of this version on this machine yet' : null, awaiting ? `waits for your approval: ${reasons.join('; ')}` : null].filter(Boolean);
      list.push({ targetId: row.id, name: row.name, jobId, note: notes.join('; ') || null });
      if (awaiting) {
        await emitEvent(ctx, {
          type: 'approval_needed', severity: 'warning', jobId, targetId: row.id, dedupeKey: `approval:${jobId}`,
          title: `${row.name}: scheduled ${d.name} waits for your approval`,
          body: `Schedule ${s.name} would run ${d.label} on ${row.name}, but ${reasons.join(' and ')}. Approve the job to run it, or cancel it.`,
        });
      }
    } catch (err) {
      list.push({ targetId: row.id, name: row.name, jobId: null, note: `not run: ${errorMessage(err)}` });
    }
  }
  for (const l of res.left) list.push({ targetId: l.id, name: l.name, jobId: null, note: `left out: ${l.reason}` });

  const real = created.filter((j) => !j.dryRun).length;
  const dry = created.length - real;
  const waiting = created.filter((j) => j.status === 'awaiting_approval').length;
  const skipped = list.filter((l) => !l.jobId && l.note?.startsWith('not run')).length;
  const parts = [
    created.length ? `${created.length} job${created.length === 1 ? '' : 's'}${dry && real ? ` (${real} real, ${dry} dry run)` : dry ? ` (dry run${dry === 1 ? '' : 's'})` : ''}` : 'No machine to run on',
    waiting ? `${waiting} waiting for approval` : null,
    skipped ? `${skipped} not run` : null,
    opts.note ?? null,
  ].filter(Boolean);
  const [updated] = await ctx.db.update(scheduleRuns).set({ targets: list, summary: parts.join('; ') }).where(eq(scheduleRuns.id, run.id)).returning();
  if (opts.kind !== 'dry_run') await ctx.db.update(schedules).set({ lastRunAt: now }).where(eq(schedules.id, s.id));
  return { run: updated, jobs: created };
}

export async function runScheduleNow(ctx: AppContext, userId: string, id: string): Promise<StartedRun> {
  const s = await getSchedule(ctx, id);
  const started = await startRun(ctx, s, { kind: 'manual', userId });
  await audit(ctx, { userId, action: 'schedule.run_now', subjectType: 'schedule', subjectId: id, details: { name: s.name, jobs: started.jobs.length, summary: started.run.summary } });
  return started;
}

/** The scheduler: runs what is due, records what was missed while the app was down. Every 30 seconds. */
export async function scheduleTick(ctx: AppContext): Promise<number> {
  // Item 56: while the app updates itself nothing new starts; a run that waits is started (or counted missed) after.
  if (await selfUpdateActive(ctx)) return 0;
  const now = ctx.clock.now();
  const tz = ctx.cfg.timeZone;
  const due = await ctx.db.select().from(schedules).where(and(eq(schedules.enabled, true), isNotNull(schedules.nextRunAt), lte(schedules.nextRunAt, now)));
  let started = 0;
  for (const s of due) {
    try {
      if (s.timing.kind === 'window') {
        started += await windowTick(ctx, s, now);
        continue;
      }
      const first = s.nextRunAt!;
      const times = [first, ...runsBetween(s.timing, first, now, tz, 200)];
      const latest = times[times.length - 1];
      const fresh = now.getTime() - latest.getTime() <= MISSED_GRACE_MS;
      const missed = fresh ? times.slice(0, -1) : times;
      if (missed.length) await recordMissed(ctx, s, missed);
      if (fresh) {
        await startRun(ctx, s, { kind: 'scheduled', scheduledFor: latest });
        started++;
      } else if (s.missedPolicy === 'run_once') {
        await startRun(ctx, s, { kind: 'scheduled', scheduledFor: now, note: `run once now for the ${missed.length} missed run${missed.length === 1 ? '' : 's'}` });
        started++;
      }
      await ctx.db.update(schedules).set({ nextRunAt: nextRun(s.timing, now, tz) }).where(eq(schedules.id, s.id));
    } catch (err) {
      ctx.log.error('schedule could not run', { schedule: s.name, err: errorMessage(err) });
      // Never retry the same moment in a loop: move on to the next run.
      await ctx.db.update(schedules).set({ nextRunAt: await computeNext(ctx, s, now).catch(() => null) }).where(eq(schedules.id, s.id));
    }
  }
  return started;
}

async function recordMissed(ctx: AppContext, s: ScheduleRow, missed: Date[]) {
  const tz = ctx.cfg.timeZone;
  const shown = missed.slice(0, 10).map((m) => formatWall(m, tz));
  const list = `${shown.join(', ')}${missed.length > shown.length ? ` and ${missed.length - shown.length} more` : ''}`;
  const what = s.missedPolicy === 'run_once' && s.timing.kind !== 'window' ? 'It runs once now instead.' : 'They were skipped, not caught up; the next run is at its usual time.';
  await ctx.db.insert(scheduleRuns).values({
    scheduleId: s.id, kind: 'missed', scheduledFor: missed[0], createdAt: ctx.clock.now(), pin: pinOf(s.what),
    summary: `Missed while the app was not running: ${list} (${tz})`, targets: [],
  });
  await emitEvent(ctx, {
    type: 'schedule_missed', severity: 'warning', dedupeKey: `missed:${s.id}:${missed[0].toISOString()}`,
    title: `Schedule ${s.name} missed ${missed.length} run${missed.length === 1 ? '' : 's'}`,
    body: `The app was not running at ${list} (${tz}). ${what}`,
  });
}

/** Window schedules: each machine runs once, in the next open window of its ring. */
async function windowTick(ctx: AppContext, s: ScheduleRow, now: Date): Promise<number> {
  const d = await describeWork(ctx, s.what).catch(() => null);
  const res = d ? await resolveTargets(ctx, s.targeting, d.platforms) : { included: [], left: [] };
  const done = new Set(s.state.windowDone ?? []);
  const ringRows = await ctx.db.select().from(rings);
  const rows = res.included.length ? await ctx.db.select().from(targets).where(inArray(targets.id, res.included.map((t) => t.id))) : [];
  const open = new Map<string, Date>();
  const windowRings = new Map<string, string>();
  for (const t of rows) {
    if (done.has(t.id)) continue;
    const ring = ringRows.find((r) => r.id === t.ringId);
    const start = ring ? windowContaining(ring.window, now) : null;
    if (ring && start) {
      open.set(t.id, new Date(start.getTime() + ring.window.durationMinutes * 60_000));
      windowRings.set(t.id, ring.id);
    }
  }
  let started = 0;
  if (open.size) {
    await startRun(ctx, s, { kind: 'scheduled', scheduledFor: s.nextRunAt, only: open, windowRings });
    started = 1;
    for (const id of open.keys()) done.add(id);
  } else if (s.nextRunAt && now.getTime() - s.nextRunAt.getTime() > MISSED_GRACE_MS) {
    // The window passed while the app was down: say so; the machines wait for their next window.
    await recordMissed(ctx, { ...s, missedPolicy: 'skip' }, [s.nextRunAt]);
  }
  const state = { ...s.state, windowDone: [...done] };
  const next = await nextWindowRun(ctx, { ...s, state }, new Date(now.getTime() + 60_000));
  await ctx.db.update(schedules).set({ state, nextRunAt: next }).where(eq(schedules.id, s.id));
  return started;
}

/** Approving the job of a machine that joined later adds it to the machines the owner confirmed. */
export async function confirmScheduledMachine(ctx: AppContext, userId: string, job: JobRow) {
  if (!job.scheduleId || !job.params.newMachine) return;
  const [s] = await ctx.db.select().from(schedules).where(eq(schedules.id, job.scheduleId));
  if (!s || s.confirmedTargetIds.includes(job.targetId)) return;
  await ctx.db.update(schedules).set({ confirmedTargetIds: [...s.confirmedTargetIds, job.targetId], updatedAt: ctx.clock.now(), updatedBy: userId }).where(eq(schedules.id, s.id));
  const [t] = await ctx.db.select({ name: targets.name }).from(targets).where(eq(targets.id, job.targetId));
  await audit(ctx, { userId, action: 'schedule.confirm_machine', subjectType: 'schedule', subjectId: s.id, details: { name: s.name, machine: t?.name ?? job.targetId, job: job.id } });
}

// ---------------------------------------------------------------------------
// Views for the API. Secret values never leave: only which secrets are set.
// ---------------------------------------------------------------------------
export interface RunView {
  id: string;
  kind: ScheduleRunRow['kind'];
  scheduledFor: string | null;
  createdAt: string;
  pin: string;
  summary: string;
  /** One word for the whole run, from its jobs. */
  result: 'running' | 'waiting' | 'succeeded' | 'failed' | 'mixed' | 'missed' | 'skipped' | 'nothing';
  counts: Record<string, number>;
  targets: Array<ScheduleRunTarget & { status: string | null; dryRun: boolean | null; summary: string | null }>;
}

function runResult(kind: ScheduleRunRow['kind'], statuses: string[]): RunView['result'] {
  if (kind === 'missed') return 'missed';
  if (kind === 'skipped') return 'skipped';
  if (!statuses.length) return 'nothing';
  if (statuses.some((s) => s === 'running' || s === 'queued' || s === 'waiting')) return 'running';
  if (statuses.some((s) => s === 'awaiting_approval')) return 'waiting';
  const bad = statuses.filter((s) => s === 'failed' || s === 'rolled_back' || s === 'stopped').length;
  const good = statuses.filter((s) => s === 'succeeded').length;
  if (bad && good) return 'mixed';
  if (bad) return 'failed';
  return good ? 'succeeded' : 'nothing';
}

export async function runViews(ctx: AppContext, runs: ScheduleRunRow[]): Promise<RunView[]> {
  const ids = runs.map((r) => r.id);
  const jobRows = ids.length ? await ctx.db.select({ id: jobs.id, status: jobs.status, dryRun: jobs.dryRun, summary: jobs.summary, runId: jobs.scheduleRunId }).from(jobs).where(inArray(jobs.scheduleRunId, ids)) : [];
  const byId = new Map(jobRows.map((j) => [j.id, j]));
  return runs.map((r) => {
    const targetsView = r.targets.map((t) => {
      const j = t.jobId ? byId.get(t.jobId) : undefined;
      return { ...t, status: j?.status ?? null, dryRun: j?.dryRun ?? null, summary: j?.summary ?? null };
    });
    const statuses = targetsView.map((t) => t.status).filter((s): s is NonNullable<typeof s> => !!s);
    const counts: Record<string, number> = {};
    for (const s of statuses) counts[s] = (counts[s] ?? 0) + 1;
    return {
      id: r.id, kind: r.kind, scheduledFor: r.scheduledFor?.toISOString() ?? null, createdAt: r.createdAt.toISOString(), pin: r.pin,
      summary: r.summary, result: runResult(r.kind, statuses), counts, targets: targetsView,
    };
  });
}

export interface ScheduleView {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  what: ScheduleWhat;
  whatLabel: string;
  whatProblem: string | null;
  platforms: Platform[];
  notes: string[];
  targeting: ScheduleTargeting;
  targetingLabel: string;
  timing: Timing;
  timingLabel: string;
  timeZone: string;
  safetyNet: boolean;
  allowWithoutSnapshot: boolean;
  missedPolicy: 'skip' | 'run_once';
  confirmedTargetIds: string[];
  /** Names of secret parameters that have a value; the values never leave the server. */
  secretsSet: string[];
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRun: RunView | null;
  /** Finished: a single run that has happened, or a window schedule whose machines all ran. */
  finished: boolean;
  createdAt: string;
  updatedAt: string;
}

async function targetingLabel(ctx: AppContext, t: ScheduleTargeting): Promise<string> {
  if (t.kind === 'targets') {
    const rows = t.ids.length ? await ctx.db.select({ name: targets.name }).from(targets).where(inArray(targets.id, t.ids)) : [];
    return rows.length <= 3 ? rows.map((r) => r.name).join(', ') || 'no machine' : `${rows.length} machines`;
  }
  if (t.kind === 'ring') {
    const [r] = await ctx.db.select({ name: rings.name }).from(rings).where(eq(rings.id, t.ringId));
    return `Ring ${r?.name ?? '(removed)'}`;
  }
  if (t.kind === 'zone') {
    const [z] = await ctx.db.select({ name: zones.name }).from(zones).where(eq(zones.id, t.zoneId));
    return `Zone ${z?.name ?? '(removed)'}`;
  }
  if (t.kind === 'tag') return `Tag ${t.tag}`;
  return t.os === 'linux' ? 'Every Linux target' : 'Every Windows target';
}

export async function scheduleView(ctx: AppContext, s: ScheduleRow): Promise<ScheduleView> {
  let label = `${s.what.kind} ${s.what.itemId} v${s.what.version}`;
  let problem: string | null = null;
  let platforms: Platform[] = [];
  let notes: string[] = [];
  try {
    const d = await workKind(s.what.kind).describe(ctx, s.what);
    label = d.label;
    platforms = d.platforms;
    notes = d.notes;
  } catch (err) {
    problem = errorMessage(err);
  }
  const [last] = await ctx.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, s.id)).orderBy(desc(scheduleRuns.createdAt)).limit(1);
  const lastRun = last ? (await runViews(ctx, [last]))[0] : null;
  const ranOnce = s.timing.kind === 'once' && !!s.lastRunAt;
  return {
    id: s.id, name: s.name, description: s.description, enabled: s.enabled, what: s.what, whatLabel: label, whatProblem: problem, platforms, notes,
    targeting: s.targeting, targetingLabel: await targetingLabel(ctx, s.targeting), timing: s.timing, timingLabel: describeTiming(s.timing),
    timeZone: ctx.cfg.timeZone, safetyNet: s.safetyNet, allowWithoutSnapshot: s.allowWithoutSnapshot, missedPolicy: s.missedPolicy,
    confirmedTargetIds: s.confirmedTargetIds, secretsSet: Object.keys(s.secrets),
    nextRunAt: s.nextRunAt?.toISOString() ?? null, lastRunAt: s.lastRunAt?.toISOString() ?? null, lastRun,
    finished: s.enabled && !s.nextRunAt && (ranOnce || (s.timing.kind === 'window' && (s.state.windowDone?.length ?? 0) > 0)),
    createdAt: s.createdAt.toISOString(), updatedAt: s.updatedAt.toISOString(),
  };
}

export async function listScheduleViews(ctx: AppContext): Promise<ScheduleView[]> {
  const rows = await ctx.db.select().from(schedules).orderBy(asc(schedules.name));
  const out: ScheduleView[] = [];
  for (const r of rows) out.push(await scheduleView(ctx, r));
  return out;
}

export async function scheduleHistory(ctx: AppContext, id: string, limit = 50): Promise<RunView[]> {
  const runs = await ctx.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, id)).orderBy(desc(scheduleRuns.createdAt)).limit(limit);
  return runViews(ctx, runs);
}

/** What the schedule form shows before saving: the machines, what runs, and the next run times. */
export async function previewSchedule(ctx: AppContext, input: { what: ScheduleWhat; targeting: ScheduleTargeting; timing: Timing }) {
  await validateTargeting(ctx, input.targeting);
  const d = await describeWork(ctx, input.what);
  const resolution = await resolveTargets(ctx, input.targeting, d.platforms);
  const problem = validateTiming(input.timing);
  const now = ctx.clock.now();
  const next: string[] = [];
  if (!problem && input.timing.kind !== 'window') {
    let cur = now;
    for (let i = 0; i < 3; i++) {
      const n = nextRun(input.timing, cur, ctx.cfg.timeZone);
      if (!n) break;
      next.push(n.toISOString());
      cur = n;
    }
  } else if (!problem) {
    const w = await nextWindowRun(ctx, { targeting: input.targeting, what: input.what, state: {} }, now);
    if (w) next.push(w.toISOString());
  }
  return {
    work: d, resolution, timingProblem: problem, timingLabel: problem ? null : describeTiming(input.timing),
    nextRuns: next, nextRunsLocal: next.map((n) => formatWall(new Date(n), ctx.cfg.timeZone)), timeZone: ctx.cfg.timeZone,
  };
}

/** The kinds and items the schedule form can pick from. */
export async function workCatalog(ctx: AppContext) {
  const out = [];
  for (const k of workKinds()) {
    try {
      out.push({ kind: k.kind, title: k.title, items: await k.list(ctx) });
    } catch (err) {
      ctx.log.warn('work kind could not list its items', { kind: k.kind, err: errorMessage(err) });
    }
  }
  return out;
}

export interface ScheduleAttention {
  schedule: ScheduleRow;
  /** It cannot run at all (its module is off, its item is gone). */
  problem: string | null;
  /** Jobs that failed, rolled back or stopped in its latest run. */
  failed: Array<{ jobId: string; targetName: string; summary: string | null; status: string }>;
  /** Jobs waiting for the owner's approval, and why. */
  waiting: number;
  waitingReasons: string[];
  /** Its latest run was missed (the app was not running), with when. */
  missed: string | null;
}

/** What about the schedules needs the owner (the overview's verdict, item 16.5). */
export async function scheduleAttention(ctx: AppContext): Promise<ScheduleAttention[]> {
  const rows = await ctx.db.select().from(schedules);
  const out: ScheduleAttention[] = [];
  for (const s of rows) {
    let problem: string | null = null;
    if (s.enabled) {
      try {
        await workKind(s.what.kind).describe(ctx, s.what);
      } catch (err) {
        problem = errorMessage(err);
      }
    }
    const waitingJobs = await ctx.db.select({ id: jobs.id, params: jobs.params, targetId: jobs.targetId }).from(jobs).where(and(eq(jobs.scheduleId, s.id), eq(jobs.status, 'awaiting_approval')));
    const names = new Map((waitingJobs.length ? await ctx.db.select({ id: targets.id, name: targets.name }).from(targets).where(inArray(targets.id, waitingJobs.map((j) => j.targetId))) : []).map((t) => [t.id, t.name]));
    const waitingReasons = waitingJobs.map((j) => `${names.get(j.targetId) ?? 'a machine'}: ${String(j.params.approvalReason ?? 'approval asked')}`);
    const [latest] = await ctx.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, s.id)).orderBy(desc(scheduleRuns.createdAt)).limit(1);
    const missed = latest?.kind === 'missed' ? latest.summary : null;
    const [last] = await ctx.db.select().from(scheduleRuns)
      .where(and(eq(scheduleRuns.scheduleId, s.id), inArray(scheduleRuns.kind, ['scheduled', 'manual', 'dry_run']))).orderBy(desc(scheduleRuns.createdAt)).limit(1);
    const failed: ScheduleAttention['failed'] = [];
    if (last) {
      const ids = last.targets.map((t) => t.jobId).filter((x): x is string => !!x);
      const js = ids.length ? await ctx.db.select({ id: jobs.id, status: jobs.status, summary: jobs.summary }).from(jobs).where(inArray(jobs.id, ids)) : [];
      for (const j of js) {
        if (j.status === 'failed' || j.status === 'rolled_back' || j.status === 'stopped') {
          failed.push({ jobId: j.id, targetName: last.targets.find((t) => t.jobId === j.id)?.name ?? '', summary: j.summary, status: j.status });
        }
      }
    }
    if (problem || waitingJobs.length || failed.length || missed) out.push({ schedule: s, problem, failed, waiting: waitingJobs.length, waitingReasons, missed });
  }
  return out;
}


