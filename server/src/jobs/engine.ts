// The general job engine (item 7, amendment: "a general scheduler"). A job has a
// type, one target, parameters and a chain of steps declared by its type. The
// engine persists every step and log line, claims work with a lease, resumes a
// job at the step it was in after a restart, and lets steps wait (for a reboot)
// without holding anything. Patching is one job type among several.
import crypto from 'node:crypto';
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { events, jobLogs, jobs, jobSteps, safetyNets, targets, type JobStatus } from '../db/schema';
import type { Executor, TargetRef } from '../executors/types';
import type { JobIO } from '../providers/types';
import { StopJob } from '../providers/guest-safety';
import { refWithGuest, type TargetRow } from '../services/targets';
import { errorMessage } from '../lib/log';
import { redactSecrets } from '../lib/redact';
import { forgetJobSecrets, redactJob } from './secrets';
import { HttpError } from '../http/errors';

export type JobRow = typeof jobs.$inferSelect;
export type StepRow = typeof jobSteps.$inferSelect;

export type StepOutcome =
  /**
   * `failed`: the step ran and found a problem the chain handles itself (a health
   * check that triggers the rollback). The step reads as failed, with this text as
   * its error, and the job goes on to the next step (item 19).
   */
  | { kind: 'done'; output?: Record<string, unknown>; failed?: string }
  | { kind: 'skip'; reason: string }
  | { kind: 'wait'; ms: number; reason: string };

export interface EventInput {
  type: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string;
  dedupeKey?: string;
  /** Mail at once regardless of type (modules ask for it per event). */
  mailNow?: boolean;
}

export interface StepContext {
  ctx: AppContext;
  job: JobRow;
  target: TargetRow;
  executor: Executor;
  /** Includes the guest's hypervisor when the target has one. */
  ref: TargetRef;
  /** Why there is no guest/hypervisor link, if there is none. */
  guestProblem: string | null;
  io: JobIO;
  attempt: number;
  emit(e: EventInput): Promise<void>;
  setPlan(plan: Record<string, unknown>): Promise<void>;
}

export interface StepDef {
  key: string;
  title: string;
  /** Runs when this returns true (evaluated when the step is reached). Default: always. */
  when?: (memo: Record<string, unknown>, job: JobRow) => boolean;
  /** Steps that run in a dry run (preflight and planning). */
  inDryRun?: boolean;
  /** 'continue' records the error in memo[`${key}Error`] and goes on (used before rollback). */
  onError?: 'fail' | 'continue';
  /**
   * Item 63: the step that begins to change the machine (installing, running a script, updating a container, asking
   * the app's updater to install). Before it, the engine checks the window once more and, for a job type that promises
   * a safety net, that one is recorded for this job (`JobTypeDef.needsSafetyNet`).
   */
  changesMachine?: boolean;
  run(s: StepContext): Promise<StepOutcome | void>;
}

export interface JobTypeDef {
  type: string;
  title: string;
  steps: StepDef[];
  /** Final status and one-line summary once every step has run. */
  finish(memo: Record<string, unknown>, job: JobRow): { status: JobStatus; summary: string };
  /**
   * Item 58: runs alone. While one is queued or running no other job starts or resumes and none can be made, and
   * it starts only when no other job is running. For the app's own update, whose rollback brings the database
   * back to its snapshot: a job running beside it would go back to an earlier step on a machine already changed.
   */
  exclusive?: boolean;
  /**
   * Item 63a: true when this job promises a safety net before its `changesMachine` step. The engine then refuses to run
   * that step unless the job's `safety_net` step succeeded and its memo holds the net, whatever an interrupted runner
   * left behind. Left out (the Windows helper's install, a module's job): no such promise is made.
   */
  needsSafetyNet?: (memo: Record<string, unknown>, job: JobRow) => boolean;
}

const registry = new Map<string, JobTypeDef>();
export function registerJobType(def: JobTypeDef) {
  registry.set(def.type, def);
}
export function jobType(type: string): JobTypeDef {
  const def = registry.get(type);
  if (!def) throw new Error(`Unknown job type ${type}`);
  return def;
}

export const ACTIVE: JobStatus[] = ['queued', 'awaiting_approval', 'running', 'waiting'];

