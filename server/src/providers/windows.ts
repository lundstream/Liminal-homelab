// Windows Server guests over OpenSSH running PowerShell.
import type {
  Access, ActionInspection, ActionResult, ApplyResult, AttachmentSource, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveryResult, TargetAction,
  HealthCheckDef, HealthResult, JobIO, ProbeResult, Provider, ReadinessOptions, SafetyNet, StateOptions, TargetState,
} from './types';
import { guestNetPreflight, guestRollback, guestSafetyNet } from './guest-safety';
import { helperFiles, helperStatus, installHelper, windowsApply, windowsHealth, windowsPreflight, windowsProbe, windowsReadiness, windowsReboot } from './windows-patch';
import { safetyNetReadiness } from './readiness';
import { collectWindowsLogs } from './logs';
import { windowsInspectAction, windowsRunAction } from './windows-action';
import { failedTest, finishTest, openSsh, defaultSshTarget, withSsh } from './common';
import { buildWindowsState, WINDOWS_STATE_SCRIPT, type WindowsStateRaw } from './windows-state';
import { emitJson, runPowerShellJson } from '../transport/powershell';
import { BRAND } from '../brand';

const WINDOWS_PROBE = `
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$wu = Get-Service wuauserv -ErrorAction SilentlyContinue
$ubr = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' -ErrorAction SilentlyContinue).UBR
$r = [ordered]@{
  hostname = $env:COMPUTERNAME
  user = $id.Name
  admin = $admin
  os = $os.Caption
  version = $os.Version
  build = "$($os.BuildNumber).$ubr"
  ps = $PSVersionTable.PSVersion.ToString()
  domainRole = [int]$cs.DomainRole
  domain = $cs.Domain
  wuaStartType = $(if ($wu) { [string]$wu.StartType } else { $null })
  scheduledTasks = [bool](Get-Command Register-ScheduledTask -ErrorAction SilentlyContinue)
}
${emitJson('$r')}
`;

interface WinProbe {
  hostname: string; user: string; admin: boolean; os: string; version: string; build: string; ps: string;
  domainRole: number; domain: string; wuaStartType: string | null; scheduledTasks: boolean;
}

export class WindowsProvider implements Provider {
  readonly kind = 'windows' as const;

  async testConnection(a: Access): Promise<ConnectionTest> {
    const { host, port } = defaultSshTarget(a);
    const checks: CheckLine[] = [];
    const facts: ConnectionTest['facts'] = {};
    let ssh;
    try {
      ssh = await openSsh(a);
    } catch (err) {
      return failedTest(err, host, port, checks, facts);
    }
    try {
      checks.push({ name: 'SSH', ok: true, detail: `Host key ${ssh.hostKey}` });
      const p = await runPowerShellJson<WinProbe>(ssh, WINDOWS_PROBE, { timeoutMs: 60_000, label: 'Windows connection test' });
      Object.assign(facts, {
        hostname: p.hostname, user: p.user, os: p.os, build: p.build, powershell: p.ps, domain: p.domain,
        domainController: p.domainRole >= 4,
      });
      checks.push({ name: 'PowerShell', ok: true, detail: `PowerShell ${p.ps} on ${p.os} (build ${p.build})` });
      checks.push({
        name: 'Administrator',
        ok: p.admin,
        detail: p.admin ? `${p.user} is an administrator` : `${p.user} is not an administrator; installing updates needs one (docs/setup-windows.md)`,
      });
      checks.push({
        name: 'Windows Update service',
        ok: p.wuaStartType !== 'Disabled',
        detail: p.wuaStartType === 'Disabled' ? `wuauserv is disabled; ${BRAND.shortName} cannot install updates` : `wuauserv start type: ${p.wuaStartType ?? 'unknown'}`,
      });
      checks.push({ name: 'Scheduled tasks', ok: p.scheduledTasks, detail: p.scheduledTasks ? 'Available (the helper runs as an on-demand SYSTEM task)' : 'ScheduledTasks module missing' });
      try {
        const h = await helperStatus(ssh);
        const bundled = helperFiles().version;
        facts.helperVersion = h.version;
        checks.push({
          name: 'Windows helper', ok: h.installed && h.version === bundled, warning: true,
          detail: !h.installed ? 'Not installed yet: needed for updates and jobs (install it from the target)' : h.version === bundled ? `Version ${h.version}` : `Version ${h.version}; ${bundled} is available`,
        });
      } catch {
        checks.push({ name: 'Windows helper', ok: false, warning: true, detail: 'Could not read the helper version' });
      }
      if (p.domainRole >= 4) {
        checks.push({ name: 'Domain controller', ok: true, warning: true, detail: `Domain controller for ${p.domain}: rollback rules for DCs apply (decisions.md)` });
      }
      return finishTest(checks, facts, `Connected to ${p.hostname}`);
    } catch (err) {
      return failedTest(err, host, port, checks, facts);
    } finally {
      ssh.close();
    }
  }

