// Turns policy into jobs (item 7): every few minutes, for each subject whose
// updates are due and whose ring window is open, create a job unless one is
// already active. The first job against a target is a dry run. Rings in approve
// mode create the job awaiting approval and tell the owner.
import { and, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { AppContext } from '../context';
import crypto from 'node:crypto';
import { inventoryItems, jobs, pendingUpdates, rings, safetyNets, targets } from '../db/schema';
import { CONTAINER_UPDATE } from './container';
import { evaluateAll, type SubjectPolicy } from '../services/rings';
import { nextWindowStart, windowContaining } from '../policy/policy';
import { ACTIVE, createJob, emitEvent, type JobRow } from './engine';
import { PATCH } from './patch';
import { refFor, type TargetRow } from '../services/targets';
import { errorMessage } from '../lib/log';
import { audit } from '../lib/audit';
import { selfUpdateActive } from '../services/self-update';

/** Jobs on guests of the same Proxmox node share a key and never overlap. */
export async function nodeKeyFor(ctx: AppContext, target: TargetRow): Promise<string | null> {
  if (!target.guestItemId) return null;
  const [g] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.id, target.guestItemId));
  return g ? `${g.targetId}:${String(g.data.node ?? '')}` : null;
}

/** True when this target has never had a successful patch job (real or dry run). */
export async function needsFirstDryRun(ctx: AppContext, targetId: string, type: string): Promise<boolean> {
  const prior = await ctx.db.select({ id: jobs.id }).from(jobs)
    .where(and(eq(jobs.targetId, targetId), eq(jobs.type, type), eq(jobs.status, 'succeeded'))).limit(1);
  return prior.length === 0;
}

export async function hasActiveJob(ctx: AppContext, targetId: string, subject = ''): Promise<JobRow | null> {
  const [j] = await ctx.db.select().from(jobs)
    .where(and(eq(jobs.targetId, targetId), eq(jobs.subject, subject), inArray(jobs.status, ACTIVE))).limit(1);
  return j ?? null;
}

export interface PlannedJob {
  targetId: string;
  jobId: string;
  dryRun: boolean;
  awaitingApproval: boolean;
}

/**
 * Item 54: what the planner decides for each Linux and Windows target at one moment: the same rules make the
 * jobs now (planPolicyJobs) and show the plan ahead (services/plan-ahead.ts), so the plan can never say something
 * the planner would not do. `skip` says why a due target gets no job in an open window. `dryRunDone` and `active`
 * let the plan ahead assume what earlier windows of its own plan did; left out, the database answers.
 */
export interface PatchDecision {
  subject: SubjectPolicy;
  ring: typeof rings.$inferSelect;
  target: TargetRow | null;
  windowStart: Date;
  windowEnd: Date;
  dryRun: boolean;
  approval: boolean;
  skip: string | null;
}
export async function decidePatchJobs(ctx: AppContext, at: Date, opts: { subjects?: SubjectPolicy[]; dryRunDone?: Set<string>; ignoreActive?: boolean } = {}): Promise<PatchDecision[]> {
  const subjects = (opts.subjects ?? await evaluateAll(ctx, at)).filter((s) => s.subjectType === 'target' && (s.kind === 'linux' || s.kind === 'windows'));
  const ringRows = await ctx.db.select().from(rings);
  const out: PatchDecision[] = [];
  for (const s of subjects) {
    if (s.evaluation.status !== 'due' && s.evaluation.status !== 'overdue') continue;
    const ring = ringRows.find((r) => r.id === s.ringId);
    if (!ring) continue;
    const windowStart = windowContaining(ring.window, at);
    if (!windowStart) continue;
    const windowEnd = new Date(windowStart.getTime() + ring.window.durationMinutes * 60_000);
    const base = { subject: s, ring, windowStart, windowEnd, dryRun: false, approval: false };
    const active = opts.ignoreActive ? null : await hasActiveJob(ctx, s.id);
    if (active) {
      out.push({ ...base, target: null, skip: active.status === 'awaiting_approval' ? 'a job already waits for your approval' : 'a job is already queued or running' });
      continue;
    }
    const [target] = await ctx.db.select().from(targets).where(eq(targets.id, s.id));
    if (!target?.lastOkAt || !target.credentialId) {
      out.push({ ...base, target: target ?? null, skip: !target?.credentialId ? 'it has no credential' : 'its connection test has never passed' });
      continue;
    }
    // Versions rolled back earlier are held (item 18b) and never count as due, so only
    // other or newer updates create a job. A stopped job (no safety net, failed preflight)
    // is retried in the next window, so fixing the cause is enough.
    const dryRun = opts.dryRunDone ? !opts.dryRunDone.has(s.id) : await needsFirstDryRun(ctx, s.id, PATCH);
    out.push({ ...base, target, dryRun, approval: ring.mode === 'approve' && !dryRun, skip: null });
  }
  return out;
}

