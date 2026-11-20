// Turns policy into jobs (item 7): every few minutes, for each subject whose
// updates are due and whose ring window is open, create a job unless one is
// already active. The first job against a target is a dry run. Rings in approve
// mode create the job awaiting approval and tell the owner.
import { and, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { AppContext } from '../context';
import crypto from 'node:crypto';
import { inventoryItems, jobs, pendingUpdates, rings, safetyNets, targets } from '../db/schema';
import { CONTAINER_UPDATE } from './container';
import { evaluateAll } from '../services/rings';
import { nextWindowStart, windowContaining } from '../policy/policy';
import { ACTIVE, createJob, emitEvent, type JobRow } from './engine';
import { PATCH } from './patch';
import { refFor, type TargetRow } from '../services/targets';
import { errorMessage } from '../lib/log';
import { audit } from '../lib/audit';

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

export async function planPolicyJobs(ctx: AppContext): Promise<PlannedJob[]> {
  const now = ctx.clock.now();
  const planned: PlannedJob[] = [];
  const subjects = (await evaluateAll(ctx)).filter((s) => s.subjectType === 'target' && (s.kind === 'linux' || s.kind === 'windows'));
  const ringRows = await ctx.db.select().from(rings);

  for (const s of subjects) {
    if (s.evaluation.status !== 'due' && s.evaluation.status !== 'overdue') continue;
    const ring = ringRows.find((r) => r.id === s.ringId);
    if (!ring) continue;
    const windowStart = windowContaining(ring.window, now);
    if (!windowStart) continue;
    if (await hasActiveJob(ctx, s.id)) continue;
    const [target] = await ctx.db.select().from(targets).where(eq(targets.id, s.id));
    if (!target?.lastOkAt || !target.credentialId) continue;

    const windowEnd = new Date(windowStart.getTime() + ring.window.durationMinutes * 60_000);
    // A rolled-back version is not retried automatically: skip when the last job rolled back
    // and nothing new appeared since. A stopped job (no safety net, failed preflight) is
    // retried in the next window, so fixing the cause is enough.
    const [last] = await ctx.db.select().from(jobs).where(and(eq(jobs.targetId, s.id), eq(jobs.type, PATCH), eq(jobs.dryRun, false)))
      .orderBy(desc(jobs.createdAt)).limit(1);
    if (last && last.status === 'rolled_back') {
      const newest = Math.max(...s.evaluation.due.map((u) => u.firstSeenAt.getTime()));
      if (newest <= last.createdAt.getTime()) continue;
    }

    try {
      const dryRun = await needsFirstDryRun(ctx, s.id, PATCH);
      const approval = ring.mode === 'approve' && !dryRun;
      const job = await createJob(ctx, {
        type: PATCH,
        target,
        dryRun,
        trigger: 'policy',
        params: { ring: ring.name, updates: s.evaluation.due.map((u) => u.name) },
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
      // A digest that was rolled back is not tried again automatically.
      const [last] = await ctx.db.select().from(jobs)
        .where(and(eq(jobs.targetId, hostId), eq(jobs.subject, s.name), eq(jobs.type, CONTAINER_UPDATE), eq(jobs.dryRun, false)))
        .orderBy(desc(jobs.createdAt)).limit(1);
      if (last?.status === 'rolled_back') {
        const triedDigest = (last.memo as { registryDigest?: string }).registryDigest;
        const [pending] = await ctx.db.select({ v: pendingUpdates.newVersion }).from(pendingUpdates)
          .where(and(eq(pendingUpdates.targetId, hostId), eq(pendingUpdates.subject, s.name), isNull(pendingUpdates.resolvedAt))).limit(1);
        if (!pending || pending.v === triedDigest) continue;
      }
      try {
        const dryRun = await needsFirstDryRun(ctx, hostId, CONTAINER_UPDATE);
        const approval = ring.mode === 'approve' && !dryRun;
        const job = await createJob(ctx, {
          type: CONTAINER_UPDATE, target: host, subject: s.name, dryRun, trigger: 'policy', createdBy: null, groupId,
          params: { container: s.name, ring: ring.name, hostSnapshot: first && !!host.settings.snapshotHostBeforeBatch, updates: newest },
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

/** Approving sets the job to run in the next window of its ring (or now). */
export async function approveJob(ctx: AppContext, userId: string, jobId: string, runNow: boolean) {
  const [job] = await ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new Error('Job not found');
  if (job.status !== 'awaiting_approval') throw new Error('This job is not waiting for approval');
  const [target] = await ctx.db.select().from(targets).where(eq(targets.id, job.targetId));
  let runAfter: Date | null = null;
  let notAfter: Date | null = null;
  if (!runNow && target?.ringId) {
    const [ring] = await ctx.db.select().from(rings).where(eq(rings.id, target.ringId));
    if (ring) {
      runAfter = nextWindowStart(ring.window, ctx.clock.now());
      notAfter = new Date(runAfter.getTime() + ring.window.durationMinutes * 60_000);
    }
  }
  await ctx.db.update(jobs).set({ status: 'queued', approvedBy: userId, approvedAt: ctx.clock.now(), runAfter, notAfter }).where(eq(jobs.id, jobId));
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
