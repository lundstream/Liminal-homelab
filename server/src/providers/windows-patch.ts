// Patching Windows through the permanent helper (amendment to item 7): the app
// writes a job file over SSH, starts the on-demand SYSTEM task, and polls the
// status and result files. Survives SSH disconnects and app restarts (the job id
// is in the job memo) and reboots (the runner resumes unfinished jobs). Everything
// that talks to the helper is in windows-helper.ts (item 16, D-147).
import type { SshSession } from '../transport/ssh';
import { emitJson, runPowerShell, runPowerShellJson } from '../transport/powershell';
import type { ApplyResult, CheckLine, HealthCheckDef, HealthResult, JobIO, ProbeResult } from './types';
import { runRemoteChecks } from './health';
import { helperFiles } from '../lib/windows-helper-files';
import { HELPER_ROOT, helperOver, runHelperJob, type WingetInfo } from './windows-helper';
import { WINGET_MIN_BUILD } from './windows-action';

export { helperFiles };

const ROOT = HELPER_ROOT;

export async function helperStatus(ssh: SshSession): Promise<{ installed: boolean; version: string | null }> {
  return helperOver(ssh).status();
}

export async function installHelper(ssh: SshSession, io?: JobIO): Promise<string> {
  return helperOver(ssh).install(io);
}

export async function windowsApply(openSsh: () => Promise<SshSession>, io: JobIO): Promise<ApplyResult> {
  const id = `${io.jobId}-update`;
  // Holds (item 18b): when an update is held back, list the KBs this job may install.
  const holds = (io.memo.hold as Array<{ name: string }> | undefined) ?? [];
  const allowed = ((io.memo.updates as string[] | undefined) ?? []).filter((k) => /^KB\d+$/.test(k));
  if (!io.memo.helperJob) {
    if (holds.length) await io.log(`Held back in this run: ${holds.map((x) => x.name).join(', ')}; installing only ${allowed.join(', ') || 'nothing'}`);
    // The helper reads an empty list as "everything", which would include the held
    // update. Updates without a KB number cannot be selected, so nothing runs.
    if (holds.length && !allowed.length) {
      await io.log('Nothing can be installed without the held update: the other pending updates have no KB number to select them by');
      return { changed: false, rebootRequired: false, summary: 'Nothing installed: the only selectable update is held back' };
    }
  }
  const result = await runHelperJob(openSsh, io, {
    version: 1, id, type: 'windows-update', payload: holds.length ? { kbs: allowed } : {}, attachment: null, timeoutSeconds: 4 * 3600, expectedExitCodes: [0],
  }, { maxMs: 5 * 3600_000, what: 'Windows Update' });
  if (result.state !== 'succeeded') {
    const failed = Array.isArray(result.failed) && result.failed.length ? ` Failed updates: ${result.failed.join('; ')}.` : '';
    throw new Error(
      `Windows Update failed in helper job ${id} (helper job type windows-update, exit code ${result.exitCode ?? 'unknown'}, expected 0): ${result.summary}.${failed} ` +
      `The helper log lines above give the result code and HRESULT of every update; on the target the files are ${ROOT}\\logs\\${id}.log and ${ROOT}\\done\\${id}.result.json.`,
    );
  }
  const installed = Array.isArray(result.installed) ? result.installed.length : 0;
  return { changed: installed > 0, rebootRequired: !!result.rebootRequired, summary: result.summary };
}

/**
 * The services a Windows health check holds a machine to: automatic services that run, without
 * "Automatic (Delayed Start)" ones (Windows starts them about two minutes after boot) and
 * trigger-started ones (they start and stop on events). D-173: on the lab, the check after a
 * rollback ran 45 s after the restart and found DPS, InventorySvc, MSDTC, StorSvc and UALSVC
 * "not running any more"; all five were delayed and running three minutes later. The same
 * after a patch's reboot would roll back a good update. As on Linux (D-165).
 */
export const WINDOWS_BASELINE_SERVICES = `@(Get-CimInstance Win32_Service | Where-Object { $_.StartMode -eq 'Auto' -and $_.State -eq 'Running' -and -not $_.DelayedAutoStart -and -not (Test-Path ("HKLM:\\SYSTEM\\CurrentControlSet\\Services\\" + $_.Name + "\\TriggerInfo")) } | ForEach-Object { $_.Name })`;

// Services that start and stop on their own; a change in them says nothing about health.
const TRANSIENT_SERVICES = new Set([
  'sppsvc', 'RemoteRegistry', 'MapsBroker', 'wuauserv', 'BITS', 'TrustedInstaller', 'UsoSvc', 'WaaSMedicSvc', 'DoSvc',
  'InstallService', 'TokenBroker', 'CDPSvc', 'edgeupdate', 'gupdate', 'msiserver', 'TabletInputService', 'WinRM',
]);

