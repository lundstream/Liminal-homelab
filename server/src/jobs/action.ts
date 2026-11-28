// The job chain for scripts and software installs (item 16): the same chain as
// patching, on by default. Preflight (with the exact plan), a safety net (snapshot
// or verified backup), the action, a health check, a rollback on failure, a check
// after the rollback, cleanup. The memo keys are the patch job's (applyError,
// unhealthy, rolledBack, health, recheck), so the job page tells the story the same
// way (D-131, D-132). Script jobs (core) and a module's action sources use it.
import { eq } from 'drizzle-orm';
import { safetyNets } from '../db/schema';
import type { ActionInspection, CheckLine, HealthResult, SafetyNet, TargetAction } from '../providers/types';
import { StopJob } from '../providers/guest-safety';
import { firstLine, registerJobType, type StepContext, type StepDef } from './engine';
import { healthChecksFor, isBackupServer, otherDomainControllers, runHealth, unhealthyText } from './patch';
import { getSetting } from '../services/settings';
import { redactJob } from './secrets';
import { sentence } from '../lib/sentence';
import { safetyNetPlanText } from './story';

const minutes = (n: number) => n * 60_000;

export interface ActionJobDef {
  /** The job type ("script", "software.package"). */
  type: string;
  title: string;
  /** The action this job runs, with secret values opened (and registered for redaction). */
  resolve(s: StepContext): Promise<TargetAction>;
}

const netOn = (s: Pick<StepContext, 'job'>) => s.job.params.safetyNet !== false;

/** Installs and removals know whether there is anything to do; a plain script always runs. */
export function isInstallLike(a: TargetAction): boolean {
  return a.kind !== 'script' || a.op === 'install';
}

const opOf = (a: TargetAction): 'run' | 'install' | 'uninstall' => (a.kind === 'script' ? (a.op === 'install' ? 'install' : 'run') : a.op);

/**
 * Item 49: what an action job touches, kept in its memo (`touches`) so the installed list can tell
 * the app's own installs and removals from changes made outside it. Never a secret: names only.
 */
export interface ActionTouch {
  kind: TargetAction['kind'];
  op: 'run' | 'install' | 'uninstall';
  /** The package name (apt, dnf), the winget id, or the zip's file name; null for a script. */
  name: string | null;
  version: string | null;
}

export function touchesOf(a: TargetAction): ActionTouch {
  switch (a.kind) {
    case 'package': return { kind: a.kind, op: a.op, name: a.name, version: a.version };
    case 'winget': return { kind: a.kind, op: a.op, name: a.id, version: a.version };
    case 'zip': return { kind: a.kind, op: a.op, name: a.file.name, version: null };
    case 'script': return { kind: a.kind, op: opOf(a), name: null, version: null };
  }
}

/** What the dry run shows: what would run, exactly, with which parameters. Secret values never appear. */
export function actionPlan(a: TargetAction, insp: ActionInspection | null): Record<string, unknown> {
  const command = insp?.command;
  switch (a.kind) {
    case 'script':
      return {
        what: `${a.language === 'sh' ? 'Shell' : 'PowerShell'} script ${a.name}, version ${a.version}${a.op === 'install' ? ' (installs)' : ''}`,
        runsAs: a.language === 'sh' ? 'root (sudo), detached so it survives the connection' : 'SYSTEM, through the Windows helper',
        parameters: a.params.map((p) => `${p.name} = ${p.secret ? '(secret, hidden)' : JSON.stringify(p.value)}`),
        expectedExitCodes: a.expectedExitCodes,
        timeout: `${a.timeoutSeconds} s, then the script is stopped`,
        detection: a.detection ? detectionText(a.detection) : null,
        script: a.body,
        command,
      };
    case 'package':
      return { what: `${a.op === 'install' ? 'Install' : 'Remove'} the package ${a.name}${a.version ? ` ${a.version}` : ''}`, runsAs: 'root (sudo), detached', command, timeout: `${a.timeoutSeconds} s` };
    case 'zip':
      return {
        what: `${a.op === 'install' ? 'Install' : 'Remove'} from ${a.file.name} (${a.file.size} bytes, SHA-256 ${a.file.sha256})`,
        runsAs: 'SYSTEM, through the Windows helper; the checksum is verified on the target before anything is extracted',
        command: a.op === 'install' ? a.installCommand : a.uninstallCommand, expectedExitCodes: a.expectedExitCodes,
        detection: a.detection ? detectionText(a.detection) : 'none: it runs every time', timeout: `${a.timeoutSeconds} s`,
      };
    case 'winget':
      return { what: `${a.op === 'install' ? 'Install' : 'Remove'} ${a.id}${a.version ? ` version ${a.version}` : ' (latest)'} with winget`, runsAs: 'SYSTEM, through the Windows helper', command, timeout: `${a.timeoutSeconds} s` };
  }
}