/** The job types that run alone (`exclusive`). */
export function exclusiveJobTypes(): string[] {
  return [...registry.values()].filter((d) => d.exclusive).map((d) => d.type);
}

/** The words for a job refused while one that runs alone is queued or running. */
export const EXCLUSIVE_BUSY = 'The app is updating itself: start this again when that job is done.';

/** An exclusive job queued or running (not waiting for approval), or null. */
export async function activeExclusiveJob(ctx: Pick<AppContext, 'db'>): Promise<{ id: string; type: string } | null> {
  const types = exclusiveJobTypes();
  if (!types.length) return null;
  const [j] = await ctx.db.select({ id: jobs.id, type: jobs.type }).from(jobs)
    .where(and(inArray(jobs.type, types), inArray(jobs.status, ['queued', 'running', 'waiting']))).limit(1);
  return j ?? null;
}
export const TERMINAL: JobStatus[] = ['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'];

export interface CreateJobInput {
  type: string;
  target: TargetRow;
  subject?: string;
  dryRun: boolean;
  trigger: 'policy' | 'manual' | 'schedule';
  params?: Record<string, unknown>;
  createdBy: string | null;
  awaitingApproval?: boolean;
  runAfter?: Date | null;
  notAfter?: Date | null;
  nodeKey?: string | null;
  groupId?: string | null;
  /** Set when the id must be known before the row exists (to seal secrets to it). */
  id?: string;
  /** The schedule and run that created the job (item 16.1). */
  scheduleId?: string | null;
  scheduleRunId?: string | null;
  /** Titles that say what this job's steps do ("Install tree" instead of "Run"). */
  stepTitles?: Record<string, string>;
}

export async function createJob(ctx: AppContext, input: CreateJobInput): Promise<JobRow> {
  const def = jobType(input.type);
  if (!def.exclusive && (await activeExclusiveJob(ctx))) throw new HttpError(409, EXCLUSIVE_BUSY);
  const { executor } = await ctx.executors.forZone(input.target.zoneId);
  return ctx.db.transaction(async (tx) => {
    const [job] = await tx.insert(jobs).values({
      ...(input.id ? { id: input.id } : {}),
      type: input.type,
      status: input.awaitingApproval ? 'awaiting_approval' : 'queued',
      dryRun: input.dryRun,
      targetId: input.target.id,
      subject: input.subject ?? '',
      zoneId: input.target.zoneId,
      executor: executor.id,
      nodeKey: input.nodeKey ?? null,
      groupId: input.groupId ?? null,
      trigger: input.trigger,
      params: input.params ?? {},
      createdBy: input.createdBy,
      createdAt: ctx.clock.now(),
      runAfter: input.runAfter ?? null,
      notAfter: input.notAfter ?? null,
      scheduleId: input.scheduleId ?? null,
      scheduleRunId: input.scheduleRunId ?? null,
    }).returning();
    await tx.insert(jobSteps).values(def.steps.map((s, i) => ({
      jobId: job.id, seq: i, key: s.key, title: input.stepTitles?.[s.key] ?? s.title, status: 'pending' as const,
    })));
    return job;
  });
}

/** The database, or a transaction of it (item 63a: a failed step's event is written with its end). */
type Writer = Pick<AppContext['db'], 'select' | 'insert' | 'update'>;

export async function emitEvent(ctx: AppContext, e: EventInput & { jobId?: string | null; targetId?: string | null }, db: Writer = ctx.db) {
  if (e.dedupeKey) {
    const [dup] = await db.select({ id: events.id }).from(events).where(eq(events.dedupeKey, e.dedupeKey)).limit(1);
    if (dup) return;
  }
  await db.insert(events).values({
    // A job's open secret values never reach an event (and so never a mail) (item 16.2).
    type: e.type, severity: e.severity, title: redactJob(e.jobId, e.title), body: redactJob(e.jobId, e.body), jobId: e.jobId ?? null, targetId: e.targetId ?? null,
    dedupeKey: e.dedupeKey ?? null, createdAt: ctx.clock.now(), mailNow: !!e.mailNow,
  });
}