export async function windowsPreflight(ssh: SshSession, io: JobIO): Promise<CheckLine[]> {
  const r = await runPowerShellJson<{ freeGb: number; services: string[]; rebootPending: boolean }>(ssh, `
$c = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
$svc = ${WINDOWS_BASELINE_SERVICES}
$rp = [bool](Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')
${emitJson('[ordered]@{ freeGb = [math]::Round($c.FreeSpace / 1GB, 1); services = $svc; rebootPending = $rp }')}
`, { timeoutMs: 120_000, label: 'Windows preflight' });
  io.memo.servicesBefore = (Array.isArray(r.services) ? r.services : [r.services]).filter((s) => !TRANSIENT_SERVICES.has(s));
  const status = await helperStatus(ssh);
  const bundled = helperFiles().version;
  return [
    { name: 'Reachable', ok: true, detail: 'SSH and PowerShell work' },
    { name: 'Free space on C:', ok: r.freeGb >= 5, detail: `${r.freeGb} GB free, 5 GB needed` },
    {
      name: 'Windows helper',
      ok: status.installed && status.version === bundled,
      detail: !status.installed ? 'Not installed: install it from Targets (it shows what will be installed first)'
        : status.version !== bundled ? `Version ${status.version} installed, ${bundled} expected: update it from Targets` : `Version ${status.version}`,
    },
    { name: 'No reboot pending', ok: true, warning: r.rebootPending, detail: r.rebootPending ? 'A reboot is already pending; the update reboots anyway if needed' : 'none' },
  ];
}

interface WinReadiness {
  freeGb: number;
  wuaStart: string | null;
  wuaApi: boolean;
  wuaError: string | null;
  taskState: string | null;
  missingFolders: string[];
  rebootPending: boolean;
}

/**
 * The owner's read-only preflight (item 20): the helper, its task and folders, the
 * Windows Update API, free space. Reads only; creating the update session object
 * starts nothing.
 */
export async function windowsReadiness(ssh: SshSession, host: string): Promise<CheckLine[]> {
  const r = await runPowerShellJson<WinReadiness>(ssh, `
$c = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
$wu = Get-Service wuauserv -ErrorAction SilentlyContinue
$api = $false; $apiError = $null
try { $s = New-Object -ComObject Microsoft.Update.Session; $null = $s.CreateUpdateSearcher(); $api = $true } catch { $apiError = $_.Exception.Message }
$t = Get-ScheduledTask -TaskName 'LiminalHelper' -TaskPath '\\Liminal\\' -ErrorAction SilentlyContinue
$missing = @('bin','inbox','running','done','logs' | Where-Object { -not (Test-Path "${ROOT}\\$_") })
$rp = [bool](Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')
${emitJson('[ordered]@{ freeGb = [math]::Round($c.FreeSpace / 1GB, 1); wuaStart = $(if ($wu) { [string]$wu.StartType } else { $null }); wuaApi = $api; wuaError = $apiError; taskState = $(if ($t) { [string]$t.State } else { $null }); missingFolders = $missing; rebootPending = $rp }')}
`, { timeoutMs: 120_000, label: 'Windows preflight (read only)' });
  const status = await helperStatus(ssh);
  const bundled = helperFiles().version;
  const missing = Array.isArray(r.missingFolders) ? r.missingFolders : r.missingFolders ? [r.missingFolders as unknown as string] : [];
  const lines: CheckLine[] = [];
  const helperOk = status.installed && status.version === bundled && !missing.length;
  lines.push({
    name: 'Windows helper', ok: helperOk,
    detail: !status.installed ? 'Not installed: Windows does not allow installing updates from a remote session, the helper does it'
      : status.version !== bundled ? `Version ${status.version} installed, ${bundled} expected`
      : missing.length ? `Version ${status.version}, but folders are missing: ${missing.join(', ')}` : `Version ${status.version}`,
    fix: helperOk ? undefined : 'Targets > this target > Helper > Install (it shows the scripts first and runs as a job).',
  });
  if (status.installed) {
    const usable = r.taskState === 'Ready' || r.taskState === 'Running';
    lines.push({
      name: 'Helper task', ok: usable,
      detail: r.taskState ? `\\Liminal\\LiminalHelper is ${r.taskState}` : 'The scheduled task is missing',
      fix: usable ? undefined : r.taskState === 'Disabled' ? `On ${host}: Task Scheduler, task \\Liminal\\LiminalHelper > Enable` : 'Targets > this target > Helper > Install again.',
    });
  }
  const startOk = r.wuaStart !== 'Disabled' && r.wuaStart !== null;
  lines.push({
    name: 'Windows Update service', ok: startOk && r.wuaApi,
    detail: !startOk ? `wuauserv is ${r.wuaStart ?? 'missing'}` : r.wuaApi ? `wuauserv start type ${r.wuaStart}; the Windows Update API answers` : `The Windows Update API could not be created: ${r.wuaError ?? 'unknown error'}`,
    fix: startOk && r.wuaApi ? undefined : `On ${host}, in an administrator PowerShell: Set-Service wuauserv -StartupType Manual; then check that no policy disables Windows Update (gpresult /h report.html).`,
  });
  lines.push({
    name: 'Free space on C:', ok: r.freeGb >= 5, detail: `${r.freeGb} GB free, 5 GB needed${r.rebootPending ? '; a reboot is already pending' : ''}`,
    fix: r.freeGb >= 5 ? undefined : `On ${host}: free space on C: (Disk Cleanup with "Clean up system files", or Dism /Online /Cleanup-Image /StartComponentCleanup).`,
  });
  // Item 16.4: winget for software installs (read only: where it is, its version).
  try {
    lines.push(wingetLine(await helperOver(ssh).wingetInfo(), host));
  } catch (err) {
    lines.push({ name: 'winget (software installs)', ok: true, warning: true, detail: `Could not look for winget: ${(err as Error).message}` });
  }
  return lines;
}

