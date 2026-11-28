// Container update jobs (item 8): one job per container, the same visible chain
// as patching. The safety net is the recorded configuration and image (and, if
// the host asks for it, a snapshot of the Docker host VM as a manual fallback).
// Rollback restores the image and configuration; it does not undo data changes
// inside volumes, and the UI says so.
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { pendingUpdates, safetyNets, targets } from '../db/schema';
import { holdUpdates } from '../services/rings';
import type { HealthResult, SafetyNet } from '../providers/types';
import { StopJob } from '../providers/guest-safety';
import { registerJobType, type StepDef } from './engine';
import { healthChecksFor, unhealthyText } from './patch';
import { getSetting } from '../services/settings';
import { collectTargetState } from '../services/state';
import { sentence } from '../lib/sentence';

export const CONTAINER_UPDATE = 'container_update';

const preflight: StepDef = {
  key: 'preflight',
  title: 'Preflight',
  inDryRun: true,
  async run(s) {
    const name = String(s.job.params.container ?? s.job.subject);
    if (s.target.kind !== 'docker') throw new StopJob('Container updates run on Docker host targets');
    if (s.job.params.hostSnapshot && s.guestProblem) {
      throw new StopJob(`A host snapshot was asked for, but the Docker host is ${s.guestProblem}`, 'safety_net_failed');
    }
    const lines = await s.executor.preflight(s.ref, s.io);
    for (const l of lines) await s.io.log(`${l.ok ? 'ok' : l.warning ? 'warning' : 'FAILED'}: ${l.name}: ${l.detail}`);
    const m = s.io.memo;
    const compose = m.compose as { project: string; service: string } | null;
    await s.setPlan({
      target: `${name} on ${s.target.name}`,
      checks: lines,
      updates: m.updateAvailable ? [{ name: String(m.image), from: m.runningDigest, to: m.registryDigest, security: false }] : [],
      safetyNet: `Recorded configuration and image of ${name}${s.job.params.hostSnapshot ? '; plus a snapshot of the Docker host VM (manual fallback)' : ''}`,
      apply: compose ? `Pull and recreate through compose project ${compose.project}, service ${compose.service}` : 'Pull, then recreate the container with identical configuration (the old one is kept until the new one is healthy)',
      health: ['running', 'not restarting', 'Docker healthcheck if the image defines one', ...(await healthChecksFor(s)).map((c) => `${c.kind} check`)],
      onFailure: compose ? 'Point the tag back at the recorded image and recreate through compose' : 'Restore the original container',
      volumes: 'Image rollback does not undo data changes inside volumes',
    });
    // Item 63f: a command check saved for a container (before the API refused them) is never run by the container's
    // health check, so the job would pass without it: stop here, before anything changes, and say what to change.
    const commands = (await healthChecksFor(s)).filter((c) => c.kind === 'command');
    if (commands.length) {
      const line = { name: 'Health checks', ok: false, detail: `${name} has ${commands.length === 1 ? 'a command check' : `${commands.length} command checks`}, and a command check is not run for a container: remove ${commands.length === 1 ? 'it' : 'them'} (DELETE /api/v1/health-checks/<id>) and add an HTTP or TCP check instead` };
      lines.push(line);
      await s.io.log(`FAILED: ${line.name}: ${line.detail}`);
    }
    const failed = lines.filter((l) => !l.ok && !l.warning);
    if (failed.length) throw new StopJob(`Preflight failed: ${failed.map((f) => `${f.name}: ${f.detail}`).join('; ')}`, 'preflight_failed');
    if (!m.updateAvailable) m.nothingToDo = true;
    // A digest held back after a rollback is not tried again until the owner releases it.
    const [heldRow] = await s.ctx.db.select({ id: pendingUpdates.id }).from(pendingUpdates).where(and(
      eq(pendingUpdates.targetId, s.target.id), eq(pendingUpdates.subject, name),
      eq(pendingUpdates.newVersion, String(m.registryDigest ?? '')), isNull(pendingUpdates.resolvedAt), isNotNull(pendingUpdates.heldAt),
    ));
    if (heldRow && m.updateAvailable) {
      await s.io.log(`The image ${String(m.registryDigest).slice(7, 19)} is held back after an earlier rollback; release the hold to try it again`);
      m.nothingToDo = true;
      m.heldBack = true;
    }
    return { kind: 'done', output: { checks: lines } };
  },
};

const safetyNet: StepDef = {
  key: 'safety_net',
  title: 'Safety net',
  when: (m) => !m.nothingToDo,
  async run(s) {
    const net = await s.executor.prepareSafetyNet(s.ref, s.io);
    s.io.memo.safetyNet = net;
    const host = net.ref.hostSnapshot as SafetyNet | null;
    if (host && s.ref.guest) {
      const g = s.ref.guest;
      await s.ctx.db.insert(safetyNets).values({
        jobId: s.job.id, targetId: s.target.id, hypervisorTargetId: g.hypervisor.target.id, node: g.node, vmid: g.vmid, guestType: g.type,
        kind: 'snapshot', ref: String(host.ref.name), createdAt: s.io.now(),
        expiresAt: new Date(s.io.now().getTime() + (await getSetting(s.ctx, 'patch.snapshotRetentionHours')) * 3600_000),
      });
    }
    await s.io.log(net.description);
    return { kind: 'done', output: { safetyNet: net.description } };
  },
};