/** How long the safety net of a job that went wrong is kept: long enough to look, never forever. */
export const KEEP_AFTER_TROUBLE_MS = 7 * 86400_000;

/** Keeps the job's safety nets for a week from now (never shortens one already kept longer). */
export async function keepSafetyNetsAfterTrouble(ctx: AppContext, jobId: string, db: Writer = ctx.db): Promise<void> {
  const until = new Date(ctx.clock.now().getTime() + KEEP_AFTER_TROUBLE_MS);
  await db.update(safetyNets).set({ expiresAt: until })
    .where(and(eq(safetyNets.jobId, jobId), isNull(safetyNets.deletedAt), lt(safetyNets.expiresAt, until)));
}

/** The first line of a long error, for summaries and lists; the full text stays in the error. */
export function firstLine(message: string, max = 300): string {
  const line = message.split('\n')[0].trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export async function jobLog(ctx: AppContext, jobId: string, seq: number | null, message: string, level = 'info') {
  // Secrets never reach the job log, whatever a target or a tool printed (item 18d).
  await ctx.db.insert(jobLogs).values({ jobId, seq, message: redactSecrets(redactJob(jobId, message)).slice(0, 20_000), level, ts: ctx.clock.now() });
}

// ---------------------------------------------------------------------------
// The runner.
// ---------------------------------------------------------------------------
export interface RunnerOptions {
  maxConcurrent?: number;
  leaseMs?: number;
  /** Real milliseconds between in-step polls; tests make this 0. */
  pollScale?: number;
  /** Item 44: how much of a step's asked-for wait to keep (the demo keeps a tenth, D-206). */
  waitScale?: number;
}

export class JobRunner {
  readonly instanceId = crypto.randomUUID();
  private readonly active = new Map<string, Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly maxConcurrent: number;
  private readonly leaseMs: number;
  readonly pollScale: number;
  readonly waitScale: number;

  constructor(private readonly ctx: AppContext, opts: RunnerOptions = {}) {
    this.maxConcurrent = opts.maxConcurrent ?? 2;
    this.leaseMs = opts.leaseMs ?? 5 * 60_000;
    this.pollScale = opts.pollScale ?? 1;
    this.waitScale = opts.waitScale ?? 1;
  }

  start(intervalMs = 5000) {
    this.timer = setInterval(() => void this.tick().catch((e) => this.ctx.log.error('job runner tick failed', { err: errorMessage(e) })), intervalMs);
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    // Jobs mid-step keep their lease until it expires; they resume after restart.
  }

  /** Claims and starts as many runnable jobs as capacity allows. */
  async tick(): Promise<void> {
    if (this.stopped) return;
    await this.expireUnstarted();
    while (this.active.size < this.maxConcurrent) {
      const job = await this.claim();
      if (!job) break;
      const p = this.drive(job.id).finally(() => this.active.delete(job.id));
      this.active.set(job.id, p);
    }
  }

  /** For tests: drive the runner until nothing is runnable or every job waits. */
  async drain(maxRounds = 50): Promise<void> {
    for (let i = 0; i < maxRounds; i++) {
      await this.tick();
      if (!this.active.size) return;
      await Promise.all([...this.active.values()]);
    }
  }

  private async expireUnstarted() {
    const now = this.ctx.clock.now();
    // Item 59c: the jobs this statement cancelled, and only those, get their steps skipped, in the same transaction.
    const expired = await this.ctx.db.transaction(async (tx) => {
      const rows = await tx.update(jobs)
        .set({ status: 'cancelled', summary: 'The maintenance window closed before the job could start', finishedAt: now })
        .where(and(inArray(jobs.status, ['queued']), isNull(jobs.startedAt), lt(jobs.notAfter, now)))
        .returning({ id: jobs.id });
      if (rows.length) {
        await tx.update(jobSteps).set({ status: 'skipped' })
          .where(and(inArray(jobSteps.jobId, rows.map((r) => r.id)), eq(jobSteps.status, 'pending')));
      }
      return rows;
    });
    for (const j of expired) await jobLog(this.ctx, j.id, null, 'Not started before the window closed; the next window gets a new job');
  }

  /**
   * Item 59c (D-222): every write the runner makes to a job it drives, or to one of its steps, holds only while the
   * job is still running under this runner's lease. Another writer that came first (a second runner after a lost
   * lease) is never overwritten: the runner stops driving instead.
   */
  private holds(jobId: string) {
    return and(eq(jobs.id, jobId), eq(jobs.status, 'running'), eq(jobs.leaseOwner, this.instanceId));
  }
  private stepHolds(jobId: string, stepId: string, from: Array<'pending' | 'running'>) {
    return and(eq(jobSteps.id, stepId), inArray(jobSteps.status, from),
      sql`EXISTS (SELECT 1 FROM jobs h WHERE h.id = ${jobId} AND h.status = 'running' AND h.lease_owner = ${this.instanceId})`);
  }

  private async claim(): Promise<JobRow | null> {
    const now = this.ctx.clock.now();
    const until = new Date(now.getTime() + this.leaseMs);
    // Item 58: a job type that runs alone (`exclusive`): no other job starts while one is queued or running, and
    // it starts only when no other job is running or waiting. A job that had started before may still resume and
    // finish (or the two would wait for each other); once the one that runs alone has started, there is none.
    const types = exclusiveJobTypes();
    const alone = types.length ? sql.join(types.map((t) => sql`${t}`), sql`, `) : null;
    // Item 62 (the review): never a job this runner is still driving. Its lease can run out while a step is still in
    // flight (the database away for minutes, the clock stepping forward); claimed again by the same runner, both drive
    // loops would hold the same lease and run the same step twice.
    const driving = [...this.active.keys()];
    const notMine = driving.length ? sql` AND j.id NOT IN (${sql.join(driving.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
    const exclusive = alone ? sql`
          AND (j.type IN (${alone}) OR j.started_at IS NOT NULL OR NOT EXISTS (
            SELECT 1 FROM jobs x WHERE x.type IN (${alone}) AND x.id <> j.id AND x.status IN ('queued', 'running', 'waiting')))
          AND (j.type NOT IN (${alone}) OR NOT EXISTS (
            SELECT 1 FROM jobs y WHERE y.id <> j.id AND y.started_at IS NOT NULL AND y.status IN ('running', 'waiting')))` : sql``;
    const res = await this.ctx.db.execute(sql`
      UPDATE jobs SET status = 'running', lease_owner = ${this.instanceId}, lease_until = ${until},
        started_at = coalesce(started_at, ${now})
      WHERE id = (
        SELECT j.id FROM jobs j
        WHERE j.status IN ('queued', 'running', 'waiting')
          AND (j.run_after IS NULL OR j.run_after <= ${now})
          -- Item 59a: a job that has not started never starts after its window closed, whatever ran first.
          AND (j.started_at IS NOT NULL OR j.not_after IS NULL OR j.not_after > ${now})${notMine}
          AND (j.lease_until IS NULL OR j.lease_until < ${now})
          AND (j.node_key IS NULL OR NOT EXISTS (
            SELECT 1 FROM jobs o WHERE o.node_key = j.node_key AND o.id <> j.id
              AND o.started_at IS NOT NULL AND o.status IN ('running', 'waiting')))
          -- One job at a time per machine (item 16): never two started jobs on one target and subject.
          AND NOT EXISTS (
            SELECT 1 FROM jobs m WHERE m.target_id = j.target_id AND m.subject = j.subject AND m.id <> j.id
              AND m.started_at IS NOT NULL AND m.status IN ('running', 'waiting'))${exclusive}
        ORDER BY j.created_at
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      ) AND status IN ('queued', 'running', 'waiting')
      RETURNING id`);
    const id = (res.rows[0] as { id?: string } | undefined)?.id;
    if (!id) return null;
    const [job] = await this.ctx.db.select().from(jobs).where(eq(jobs.id, id));
    return job ?? null;
  }

  private async extendLease(jobId: string) {
    await this.ctx.db.update(jobs).set({ leaseUntil: new Date(this.ctx.clock.now().getTime() + this.leaseMs) })
      .where(and(eq(jobs.id, jobId), eq(jobs.leaseOwner, this.instanceId)));
  }

  /** Runs the job's steps until it finishes, waits, or stops. */
  async drive(jobId: string): Promise<void> {
    const heartbeat = setInterval(() => void this.extendLease(jobId).catch(() => undefined), 30_000);
    try {
      for (;;) {
        const [job] = await this.ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
        if (!job || job.status !== 'running' || job.leaseOwner !== this.instanceId) return;
        const proceed = await this.runNextStep(job);
        if (!proceed) return;
      }
    } catch (err) {
      // Item 66a: another runner has the job (this one's lease ran out): it drives it now, this one stops.
      if (err instanceof LostJob) {
        this.ctx.log.warn('another runner took the job over; this one stopped driving it', { jobId });
        return;
      }
      this.ctx.log.error('job crashed', { jobId, err: errorMessage(err) });
      await this.finish(jobId, 'failed', `Internal error: ${errorMessage(err)}`, errorMessage(err));
    } finally {
      clearInterval(heartbeat);
    }
  }

  /**
   * One transaction that holds only while this runner holds the job: `fn` returns false (or a write in it finds
   * nothing) and everything it wrote is undone. Item 63a: a failed step and what follows from it are written together.
   */
  private async held(fn: (tx: Writer) => Promise<boolean>): Promise<boolean> {
    try {
      return await this.ctx.db.transaction(async (tx) => {
        if (!(await fn(tx))) throw new NotHeld();
        return true;
      });
    } catch (err) {
      if (err instanceof NotHeld) return false;
      throw err;
    }
  }

  /**
   * Ends the job. `first` runs in the same transaction before the job's end (item 63a: the step that failed, the
   * safety net kept, the event), and `before` after it, before the job's last log lines.
   */
  private async finish(jobId: string, status: JobStatus, summary: string, error: string | null = null,
    opts: { first?: (tx: Writer) => Promise<boolean>; before?: () => Promise<void> } = {}) {
    const now = this.ctx.clock.now();
    // A job started in its maintenance window runs to its end: stopping an install halfway, or
    // skipping the health check and the rollback, would leave the machine worse off. The owner is
    // told when it ran past the window (item 29: on the lab, a Windows patch in a 15-minute window
    // finished 21 minutes after it closed, and nothing said so).
    const [row] = await this.ctx.db.select({ notAfter: jobs.notAfter, startedAt: jobs.startedAt, dryRun: jobs.dryRun }).from(jobs).where(eq(jobs.id, jobId));
    const late = status !== 'cancelled' && row?.notAfter && row.startedAt && !row.dryRun && now.getTime() - row.notAfter.getTime() >= 60_000
      ? Math.round((now.getTime() - row.notAfter.getTime()) / 60_000) : null;
    if (late !== null) summary = `${summary}; finished ${late} min after its maintenance window closed`;
    summary = redactSecrets(redactJob(jobId, summary));
    error = error === null ? null : redactSecrets(redactJob(jobId, error));
    // Item 59c: the job's end and its skipped steps are one transaction, and only while this runner holds the job.
    const won = await this.held(async (tx) => {
      if (opts.first && !(await opts.first(tx))) return false;
      const rows = await tx.update(jobs).set({ status, summary, error, finishedAt: now, leaseOwner: null, leaseUntil: null })
        .where(this.holds(jobId)).returning({ id: jobs.id });
      if (!rows.length) return false;
      await tx.update(jobSteps).set({ status: 'skipped', finishedAt: now })
        .where(and(eq(jobSteps.jobId, jobId), eq(jobSteps.status, 'pending')));
      return true;
    });
    if (!won) {
      this.ctx.log.warn('a job changed under the runner; it was not finished twice', { jobId, status });
      return false;
    }
    await opts.before?.();
    if (late !== null && row?.notAfter) {
      await jobLog(this.ctx, jobId, null, `The maintenance window closed at ${row.notAfter.toISOString().slice(11, 16)} UTC; the job had started in it and was finished, not stopped halfway (${late} min past the window)`, 'warn');
    }
    await jobLog(this.ctx, jobId, null, `Job ${status}: ${summary}`, status === 'succeeded' ? 'info' : 'warn');
    forgetJobSecrets(jobId);
    return true;
  }

  /** Returns false when the job should stop being driven for now. */
  private async runNextStep(job: JobRow): Promise<boolean> {
    const def = jobType(job.type);
    const steps = await this.ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, job.id)).orderBy(asc(jobSteps.seq));
    const row = steps.find((s) => s.status === 'pending' || s.status === 'running');
    const memo = { ...(job.memo ?? {}) };
    const now = this.ctx.clock.now();

    if (!row) {
      const fin = def.finish(memo, job);
      await this.finish(job.id, fin.status, fin.summary);
      return false;
    }
    const step = def.steps[row.seq];
    if (!step) throw new Error(`Job ${job.id} has step ${row.seq} that its type does not define`);

    // Item 59c: a step changes state only from the state it was read in, and only while this runner holds the job;
    // when the write finds neither, someone else has the job and this runner stops driving it.
    const stepWrite = async (db: Writer, values: Partial<typeof jobSteps.$inferInsert>, from: Array<'pending' | 'running'>) =>
      (await db.update(jobSteps).set(values).where(this.stepHolds(job.id, row.id, from)).returning({ id: jobSteps.id })).length > 0;
    const stepSet = (values: Partial<typeof jobSteps.$inferInsert>, from: Array<'pending' | 'running'>) => stepWrite(this.ctx.db, values, from);
    const memoWrite = async (db: Writer) => (await db.update(jobs).set({ memo }).where(this.holds(job.id)).returning({ id: jobs.id })).length > 0;
    const skip = async (reason: string) => stepSet({ status: 'skipped', finishedAt: now, output: { reason } }, ['pending', 'running']);
    if (job.dryRun && !step.inDryRun) return skip('dry run');
    if (step.when && !step.when(memo, job)) return skip('not needed');

    const [target] = await this.ctx.db.select().from(targets).where(eq(targets.id, job.targetId));
    if (!target) {
      await this.finish(job.id, 'failed', 'The target was removed');
      return false;
    }

    // Item 63c: a job begins to change its machine only inside its window. Checked right before the safety net and the
    // first step that changes the machine, on every resume too (having started is no exemption). Once a change is under
    // way the job finishes its chain, rollback included, whatever the time (D-190).
    const changeBegun = steps.some((s) => def.steps[s.seq]?.changesMachine && ['running', 'succeeded', 'failed'].includes(s.status));
    if (!job.dryRun && job.notAfter && now.getTime() >= job.notAfter.getTime() && row.status === 'pending' && !changeBegun
      && (step.changesMachine || step.key === 'safety_net')) {
      const closed = job.notAfter.toISOString().slice(11, 16);
      const next = job.trigger === 'policy' ? 'the next window gets a new job' : 'start it again, or plan it for the next window';
      await this.finish(job.id, 'cancelled', `The maintenance window closed at ${closed} UTC before anything was changed on the machine; nothing was done, and ${next}`, null, {
        before: () => jobLog(this.ctx, job.id, row.seq, `Not started: the maintenance window closed at ${closed} UTC, and ${row.title.toLowerCase()} would have been the first change; nothing was changed on the machine`, 'warn'),
      });
      return false;
    }
    // Item 63a: the last guard. Whatever an interrupted runner left behind, a job that promises a safety net never
    // begins to change its machine unless its safety net step succeeded and the net is recorded.
    if (step.changesMachine && def.needsSafetyNet?.(memo, job)) {
      const net = steps.find((s) => s.key === 'safety_net');
      if (!memo.safetyNet || net?.status !== 'succeeded') {
        const why = `No verified safety net is recorded for this job (its safety net step ${net ? `is ${net.status}` : 'is missing'}), so ${row.title.toLowerCase()} did not run and nothing was changed on the machine`;
        await this.finish(job.id, 'stopped', why, why, {
          first: async (tx) => {
            await keepSafetyNetsAfterTrouble(this.ctx, job.id, tx);
            await emitEvent(this.ctx, { type: 'safety_net_failed', severity: 'critical', title: `${target.name}: job stopped before any change`, body: why, jobId: job.id, targetId: job.targetId }, tx);
            return true;
          },
          before: () => jobLog(this.ctx, job.id, row.seq, why, 'error'),
        });
        return false;
      }
    }

    const { executor, zone } = await this.ctx.executors.forZone(target.zoneId);
    const { ref, guestProblem } = await refWithGuest(this.ctx, target, executor.id);
    const attempt = row.attempt + 1;
    const started = await stepSet({
      status: 'running', attempt, startedAt: row.startedAt ?? now, zoneId: zone.id, executor: executor.id,
    }, [row.status === 'running' ? 'running' : 'pending']);
    if (!started) return false;
    if (attempt === 1) await jobLog(this.ctx, job.id, row.seq, `${row.title} (zone ${zone.name}, executor ${executor.id})`);
    else await jobLog(this.ctx, job.id, row.seq, `${row.title}: continuing (attempt ${attempt})`);

    const ctx = this.ctx;
    const io: JobIO = {
      jobId: job.id,
      dryRun: job.dryRun,
      attempt,
      params: job.params,
      memo,
      // Item 66a: a runner that finds it no longer holds the job stops driving it (LostJob), instead of going on.
      saveMemo: async () => {
        if (!(await memoWrite(ctx.db))) throw new LostJob(job.id);
      },
      log: (line: string) => jobLog(ctx, job.id, row.seq, line),
      now: () => ctx.clock.now(),
      sleep: (ms: number) => new Promise((r) => setTimeout(r, ms * this.pollScale)),
    };
    const sctx: StepContext = {
      ctx, job, target, executor, ref, guestProblem, io, attempt,
      emit: (e) => emitEvent(ctx, { ...e, jobId: job.id, targetId: job.targetId }),
      setPlan: async (plan) => {
        const rows = await ctx.db.update(jobs).set({ plan }).where(this.holds(job.id)).returning({ id: jobs.id });
        if (!rows.length) throw new LostJob(job.id);
      },
    };

    let outcome: StepOutcome | void;
    try {
      outcome = await step.run(sctx);
    } catch (err) {
      if (err instanceof LostJob) throw err;
      const message = redactSecrets(redactJob(job.id, errorMessage(err)));
      const failedAt = this.ctx.clock.now();
      const failStep = (tx: Writer) => stepWrite(tx, { status: 'failed', finishedAt: failedAt, error: message }, ['running']);
      // "Preflight failed: Preflight failed: ..." reads badly; name the step only once.
      const named = message.startsWith(`${row.title} failed`) ? message : `${row.title} failed: ${message}`;
      const logNamed = () => jobLog(this.ctx, job.id, row.seq, named, 'error');
      // Item 63a: the step's failure and its consequence are one transaction, written only while this runner holds
      // the job. A runner that dies after it leaves a job that a successor reads the same way: stopped or failed with
      // the rest skipped, or the error recorded for the rollback; never a failed step with the job still going on.
      if (err instanceof StopJob) {
        await this.finish(job.id, 'stopped', firstLine(message), message, {
          first: async (tx) => {
            if (!(await memoWrite(tx)) || !(await failStep(tx))) return false;
            await keepSafetyNetsAfterTrouble(this.ctx, job.id, tx);
            await emitEvent(this.ctx, { type: err.eventType, severity: 'critical', title: `${target.name}: job stopped`, body: message, jobId: job.id, targetId: job.targetId }, tx);
            return true;
          },
          before: logNamed,
        });
        return false;
      }
      if (step.onError === 'continue') {
        memo[`${step.key}Error`] = message;
        if (!(await this.held(async (tx) => (await memoWrite(tx)) && (await failStep(tx))))) return false;
        await logNamed();
        return true;
      }
      // A failed job skips its clean-up step, which kept the safety net longer: keep it here, since
      // after a failed rollback it may be the owner's only way back (found in review).
      const event: EventInput = step.key === 'rollback'
        // A rollback that failed leaves the target in a state nobody chose (stopped, or still
        // changed): always mailed at once, never only in the weekly mail (item 29: on the lab a
        // refused restore left a VM stopped and raised only an unmailed "job failed").
        ? {
          type: 'rollback_failed', severity: 'critical', title: `${target.name}: rollback failed`,
          body: `${named}\n\nThe job could not put ${target.name} back. Check it now: it may be stopped, or still have the change that failed. The job page has the whole log.`,
        }
        : step.key === 'recheck'
          // The rollback ran but the guest never answered again: as urgent as a failed rollback.
          ? {
            type: 'rollback_failed', severity: 'critical', title: `${target.name}: not back after the rollback`,
            body: `${named}\n\nThe job rolled ${target.name} back, but it did not come back. Check it now: it may not have started. Its safety net is kept for a week. The job page has the whole log.`,
          }
          : { type: 'job_failed', severity: 'warning', title: `${target.name}: ${def.title} failed`, body: named };
      await this.finish(job.id, 'failed', firstLine(named), message, {
        first: async (tx) => {
          if (!(await memoWrite(tx)) || !(await failStep(tx))) return false;
          await keepSafetyNetsAfterTrouble(this.ctx, job.id, tx);
          await emitEvent(this.ctx, { ...event, jobId: job.id, targetId: job.targetId }, tx);
          return true;
        },
        before: logNamed,
      });
      return false;
    }

    const out = outcome ?? { kind: 'done' as const };
    if (out.kind === 'wait') {
      const runAfter = new Date(this.ctx.clock.now().getTime() + Math.round(out.ms * this.waitScale));
      const waiting = await this.ctx.db.update(jobs).set({ status: 'waiting', runAfter, leaseOwner: null, leaseUntil: null, memo })
        .where(this.holds(job.id)).returning({ id: jobs.id });
      if (waiting.length && (attempt === 1 || attempt % 10 === 0)) await jobLog(this.ctx, job.id, row.seq, `Waiting: ${out.reason}`);
      return false;
    }
    const failed = out.kind === 'done' && out.failed ? redactSecrets(redactJob(job.id, out.failed)) : null;
    // The step's end and what it noted are one write too (item 63a).
    const ended = await this.held(async (tx) => (await memoWrite(tx)) && (await stepWrite(tx, {
      status: out.kind === 'skip' ? 'skipped' : failed ? 'failed' : 'succeeded',
      finishedAt: this.ctx.clock.now(),
      output: out.kind === 'skip' ? { reason: out.reason } : (out.output ?? null),
      ...(failed ? { error: failed } : {}),
    }, ['running'])));
    if (!ended) return false;
    if (failed) await jobLog(this.ctx, job.id, row.seq, `${row.title} found a problem: ${failed}`, 'warn');
    return true;
  }
}

/** Item 66a: thrown inside a step when this runner no longer holds its job; the runner stops driving it. */
export class LostJob extends Error {
  constructor(jobId: string) {
    super(`Job ${jobId} is held by another runner now`);
  }
}

/** Undoes a transaction of the runner that found the job no longer held (never seen outside `held`). */
class NotHeld extends Error {}

/** The words for a cancel that came too late: the job had started, and finishes its chain. */
export const CANCEL_TOO_LATE = 'This job has already started, so it was not cancelled: it runs its chain to the end, with its health check and, if that fails, the rollback to its safety net. Its page says how it ended.';

/**
 * A job is cancelled by the owner. Item 59c (D-222): the cancel decides in one statement, conditional on the job not
 * having started, and skips the steps in the same transaction only when it won. A runner that claimed the job a moment
 * before wins instead, and the job runs to its end; a cancel can never stop a job between its snapshot and its check.
 */
export async function cancelJob(ctx: AppContext, jobId: string) {
  const won = await ctx.db.transaction(async (tx) => {
    const rows = await tx.update(jobs).set({ status: 'cancelled', summary: 'Cancelled by the owner', finishedAt: ctx.clock.now() })
      .where(and(eq(jobs.id, jobId), inArray(jobs.status, ['queued', 'awaiting_approval']), isNull(jobs.startedAt)))
      .returning({ id: jobs.id });
    if (!rows.length) return false;
    await tx.update(jobSteps).set({ status: 'skipped' }).where(and(eq(jobSteps.jobId, jobId), eq(jobSteps.status, 'pending')));
    return true;
  });
  if (won) return;
  const [job] = await ctx.db.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new Error('Job not found');
  if (TERMINAL.includes(job.status)) throw new Error(`This job has already ended (${job.status.replace('_', ' ')}); there is nothing to cancel`);
  throw new Error(CANCEL_TOO_LATE);
}