/**
 * The preflight's winget line (item 16.4). Only winget installs need it, so a missing
 * or unsupported winget is a warning here; the install job's own preflight refuses to start.
 */
export function wingetLine(w: WingetInfo, host: string): CheckLine {
  const name = 'winget (software installs)';
  if (w.build && w.build < WINGET_MIN_BUILD) {
    return { name, ok: true, warning: true, detail: `This Windows version (build ${w.build}) does not support winget: winget installs will not start here; zip packages work`, fix: 'Use zip packages for this machine' };
  }
  if (!w.path) {
    return {
      name, ok: true, warning: true, detail: `winget is not installed (${w.error ?? 'App Installer not found'}): winget installs will not start here; zip packages work`,
      fix: `On ${host}: install App Installer (Microsoft.DesktopAppInstaller) for all users, or use zip packages`,
    };
  }
  return { name, ok: true, detail: `${w.version ?? 'version unknown'}, found in ${w.source}; run as SYSTEM from there` };
}

export async function windowsReboot(ssh: SshSession): Promise<void> {
  await ssh.exec('shutdown.exe /r /t 5 /c "Restart after updates (homelab patching)"', { timeoutMs: 20_000 }).catch(() => undefined);
}

export async function windowsProbe(ssh: SshSession): Promise<ProbeResult> {
  const r = await runPowerShellJson<{ uptime: number }>(ssh, `$o = Get-CimInstance Win32_OperatingSystem\n${emitJson('[ordered]@{ uptime = [int]((Get-Date) - $o.LastBootUpTime).TotalSeconds }')}`, { timeoutMs: 60_000, label: 'Windows uptime probe' });
  return { up: true, uptimeSeconds: r.uptime };
}

export async function windowsHealth(ssh: SshSession, host: string, checks: HealthCheckDef[], io: JobIO): Promise<HealthResult> {
  const lines: CheckLine[] = [{ name: 'Reachable', ok: true, detail: 'SSH and PowerShell work' }];
  const r = await runPowerShellJson<{ running: string[] }>(ssh, `
$svc = @(Get-CimInstance Win32_Service | Where-Object { $_.State -eq 'Running' } | ForEach-Object { $_.Name })
${emitJson('[ordered]@{ running = $svc }')}
`, { timeoutMs: 120_000, label: 'Windows health: running services' });
  const running = new Set(Array.isArray(r.running) ? r.running : [r.running]);
  const before = (io.memo.servicesBefore as string[] | undefined) ?? [];
  const missing = before.filter((s) => !running.has(s));
  lines.push({ name: 'Services', ok: missing.length === 0, detail: missing.length ? `Not running any more: ${missing.join(', ')}` : `${before.length} automatic services that ran before still run` });
  const remote = await runRemoteChecks(host, checks);
  lines.push(...remote.lines);
  for (const c of remote.commands) {
    const res = await runPowerShell(ssh, `${c.command}\nexit $LASTEXITCODE`, { timeoutMs: c.timeoutMs ?? 60_000 });
    lines.push({ name: `Command ${c.command.slice(0, 60)}`, ok: res.code === c.expectExit, detail: `exit ${res.code}, expected ${c.expectExit}` });
  }
  return { ok: lines.every((l) => l.ok || l.warning), checks: lines };
}