  async discover(_a: Access): Promise<DiscoveryResult> {
    return { items: [] };
  }

  async getState(a: Access, _opts: StateOptions): Promise<TargetState> {
    return withSsh(a, async (ssh) => {
      // A Windows Update search can take minutes on a server that has not searched for a while.
      const raw = await runPowerShellJson<WindowsStateRaw>(ssh, WINDOWS_STATE_SCRIPT, { timeoutMs: 15 * 60_000, label: 'Windows state (Windows Update search)' });
      return buildWindowsState(raw, new Date());
    });
  }

  async collectLogs(a: Access, o: CollectLogsOptions): Promise<CollectedLogs> {
    return withSsh(a, (ssh) => collectWindowsLogs(ssh, o));
  }

  async preflight(a: Access, io: JobIO): Promise<CheckLine[]> {
    let lines: CheckLine[];
    try {
      lines = await withSsh(a, (ssh) => windowsPreflight(ssh, io));
    } catch (err) {
      return [{ name: 'Reachable', ok: false, detail: (err as Error).message }];
    }
    lines.push(await guestNetPreflight(a, io));
    return lines;
  }

  async readiness(a: Access, opts: ReadinessOptions): Promise<CheckLine[]> {
    const lines = await withSsh(a, (ssh) => windowsReadiness(ssh, a.target.address));
    return [...lines, ...await safetyNetReadiness(a, opts)];
  }

  async prepareSafetyNet(a: Access, io: JobIO): Promise<SafetyNet> {
    return guestSafetyNet(a, io, { allowBackup: io.memo.allowBackup !== false });
  }

  async applyUpdates(a: Access, io: JobIO): Promise<ApplyResult> {
    return windowsApply(() => openSsh(a), io);
  }

  async reboot(a: Access, _io: JobIO): Promise<void> {
    await withSsh(a, (ssh) => windowsReboot(ssh));
  }

  async probe(a: Access): Promise<ProbeResult> {
    try {
      return await withSsh(a, (ssh) => windowsProbe(ssh));
    } catch (err) {
      return { up: false, uptimeSeconds: null, error: (err as Error).message };
    }
  }

  async healthCheck(a: Access, checks: HealthCheckDef[], io: JobIO): Promise<HealthResult> {
    try {
      return await withSsh(a, (ssh) => windowsHealth(ssh, a.target.address, checks, io));
    } catch (err) {
      return { ok: false, checks: [{ name: 'Reachable', ok: false, detail: (err as Error).message }] };
    }
  }

  async rollback(a: Access, net: SafetyNet, io: JobIO): Promise<void> {
    await guestRollback(a, net, io);
  }

  async inspectAction(a: Access, action: TargetAction, io: JobIO): Promise<ActionInspection> {
    return withSsh(a, (ssh) => windowsInspectAction(ssh, action, io));
  }

  async runAction(a: Access, action: TargetAction, io: JobIO, files: AttachmentSource): Promise<ActionResult> {
    return windowsRunAction(() => openSsh(a), io, action, files);
  }

  async maintenance(a: Access, action: string, _args: Record<string, unknown> = {}, io?: JobIO): Promise<Record<string, unknown>> {
    if (action === 'install-helper') return withSsh(a, async (ssh) => ({ version: await installHelper(ssh, io) }));
    if (action === 'helper-status') return withSsh(a, async (ssh) => ({ ...(await helperStatus(ssh)), bundled: helperFiles().version }));
    throw new Error(`Unknown action ${action}`);
  }
}