export async function planPolicyJobs(ctx: AppContext): Promise<PlannedJob[]> {
  const now = ctx.clock.now();
  // Item 56: while the app updates itself nothing new starts (a rollback of its VM would forget it).
  if (await selfUpdateActive(ctx)) return [];
  const planned: PlannedJob[] = [];
  const ringRows = await ctx.db.select().from(rings);

  for (const d of await decidePatchJobs(ctx, now)) {
    if (d.skip || !d.target) continue;
    const { subject: s, ring, target, windowEnd, dryRun, approval } = d;
    try {
      const job = await createJob(ctx, {
        type: PATCH,
        target,
        dryRun,
        trigger: 'policy',
        // Item 47: the due updates that came early because they fix a known exploited vulnerability.
        params: { ring: ring.name, [WINDOW_RING]: ring.id, updates: s.evaluation.due.map((u) => u.name), ...(ring.fastKev ? { knownExploited: s.evaluation.due.filter((u) => u.kev).map((u) => u.name) } : {}) },
        createdBy: null,
        awaitingApproval: approval,
        notAfter: approval ? null : windowEnd,
        nodeKey: await nodeKeyFor(ctx, target),
      });
      planned.push({ targetId: s.id, jobId: job.id, dryRun, awaitingApproval: approval });
      await audit(ctx, { userId: null, action: 'job.create', subjectType: 'job', subjectId: job.id, zoneId: target.zoneId, executor: job.executor, details: { type: PATCH, target: target.name, dryRun, trigger: 'policy' } });
      if (approval) {
        await emitEvent(ctx, {
          type: 'approval_needed', severity: 'warning', jobId: job.id, targetId: s.id,
          title: `${target.name}: updates wait for your approval`,
          body: `${s.evaluation.due.length} update(s) are due in ring ${ring.name}. Approve the job to run it in the next window.`,
          dedupeKey: `approval:${job.id}`,
        });
      }
    } catch (err) {
      ctx.log.error('could not create a policy job', { target: s.name, err: errorMessage(err) });
    }
  }
  planned.push(...await planContainerJobs(ctx, now, ringRows));
  return planned;
}

/** Containers due in an open window become one batch of jobs per Docker host. */
async function planContainerJobs(ctx: AppContext, now: Date, ringRows: Array<typeof rings.$inferSelect>): Promise<PlannedJob[]> {
  const planned: PlannedJob[] = [];
  const subjects = (await evaluateAll(ctx)).filter((s) => s.subjectType === 'container' && (s.evaluation.status === 'due' || s.evaluation.status === 'overdue'));
  const byHost = new Map<string, typeof subjects>();
  for (const s of subjects) byHost.set(s.targetId, [...(byHost.get(s.targetId) ?? []), s]);

  for (const [hostId, list] of byHost) {
    const [host] = await ctx.db.select().from(targets).where(eq(targets.id, hostId));
    if (!host?.lastOkAt || !host.credentialId) continue;
    const groupId = crypto.randomUUID();
    let first = true;
    for (const s of list) {
      const ring = ringRows.find((r) => r.id === s.ringId);
      if (!ring) continue;
      const windowStart = windowContaining(ring.window, now);
      if (!windowStart) continue;
      if (await hasActiveJob(ctx, hostId, s.name)) continue;
      const newest = s.evaluation.due.map((u) => u.id);
      // A digest rolled back earlier is held (item 18b) and never due; a newer digest is.
      try {
        const dryRun = await needsFirstDryRun(ctx, hostId, CONTAINER_UPDATE);
        const approval = ring.mode === 'approve' && !dryRun;
        const job = await createJob(ctx, {
          type: CONTAINER_UPDATE, target: host, subject: s.name, dryRun, trigger: 'policy', createdBy: null, groupId,
          params: { container: s.name, ring: ring.name, [WINDOW_RING]: ring.id, hostSnapshot: first && !!host.settings.snapshotHostBeforeBatch, updates: newest },
          awaitingApproval: approval,
          notAfter: approval ? null : new Date(windowStart.getTime() + ring.window.durationMinutes * 60_000),
          nodeKey: `docker:${hostId}`,
        });
        first = false;
        planned.push({ targetId: hostId, jobId: job.id, dryRun, awaitingApproval: approval });
        await audit(ctx, { userId: null, action: 'job.create', subjectType: 'job', subjectId: job.id, zoneId: host.zoneId, executor: job.executor, details: { type: CONTAINER_UPDATE, target: host.name, container: s.name, dryRun } });
        if (approval) {
          await emitEvent(ctx, {
            type: 'approval_needed', severity: 'warning', jobId: job.id, targetId: hostId,
            title: `${s.name} on ${host.name}: an image update waits for your approval`,
            body: `A newer image is due in ring ${ring.name}.`, dedupeKey: `approval:${job.id}`,
          });
        }
      } catch (err) {
        ctx.log.error('could not create a container job', { container: s.name, err: errorMessage(err) });
      }
    }
  }
  return planned;
}

