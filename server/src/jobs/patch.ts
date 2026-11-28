// The patch job type for Linux and Windows guests (item 7): preflight, safety
// net, apply, reboot, health check, rollback on failure, re-check, cleanup.
// Nothing changes on a target until a safety net exists (the product's one rule).
import { and, eq, isNull } from 'drizzle-orm';
import { healthChecks, jobs, pendingUpdates, safetyNets, targetStates, targets } from '../db/schema';
import type { HealthCheckDef, HealthResult, SafetyNet } from '../providers/types';
import { StopJob } from '../providers/guest-safety';
import { registerJobType, type StepContext, type StepDef } from './engine';
import { getSetting } from '../services/settings';
import { collectTargetState } from '../services/state';
import { holdUpdates } from '../services/rings';
import { sentence } from '../lib/sentence';
import { safetyNetPlanText } from './story';

export const PATCH = 'patch';

const minutes = (n: number) => n * 60_000;

export async function healthChecksFor(s: StepContext): Promise<HealthCheckDef[]> {
  const rows = await s.ctx.db.select().from(healthChecks).where(and(eq(healthChecks.targetId, s.target.id), eq(healthChecks.subject, s.job.subject)));
  return rows.map((r) => ({ id: r.id, kind: r.kind, ...r.config }) as HealthCheckDef);
}

/** True when this target is the backup server: PBS is never its own safety net. */
export async function isBackupServer(s: StepContext): Promise<boolean> {
  if ((s.target.settings.roles ?? []).includes('pbs')) return true;
  const pkgs = await s.ctx.db.select({ name: pendingUpdates.name }).from(pendingUpdates).where(eq(pendingUpdates.targetId, s.target.id));
  if (pkgs.some((p) => p.name.startsWith('proxmox-backup-server'))) return true;
  return /\bpbs\b|backup-server/i.test(s.target.name) || /proxmox backup server/i.test(String(s.target.facts?.os ?? ''));
}

/** Domain controllers: count DCs of the same domain among the targets. */
export async function otherDomainControllers(s: StepContext): Promise<string[]> {
  const facts = s.target.facts ?? {};
  if (!facts.domainController || !facts.domain) return [];
  const all = await s.ctx.db.select({ id: targets.id, name: targets.name, facts: targets.facts }).from(targets);
  return all.filter((t) => t.id !== s.target.id && t.facts?.domainController && String(t.facts?.domain).toLowerCase() === String(facts.domain).toLowerCase()).map((t) => t.name);
}

/**
 * The plan lists what is pending now: every patch job collects the target's state first
 * (D-158: on the lab, a target added a minute earlier had never been collected, so its dry
 * run planned nothing and a real job would have ended "Nothing to install" with 125 updates
 * pending; and a VM rolled back by hand minutes after a collection has its updates pending
 * again although the last list says "up to date", so no freshness window is trusted).
 */
async function freshState(s: StepContext): Promise<void> {
  const [st] = await s.ctx.db.select().from(targetStates).where(eq(targetStates.targetId, s.target.id));
  const age = st?.collectedAt ? s.io.now().getTime() - st.collectedAt.getTime() : null;
  await s.io.log(age === null ? 'Collecting the pending updates now (never collected before)' : `Collecting the pending updates now (last collected ${Math.round(age / 60_000)} min ago)`);
  const r = await collectTargetState(s.ctx, s.target);
  if (!r.ok) await s.io.log(`warning: collecting the pending updates failed (${r.error}); the plan uses the last list known`);
}