export function detectionText(d: NonNullable<Extract<TargetAction, { kind: 'zip' }>['detection']>): string {
  if (d.kind === 'file') return `installed when ${d.path} exists`;
  if (d.kind === 'registry') return `installed when ${d.key}${d.value ? ` value ${d.value}` : ''}${d.equals ? ` equals "${d.equals}"` : ' exists'}`;
  return `installed when "${d.command}" exits with ${d.expectExit} (run only in a real run, never in a dry run)`;
}

export function registerActionJobType(def: ActionJobDef) {
  const preflight: StepDef = {
    key: 'preflight',
    title: 'Preflight',
    inDryRun: true,
    async run(s) {
      const { io } = s;
      if (s.target.kind !== 'linux' && s.target.kind !== 'windows') throw new StopJob(`${def.title} jobs run on Linux and Windows targets, not ${s.target.kind} targets`);
      const action = await def.resolve(s);
      io.memo.touches = touchesOf(action);
      const lines: CheckLine[] = [];
      const net = netOn(s);
      const allowedWithout = s.job.params.allowWithoutSnapshot === true || !!s.job.approvedBy;
      const pbs = await isBackupServer(s);
      io.memo.allowBackup = !pbs;
      io.memo.backupStorage = (await getSetting(s.ctx, 'patch.backupStorage')) || null;
      const retention = await getSetting(s.ctx, 'patch.snapshotRetentionHours');
      let netPlan: string;
      if (!net) {
        io.memo.noNet = true;
        netPlan = 'Switched off for this job: no snapshot is taken and nothing is rolled back if it fails';
        lines.push({ name: 'Safety net', ok: true, warning: true, detail: netPlan });
      } else if (s.guestProblem) {
        if (!allowedWithout && !s.job.dryRun) {
          throw new StopJob(`No safety net is possible: this machine is ${s.guestProblem}, and this job was neither approved nor allowed to run without one. Link it to its Proxmox guest (Machines, its page, Edit), or approve the job.`, 'safety_net_failed');
        }
        io.memo.noNet = true;
        netPlan = `None: this machine is ${s.guestProblem}; ${s.job.dryRun && !allowedWithout ? 'a real run waits for your approval' : s.job.params.allowWithoutSnapshot ? 'the schedule allows running without one' : 'you approved running without one'}`;
        lines.push({ name: 'Safety net', ok: true, warning: true, detail: netPlan });
      } else {
        netPlan = safetyNetPlanText(s.ref.guest!, undefined, pbs, retention);
      }

      // Reachability, free space, root access, the helper, and what runs now (for the health check).
      for (const l of await s.executor.preflight(s.ref, io)) {
        if (l.name === 'Safety net' && io.memo.noNet) continue;
        // A script needs no package manager; only package installs do.
        if (l.name === 'Package manager' && action.kind !== 'package' && !l.ok) {
          lines.push({ ...l, ok: true, warning: true });
          continue;
        }
        lines.push(l);
      }
      if (net && !s.guestProblem) netPlan = safetyNetPlanText(s.ref.guest!, lines.find((l) => l.name === 'Safety net'), pbs, retention);
      if (pbs) lines.push({ name: 'Backup server', ok: true, warning: true, detail: 'This is the backup server: only a Proxmox snapshot can be its safety net' });
      const dcs = await otherDomainControllers(s);
      io.memo.noAutoRollback = dcs.length > 0;
      if (dcs.length) lines.push({ name: 'Domain controllers', ok: true, warning: true, detail: `Other DCs in ${s.target.facts.domain}: ${dcs.join(', ')}. A failed DC is not rolled back automatically (USN rollback risk); you will be asked.` });

      const insp = await s.executor.inspectAction(s.ref, action, io);
      lines.push(...insp.lines);
      const op = opOf(action);
      if (isInstallLike(action) && ((op === 'install' && insp.installed === true) || (op === 'uninstall' && insp.installed === false))) {
        io.memo.nothingToDo = true;
        io.memo.nothingSummary = op === 'install' ? `Already installed: ${insp.detail}; nothing to do` : `Not installed: ${insp.detail}; nothing to remove`;
      }
      const checks = await healthChecksFor(s);
      const failed = lines.filter((l) => !l.ok && !l.warning);
      for (const l of lines) await io.log(`${l.ok ? (l.warning ? 'warning' : 'ok') : 'FAILED'}: ${l.name}: ${l.detail}`);
      await s.setPlan({
        target: s.target.name,
        checks: lines,
        action: actionPlan(action, insp),
        state: insp.detail || null,
        safetyNet: netPlan,
        apply: (actionPlan(action, insp).what as string) ?? def.title,
        health: ['reachable', 'services that ran before still run (enabled ones on Linux; on Windows automatic ones that start with the machine)', ...checks.map((c) => `${c.kind} check`)],
        onFailure: io.memo.noNet ? 'No safety net: nothing is rolled back; the job fails and says what happened'
          : io.memo.noAutoRollback ? 'Stop and ask the owner (more than one domain controller)'
          : 'Roll back to the safety net, start the guest, check again, notify the owner',
        nothingToDo: io.memo.nothingToDo ? io.memo.nothingSummary : null,
      });
      // No usable safety net is mailed at once like a failed one (item 29); other preflight failures are optional mail.
      if (failed.length) throw new StopJob(`Preflight failed: ${failed.map((f) => `${f.name}: ${f.detail}`).join('; ')}`, failed.some((f) => f.name === 'Safety net') ? 'safety_net_failed' : 'preflight_failed');
      return { kind: 'done', output: { checks: lines } };
    },
  };

  const safetyNet: StepDef = {
    key: 'safety_net',
    title: 'Safety net',
    when: (m) => !m.nothingToDo && !m.noNet,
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
          kind: net.kind === 'snapshot' ? 'snapshot' : 'backup', ref: String(net.ref.name ?? net.ref.volid),
          createdAt: s.io.now(), expiresAt: new Date(s.io.now().getTime() + retention * 3600_000),
        });
      }
      return { kind: 'done', output: { safetyNet: net.description } };
    },
  };

  const apply: StepDef = {
    key: 'apply',
    title: 'Run',
    onError: 'continue',
    changesMachine: true,
    when: (m) => !m.nothingToDo,
    async run(s) {
      const action = await def.resolve(s);
      // A finished result kept before cleaning up on the target is not run again after a restart.
      let res = s.io.memo.apply as { exitCode: number | null; summary: string; changed: boolean } | undefined;
      if (!res) {
        res = await s.executor.runAction(s.ref, action, s.io);
        res = { ...res, summary: redactJob(s.job.id, res.summary) };
        s.io.memo.apply = res;
        await s.io.saveMemo();
      }
      if (isInstallLike(action)) {
        const after = await s.executor.inspectAction(s.ref, action, s.io);
        const op = opOf(action);
        if (op === 'install' && after.installed === false) throw new Error(`It ran (${res.summary}), but it is still not installed: ${after.detail}`);
        if (op === 'uninstall' && after.installed === true) throw new Error(`It ran (${res.summary}), but it is still installed: ${after.detail}`);
        if (after.installed !== null) await s.io.log(`Checked afterwards: ${after.detail}`);
      }
      return { kind: 'done', output: { summary: res.summary, exitCode: res.exitCode } };
    },
  };

  const health: StepDef = {
    key: 'health',
    title: 'Health check',
    when: (m) => !m.nothingToDo && !m.applyError,
    async run(s) {
      const res = await runHealth(s, 'health');
      if (res === 'wait') return { kind: 'wait', ms: minutes(1), reason: 'health check failed, checking again in a minute' };
      if (!res.ok) s.io.memo.unhealthy = true;
      return { kind: 'done', output: { ok: res.ok, checks: res.checks }, failed: res.ok ? undefined : unhealthyText(res) };
    },
  };

  const rollback: StepDef = {
    key: 'rollback',
    title: 'Roll back',
    when: (m) => !m.nothingToDo && !!m.safetyNet && !!(m.applyError || m.unhealthy),
    async run(s) {
      const m = s.io.memo;
      const why = m.applyError ? String(m.applyError) : 'the health check failed';
      if (m.noAutoRollback) {
        throw new StopJob(`It failed (${firstLine(why)}) on a domain controller that has other DCs in its domain. It was not rolled back automatically, because restoring a DC snapshot next to other DCs can cause USN rollback. Decide in the job view: fix forward, or roll back with the snapshot (${(m.safetyNet as SafetyNet).description}).`, 'dc_rollback_refused');
      }
      await s.io.log(`Rolling back because ${firstLine(why)}`);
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
        if (s.attempt > 30) throw new Error('The guest did not come back after the rollback');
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
      const what = String((s.job.params.label as string | undefined) ?? def.title);
      const where = s.job.params.schedule ? ` (schedule ${(s.job.params.schedule as { name: string }).name})` : '';
      if (m.applyError || m.unhealthy || m.rolledBack) {
        if (m.safetyNet) await s.ctx.db.update(safetyNets).set({ expiresAt: new Date(s.io.now().getTime() + 7 * 86400_000) }).where(eq(safetyNets.jobId, s.job.id));
        // A script's last output line ends the cause; it must not run into the next sentence (D-164).
        const cause = m.applyError ? `It failed: ${sentence(firstLine(String(m.applyError)))}` : 'The health check failed afterwards.';
        if (m.rolledBack) {
          const recheck = m.recheck as HealthResult | undefined;
          await s.emit({
            type: 'rollback_performed', severity: 'critical', title: `${s.target.name}: ${what} rolled back`,
            body: `${what}${where}: ${cause} The guest was rolled back to ${(m.safetyNet as SafetyNet).description} and ${recheck?.ok ? 'is healthy again' : 'is STILL NOT HEALTHY: look at it now'}.`,
          });
        } else {
          await s.emit({
            type: 'job_failed', severity: 'warning', title: `${s.target.name}: ${what} failed`,
            body: `${what}${where}: ${cause} ${m.noNet ? 'There was no safety net, so nothing was rolled back: look at the machine.' : ''}`.trim(),
          });
        }
      } else if (m.safetyNet) {
        const hours = await getSetting(s.ctx, 'patch.snapshotRetentionHours');
        await s.io.log(`The safety net is kept for ${hours} hour${hours === 1 ? '' : 's'}, then deleted`);
      }
      return { kind: 'done' };
    },
  };

  registerJobType({
    type: def.type,
    title: def.title,
    steps: [preflight, safetyNet, apply, health, rollback, recheck, cleanup],
    // A net unless the preflight recorded that this job may run without one (switched off, or approved: item 63a).
    needsSafetyNet: (m) => !m.noNet,
    finish(m, job) {
      if (job.dryRun) {
        return { status: 'succeeded', summary: m.nothingToDo ? `Dry run: ${String(m.nothingSummary)}` : 'Dry run: preflight passed; the plan is ready' };
      }
      if (m.nothingToDo) return { status: 'succeeded', summary: String(m.nothingSummary) };
      const noNet = !m.safetyNet ? '; there was no safety net, so nothing was rolled back' : '';
      if (m.rolledBack) {
        const ok = (m.recheck as HealthResult | undefined)?.ok;
        return { status: 'rolled_back', summary: `Rolled back after ${m.applyError ? firstLine(String(m.applyError), 160) : 'a failed health check'}${ok ? '; healthy again' : '; still unhealthy after rollback'}` };
      }
      if (m.applyError) return { status: 'failed', summary: `${firstLine(String(m.applyError), 200)}${noNet}` };
      if (m.unhealthy) return { status: 'failed', summary: `It ran, but the health check failed afterwards${noNet}` };
      const res = m.apply as { summary?: string } | undefined;
      return { status: 'succeeded', summary: `${res?.summary ?? 'Done'}; healthy` };
    },
  });
}