/**
 * Item 59a (D-220): the ring whose window a job was planned in is stored on the job (`params.windowRingId`), and every
 * later decision about when it may run uses that ring, never one looked up again: for a container the job's target is
 * the Docker host, whose ring is not the container's, and a machine moved out of its ring kept a job that then ran at
 * once. Jobs made before this was stored, and jobs planned without a window (a schedule at a set time), fall back to
 * what the planner itself uses: a container's own ring, otherwise the machine's.
 */
export const WINDOW_RING = 'windowRingId';
export async function plannedRingId(ctx: AppContext, job: JobRow): Promise<string | null> {
  const stored = job.params?.[WINDOW_RING];
  if (typeof stored === 'string') return stored;
  if (job.type === CONTAINER_UPDATE && job.subject) {
    const [c] = await ctx.db.select({ ringId: inventoryItems.ringId }).from(inventoryItems)
      .where(and(eq(inventoryItems.targetId, job.targetId), eq(inventoryItems.kind, 'container'), eq(inventoryItems.name, job.subject), isNull(inventoryItems.vanishedAt)))
      .limit(1);
    return c?.ringId ?? null;
  }
  const [t] = await ctx.db.select({ ringId: targets.ringId }).from(targets).where(eq(targets.id, job.targetId));
  return t?.ringId ?? null;
}

/** Approving sets the job to run in the next window of the ring it was planned in, or now. */
export async function approveJob(ctx: AppContext, userId: string, jobId: string, runNow: boolean) {
  const [job] = await ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new Error('Job not found');
  if (job.status !== 'awaiting_approval') throw new Error('This job is not waiting for approval');
  let runAfter: Date | null = null;
  let notAfter: Date | null = null;
  if (!runNow) {
    // "For the next window" never becomes "now" because no window was found (item 59a).
    const ringId = await plannedRingId(ctx, job);
    const [ring] = ringId ? await ctx.db.select().from(rings).where(eq(rings.id, ringId)) : [];
    if (!ring) {
      throw new Error(ringId
        ? 'The ring this job was planned in has been deleted, so it has no maintenance window: approve it to run now, or cancel it'
        : 'This job has no maintenance window (its machine is in no ring): approve it to run now, or cancel it');
    }
    runAfter = nextWindowStart(ring.window, ctx.clock.now());
    notAfter = new Date(runAfter.getTime() + ring.window.durationMinutes * 60_000);
  }
  // Item 59c (D-222): only a job still waiting for approval is approved; a cancel that came first wins.
  const done = await ctx.db.update(jobs).set({ status: 'queued', approvedBy: userId, approvedAt: ctx.clock.now(), runAfter, notAfter })
    .where(and(eq(jobs.id, jobId), eq(jobs.status, 'awaiting_approval'))).returning({ id: jobs.id });
  if (!done.length) throw new Error('This job is not waiting for approval');
  await audit(ctx, { userId, action: 'job.approve', subjectType: 'job', subjectId: jobId, zoneId: job.zoneId, executor: job.executor, details: { runNow, runAfter: runAfter?.toISOString() ?? null } });
}

/** Deletes safety-net snapshots whose retention has passed. Never leaves them forever. */
export async function cleanupSafetyNets(ctx: AppContext): Promise<{ deleted: number; failed: number }> {
  const now = ctx.clock.now();
  const due = await ctx.db.select().from(safetyNets)
    .where(and(eq(safetyNets.kind, 'snapshot'), isNull(safetyNets.deletedAt), lt(safetyNets.expiresAt, now)));
  let deleted = 0;
  let failed = 0;
  for (const n of due) {
    // Not while a job on this target is still active (it may need to roll back).
    if (await hasActiveJob(ctx, n.targetId)) continue;
    try {
      const [hv] = await ctx.db.select().from(targets).where(eq(targets.id, n.hypervisorTargetId));
      if (!hv) throw new Error('The Proxmox target was removed');
      const { executor } = await ctx.executors.forZone(hv.zoneId);
      await executor.deleteSnapshot(refFor(hv), n.node, n.guestType, n.vmid, n.ref);
      await ctx.db.update(safetyNets).set({ deletedAt: now, deleteError: null }).where(eq(safetyNets.id, n.id));
      await audit(ctx, { userId: null, action: 'safety_net.delete', subjectType: 'target', subjectId: n.targetId, executor: executor.id, details: { snapshot: n.ref, vmid: n.vmid } });
      deleted++;
    } catch (err) {
      failed++;
      await ctx.db.update(safetyNets).set({ deleteError: errorMessage(err) }).where(eq(safetyNets.id, n.id));
    }
  }
  return { deleted, failed };
}