const preflight: StepDef = {
  key: 'preflight',
  title: 'Preflight',
  inDryRun: true,
  async run(s) {
    const { io } = s;
    const lines: Array<{ name: string; ok: boolean; detail: string; warning?: boolean }> = [];
    if (s.target.kind !== 'linux' && s.target.kind !== 'windows') throw new StopJob(`Patch jobs are for Linux and Windows guests, not ${s.target.kind} targets`);
    if (s.guestProblem) {
      throw new StopJob(`No safety net is possible: this machine is ${s.guestProblem}. Link it to its Proxmox guest (Machines, its page, Edit) so a snapshot can be taken.`, 'safety_net_failed');
    }

    // Decided before the provider checks, because its safety-net check uses them.
    const pbs = await isBackupServer(s);
    io.memo.allowBackup = !pbs;
    io.memo.backupStorage = (await getSetting(s.ctx, 'patch.backupStorage')) || null;

    // The provider checks reachability, free disk, the safety net and its own needs (Windows helper).
    lines.push(...await s.executor.preflight(s.ref, io));

    // No other job on the same node (the runner also enforces this).
    if (s.job.nodeKey) {
      const others = await s.ctx.db.select({ id: jobs.id }).from(jobs)
        .where(and(eq(jobs.nodeKey, s.job.nodeKey), eq(jobs.status, 'running')));
      const busy = others.filter((o) => o.id !== s.job.id);
      lines.push({ name: 'Node free', ok: busy.length === 0, detail: busy.length ? 'Another job is running on this node' : `No other job on ${s.ref.guest?.node}` });
    }

    if (pbs) lines.push({ name: 'Backup server', ok: true, warning: true, detail: 'This is the backup server: only a Proxmox snapshot can be its safety net' });

    const dcs = await otherDomainControllers(s);
    io.memo.noAutoRollback = dcs.length > 0;
    if (dcs.length) {
      lines.push({ name: 'Domain controllers', ok: true, warning: true, detail: `Other DCs in ${s.target.facts.domain}: ${dcs.join(', ')}. A failed DC is not rolled back automatically (USN rollback risk); you will be asked.` });
    } else if (s.target.facts?.domainController) {
      lines.push({ name: 'Domain controller', ok: true, detail: 'Single DC: snapshot rollback is safe on Proxmox (VM-GenerationID)' });
    }

    await freshState(s);
    const open = await s.ctx.db.select().from(pendingUpdates)
      .where(and(eq(pendingUpdates.targetId, s.target.id), eq(pendingUpdates.subject, ''), isNull(pendingUpdates.resolvedAt)));
    // Exact versions held back after an earlier rollback are excluded from this run (item 18b).
    const pending = open.filter((p) => !p.heldAt);
    const held = open.filter((p) => p.heldAt);
    io.memo.updates = pending.map((p) => p.name);
    io.memo.updateIds = pending.map((p) => p.id);
    io.memo.hold = held.map((p) => ({ name: p.name, version: p.newVersion }));
    if (held.length) lines.push({ name: 'Held back', ok: true, warning: true, detail: `Not installed because an earlier job rolled them back: ${held.map((h) => `${h.name} ${h.newVersion}`).join(', ')}` });
    const checks = await healthChecksFor(s);

    const failed = lines.filter((l) => !l.ok && !l.warning);
    for (const l of lines) await io.log(`${l.ok ? 'ok' : l.warning ? 'warning' : 'FAILED'}: ${l.name}: ${l.detail}`);
    const retention = await getSetting(s.ctx, 'patch.snapshotRetentionHours');
    await s.setPlan({
      target: s.target.name,
      checks: lines,
      updates: pending.map((p) => ({ name: p.name, from: p.currentVersion, to: p.newVersion, security: p.security })),
      heldBack: held.map((p) => ({ name: p.name, version: p.newVersion })),
      safetyNet: safetyNetPlanText(s.ref.guest!, lines.find((l) => l.name === 'Safety net'), pbs, retention),
      apply: s.target.kind === 'linux' ? 'Non-interactive full upgrade (apt-get dist-upgrade or dnf upgrade) as a transient unit' : 'Windows Update through the SYSTEM helper',
      reboot: 'Only if the updates require it; then wait for the target to come back',
      health: ['reachable', 'services that ran before still run (enabled ones on Linux; on Windows automatic ones that start with the machine)', ...checks.map((c) => `${c.kind} check`)],
      onFailure: io.memo.noAutoRollback ? 'Stop and ask the owner (more than one domain controller)' : 'Roll back to the safety net, start the guest, check again, notify the owner',
    });
    // No usable safety net is mailed at once like a failed one (item 29); other preflight failures are optional mail.
    if (failed.length) throw new StopJob(`Preflight failed: ${failed.map((f) => `${f.name}: ${f.detail}`).join('; ')}`, failed.some((f) => f.name === 'Safety net') ? 'safety_net_failed' : 'preflight_failed');
    if (!pending.length) io.memo.nothingToDo = true;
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
    await s.io.saveMemo();
    const retention = await getSetting(s.ctx, 'patch.snapshotRetentionHours');
    const g = s.ref.guest!;
    const [existing] = await s.ctx.db.select({ id: safetyNets.id }).from(safetyNets).where(eq(safetyNets.jobId, s.job.id));
    if (!existing) {
      await s.ctx.db.insert(safetyNets).values({
        jobId: s.job.id, targetId: s.target.id, hypervisorTargetId: g.hypervisor.target.id, node: g.node, vmid: g.vmid, guestType: g.type,
        kind: net.kind === 'snapshot' ? 'snapshot' : 'backup',
        ref: String(net.ref.name ?? net.ref.volid),
        createdAt: s.io.now(),
        expiresAt: new Date(s.io.now().getTime() + retention * 3600_000),
      });
    }
    return { kind: 'done', output: { safetyNet: net.description } };
  },
};

