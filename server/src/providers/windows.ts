// Windows Server guests over OpenSSH running PowerShell.
import type {
  Access, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveryResult,
  HealthCheckDef, HealthResult, JobIO, Provider, SafetyNet, StateOptions, TargetState,
} from './types';
import { NotImplementedYet } from './types';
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
      const p = await runPowerShellJson<WinProbe>(ssh, WINDOWS_PROBE, { timeoutMs: 60_000 });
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
      checks.push({ name: 'Scheduled tasks', ok: p.scheduledTasks, detail: p.scheduledTasks ? 'Available (updates install through a one-time SYSTEM task)' : 'ScheduledTasks module missing' });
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
      const raw = await runPowerShellJson<WindowsStateRaw>(ssh, WINDOWS_STATE_SCRIPT, { timeoutMs: 15 * 60_000 });
      return buildWindowsState(raw, new Date());
    });
  }

  async collectLogs(_a: Access, _o: CollectLogsOptions): Promise<CollectedLogs> {
    throw new NotImplementedYet('Windows log collection');
  }

  async prepareSafetyNet(_a: Access, _io: JobIO): Promise<SafetyNet> {
    throw new NotImplementedYet('Windows safety net');
  }

  async applyUpdates(_a: Access, _io: JobIO): Promise<ApplyResult> {
    throw new NotImplementedYet('Windows updates');
  }

  async healthCheck(_a: Access, _c: HealthCheckDef[], _io: JobIO): Promise<HealthResult> {
    throw new NotImplementedYet('Windows health check');
  }

  async rollback(_a: Access, _n: SafetyNet, _io: JobIO): Promise<void> {
    throw new NotImplementedYet('Windows rollback');
  }
}