const apply: StepDef = {
  key: 'apply',
  title: 'Update container',
  onError: 'continue',
  changesMachine: true,
  when: (m) => !m.nothingToDo,
  async run(s) {
    const res = await s.executor.applyUpdates(s.ref, s.io);
    s.io.memo.apply = res;
    if (!res.changed) s.io.memo.unchanged = true;
    return { kind: 'done', output: { summary: res.summary } };
  },
};

const health: StepDef = {
  key: 'health',
  title: 'Health check',
  when: (m) => !m.nothingToDo && !m.applyError && !m.unchanged,
  async run(s) {
    const res = await s.executor.healthCheck(s.ref, await healthChecksFor(s), s.io);
    for (const c of res.checks) await s.io.log(`${c.ok ? 'ok' : 'FAILED'}: ${c.name}: ${c.detail}`);
    // Give the container's own healthcheck time to report (starting > healthy).
    if (!res.ok && s.attempt < 4) return { kind: 'wait', ms: 30_000, reason: 'the container is not healthy yet, checking again' };
    s.io.memo.health = res;
    if (!res.ok) s.io.memo.unhealthy = true;
    return { kind: 'done', output: { ok: res.ok, checks: res.checks }, failed: res.ok ? undefined : unhealthyText(res) };
  },
};

const rollback: StepDef = {
  key: 'rollback',
  title: 'Restore the previous image',
  when: (m) => !m.nothingToDo && !!(m.applyError || m.unhealthy),
  async run(s) {
    await s.io.log(`Restoring because ${String(s.io.memo.applyError ?? 'the health check failed')}`);
    await s.executor.rollback(s.ref, s.io.memo.safetyNet as SafetyNet, s.io);
    s.io.memo.rolledBack = true;
    return { kind: 'done' };
  },
};

const recheck: StepDef = {
  key: 'recheck',
  title: 'Health check after restore',
  when: (m) => !!m.rolledBack,
  async run(s) {
    const res = await s.executor.healthCheck(s.ref, await healthChecksFor(s), s.io);
    // Logged like the first check, so the log tells the whole story (item 19).
    for (const c of res.checks) await s.io.log(`${c.ok ? 'ok' : 'FAILED'}: ${c.name}: ${c.detail}`);
    if (!res.ok && s.attempt < 4) return { kind: 'wait', ms: 30_000, reason: 'waiting for the restored container' };
    s.io.memo.recheck = res;
    return { kind: 'done', output: { ok: res.ok, checks: res.checks }, failed: res.ok ? undefined : `Still not healthy after the restore. ${unhealthyText(res)}` };
  },
};

const cleanup: StepDef = {
  key: 'cleanup',
  title: 'Clean up',
  async run(s) {
    const m = s.io.memo;
    const name = String(s.job.params.container ?? s.job.subject);
    if (m.rolledBack) {
      // Hold back exactly this digest (item 18b); a newer digest is offered normally.
      const rows = await s.ctx.db.select({ id: pendingUpdates.id }).from(pendingUpdates).where(and(
        eq(pendingUpdates.targetId, s.target.id), eq(pendingUpdates.subject, name),
        eq(pendingUpdates.newVersion, String(m.registryDigest ?? '')), isNull(pendingUpdates.resolvedAt),
      ));
      await holdUpdates(s.ctx, s.job.id, rows.map((r) => r.id));
      const ok = (m.recheck as HealthResult | undefined)?.ok;
      await s.emit({
        type: 'rollback_performed', severity: 'critical', title: `${name} on ${s.target.name}: update rolled back`,
        body: `${m.applyError ? sentence(`Updating failed: ${m.applyError}`) : 'The new image failed its health check.'} The previous image was restored and the container ${ok ? 'is healthy again' : 'is STILL NOT HEALTHY: look at it now'}. Data changes inside volumes are not undone. This exact image digest is held back; a newer digest is offered normally.`,
      });
    } else if (!m.nothingToDo && !m.unchanged && !m.applyError) {
      await s.executor.maintenance(s.ref, 'finish-container', { container: name }).catch((e) => s.io.log(`Could not remove the kept old container: ${(e as Error).message}`));
    }
    const [target] = await s.ctx.db.select().from(targets).where(eq(targets.id, s.target.id));
    if (target) await collectTargetState(s.ctx, target, { force: false }).catch(() => undefined);
    return { kind: 'done' };
  },
};

registerJobType({
  type: CONTAINER_UPDATE,
  title: 'Container update',
  steps: [preflight, safetyNet, apply, health, rollback, recheck, cleanup],
  // The recorded configuration and image (item 63a: checked again right before the update).
  needsSafetyNet: () => true,
  finish(m, job) {
    if (job.dryRun) return { status: 'succeeded', summary: 'Dry run: preflight passed; the plan is ready' };
    if (m.heldBack) return { status: 'succeeded', summary: 'The newer image is held back after an earlier rollback' };
    if (m.nothingToDo) return { status: 'succeeded', summary: 'The image is current' };
    if (m.unchanged) return { status: 'succeeded', summary: 'The pulled image is the one already running' };
    if (m.rolledBack) return { status: 'rolled_back', summary: `Previous image restored${(m.recheck as HealthResult | undefined)?.ok ? '; healthy again' : '; still unhealthy'}` };
    return { status: 'succeeded', summary: 'Updated to the new image; healthy' };
  },
});