const apply: StepDef = {
  key: 'apply',
  title: 'Apply updates',
  onError: 'continue',
  changesMachine: true,
  when: (m) => !m.nothingToDo,
  async run(s) {
    const res = await s.executor.applyUpdates(s.ref, s.io);
    s.io.memo.apply = res;
    if (!res.changed) await s.io.log('Nothing was installed');
    return { kind: 'done', output: { summary: res.summary, rebootRequired: res.rebootRequired } };
  },
};

const reboot: StepDef = {
  key: 'reboot',
  title: 'Reboot',
  onError: 'continue',
  when: (m) => !m.nothingToDo && !m.applyError && !!(m.apply as { rebootRequired?: boolean } | undefined)?.rebootRequired,
  async run(s) {
    const m = s.io.memo;
    if (!m.rebootIssuedAt) {
      await s.io.log('The updates require a reboot');
      await s.executor.reboot(s.ref, s.io);
      m.rebootIssuedAt = s.io.now().toISOString();
      return { kind: 'wait', ms: 30_000, reason: 'waiting for the target to restart' };
    }
    const since = (s.io.now().getTime() - new Date(String(m.rebootIssuedAt)).getTime()) / 1000;
    const p = await s.executor.probe(s.ref);
    if (p.up && p.uptimeSeconds !== null && p.uptimeSeconds <= since + 60) {
      await s.io.log(`Back after ${Math.round(since)} s`);
      return { kind: 'done', output: { downSeconds: Math.round(since) } };
    }
    if (since > 20 * 60) throw new Error(`The target did not come back within 20 minutes${p.error ? ` (${p.error})` : ''}`);
    return { kind: 'wait', ms: 20_000, reason: 'waiting for the target to come back' };
  },
};

/** One line naming every check that failed, for a failed health step's error. */
export function unhealthyText(res: HealthResult): string {
  const bad = res.checks.filter((c) => !c.ok && !c.warning);
  return `Unhealthy: ${bad.length ? bad.map((c) => `${c.name}: ${c.detail}`).join('; ') : 'a check failed'}`;
}

export async function runHealth(s: StepContext, memoKey: string): Promise<HealthResult | 'wait'> {
  const res = await s.executor.healthCheck(s.ref, await healthChecksFor(s), s.io);
  for (const c of res.checks) await s.io.log(`${c.ok ? 'ok' : 'FAILED'}: ${c.name}: ${c.detail}`);
  // Services can take a few minutes to settle after a reboot: retry before judging.
  if (!res.ok && s.attempt < 3) return 'wait';
  s.io.memo[memoKey] = res;
  return res;
}

const health: StepDef = {
  key: 'health',
  title: 'Health check',
  when: (m) => !m.nothingToDo && !m.applyError && !m.rebootError,
  async run(s) {
    const res = await runHealth(s, 'health');
    if (res === 'wait') return { kind: 'wait', ms: minutes(1), reason: 'health check failed, checking again in a minute' };
    if (!res.ok) s.io.memo.unhealthy = true;
    // A failed check is this step's finding, not an error: the chain goes on to the rollback.
    return { kind: 'done', output: { ok: res.ok, checks: res.checks }, failed: res.ok ? undefined : unhealthyText(res) };
  },
};

const needsRollback = (m: Record<string, unknown>) => !m.nothingToDo && !!(m.applyError || m.rebootError || m.unhealthy);

const rollback: StepDef = {
  key: 'rollback',
  title: 'Roll back',
  when: needsRollback,
  async run(s) {
    const m = s.io.memo;
    const why = String(m.applyError ?? m.rebootError ?? 'the health check failed');
    if (m.noAutoRollback) {
      throw new StopJob(`The update failed (${why}) on a domain controller that has other DCs in its domain. It was not rolled back automatically, because restoring a DC snapshot next to other DCs can cause USN rollback. Decide in the job view: fix forward, or roll back with the snapshot (${(m.safetyNet as SafetyNet).description}).`, 'dc_rollback_refused');
    }
    await s.io.log(`Rolling back because ${why}`);
    await s.executor.rollback(s.ref, m.safetyNet as SafetyNet, s.io);
    m.rolledBack = true;
    return { kind: 'done' };
  },
};

const recheck: StepDef = {
  key: 'recheck',
  title: 'Health check after rollback',
  when: (m) => !!m.rolledBack,
  async run(s) {
    const p = await s.executor.probe(s.ref);
    if (!p.up) {
      if (s.attempt > 30) {
        // The job ends here without its clean-up step: hold the versions it tried now, or the next
        // window would try them again on a guest that did not survive them (found in review).
        await holdUpdates(s.ctx, s.job.id, (s.io.memo.updateIds as string[] | undefined) ?? []);
        throw new Error('The guest did not come back after the rollback');
      }
      return { kind: 'wait', ms: 20_000, reason: 'waiting for the guest to start after the rollback' };
    }
    const res = await runHealth(s, 'recheck');
    if (res === 'wait') return { kind: 'wait', ms: minutes(1), reason: 'health check after rollback failed, checking again' };
    return { kind: 'done', output: { ok: res.ok, checks: res.checks }, failed: res.ok ? undefined : `Still not healthy after the rollback. ${unhealthyText(res)}` };
  },
};

const cleanup: StepDef = {
  key: 'cleanup',
  title: 'Clean up',
  async run(s) {
    const m = s.io.memo;
    if (m.rolledBack || m.applyError || m.rebootError || m.unhealthy) {
      // Keep the safety net longer after trouble, so the owner can look; still never forever.
      await s.ctx.db.update(safetyNets).set({ expiresAt: new Date(s.io.now().getTime() + 7 * 86400_000) }).where(eq(safetyNets.jobId, s.job.id));
      // Hold back exactly the versions this job tried; newer versions are offered normally.
      if (m.rolledBack) await holdUpdates(s.ctx, s.job.id, (m.updateIds as string[] | undefined) ?? []);
      const recheck = m.recheck as HealthResult | undefined;
      await s.emit({
        type: 'rollback_performed',
        severity: 'critical',
        title: `${s.target.name}: update rolled back`,
        body: `${m.applyError ? sentence(`Applying updates failed: ${m.applyError}`) : m.rebootError ? sentence(`The reboot failed: ${m.rebootError}`) : 'The health check failed after updating.'} ` +
          `The guest was rolled back to ${(m.safetyNet as SafetyNet).description} and ${recheck?.ok ? 'is healthy again' : 'is STILL NOT HEALTHY: look at it now'}. ` +
          'Every version this job tried is held back and not tried again automatically, since which of them made the check fail is not known; newer versions are offered normally. Release a hold in the target\'s pending updates.',
      });
    } else if (m.safetyNet) {
      const hours = await getSetting(s.ctx, 'patch.snapshotRetentionHours');
      await s.io.log(`The safety net is kept for ${hours} hour${hours === 1 ? '' : 's'}, then deleted`);
    }
    // Refresh the state so installed updates resolve.
    const [target] = await s.ctx.db.select().from(targets).where(eq(targets.id, s.target.id));
    if (target) await collectTargetState(s.ctx, target, { force: true }).catch(() => undefined);
    return { kind: 'done' };
  },
};

registerJobType({
  type: PATCH,
  title: 'Patch',
  steps: [preflight, safetyNet, apply, reboot, health, rollback, recheck, cleanup],
  // Patching never changes a machine without a verified safety net (item 63a: checked again right before it does).
  needsSafetyNet: () => true,
  finish(m, job) {
    if (job.dryRun) return { status: 'succeeded', summary: 'Dry run: preflight passed; the plan is ready' };
    if (m.nothingToDo) {
      // Say why when updates are pending but held: "nothing to install" alone reads like a fault (item 21).
      const held = (m.hold as unknown[] | undefined)?.length ?? 0;
      return { status: 'succeeded', summary: held ? `Nothing to install: ${held} update${held === 1 ? ' is' : 's are'} held back after an earlier rollback` : 'Nothing to install' };
    }
    if (m.rolledBack) {
      const ok = (m.recheck as HealthResult | undefined)?.ok;
      return { status: 'rolled_back', summary: `Rolled back after ${m.applyError ? 'a failed install' : m.rebootError ? 'a failed reboot' : 'a failed health check'}${ok ? '; healthy again' : '; still unhealthy after rollback'}` };
    }
    const updates = (m.updates as string[] | undefined)?.length ?? 0;
    const rebooted = !!m.rebootIssuedAt;
    return { status: 'succeeded', summary: `Installed ${updates} update${updates === 1 ? '' : 's'}${rebooted ? ', rebooted' : ''}; healthy` };
  },
});
