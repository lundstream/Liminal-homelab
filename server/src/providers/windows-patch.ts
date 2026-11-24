// Patching Windows through the permanent helper (amendment to item 7): the app
// writes a job file over SSH, starts the on-demand SYSTEM task, and polls the
// status and result files. Survives SSH disconnects and app restarts (the job id
// is in the job memo) and reboots (the runner resumes unfinished jobs).
import type { SshSession } from '../transport/ssh';
import { emitJson, POWERSHELL_FORM, PowerShellError, psq, runPowerShell, runPowerShellChecked, runPowerShellJson } from '../transport/powershell';
import type { ApplyResult, CheckLine, HealthCheckDef, HealthResult, JobIO, ProbeResult } from './types';
import { runRemoteChecks } from './health';
import { helperFiles } from '../lib/windows-helper-files';

export { helperFiles };

const ROOT = 'C:\\ProgramData\\LiminalHelper';

export async function helperStatus(ssh: SshSession): Promise<{ installed: boolean; version: string | null }> {
  const r = await runPowerShellJson<{ version: string | null; task: boolean }>(ssh, `
$v = $null; try { $v = (Get-Content '${ROOT}\\bin\\VERSION' -ErrorAction Stop | Select-Object -First 1).Trim() } catch {}
$t = [bool](Get-ScheduledTask -TaskName 'LiminalHelper' -TaskPath '\\Liminal\\' -ErrorAction SilentlyContinue)
${emitJson('[ordered]@{ version = $v; task = $t }')}
`, { timeoutMs: 60_000, label: 'Windows helper: status' });
  return { installed: !!(r.version && r.task), version: r.version };
}

export async function installHelper(ssh: SshSession, io?: JobIO): Promise<string> {
  const f = helperFiles();
  const b64 = Buffer.from(f.runner, 'utf8').toString('base64');
  const script = `$RunnerContent = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))\n$HelperVersion = ${psq(f.version)}\n${f.install}`;
  const label = 'Windows helper: install';
  await io?.log(`Running PowerShell "${label}": install.ps1 for helper ${f.version} (runner.ps1 embedded as base64), sent as ${POWERSHELL_FORM}`);
  const r = await runPowerShellChecked(ssh, script, { timeoutMs: 120_000, label });
  if (!/helper=/.test(r.stdout)) throw new PowerShellError(label, r, 'install.ps1 ended without reporting the installed version');
  const out = r.stdout.trim();
  if (out) await io?.log(`install.ps1 output:\n${out.slice(-4000)}`);
  return f.version;
}

export interface HelperJobFile {
  version: 1;
  id: string;
  type: 'windows-update' | 'script';
  payload: Record<string, unknown>;
  attachment: { name: string; sha256: string } | null;
  timeoutSeconds: number;
  expectedExitCodes: number[];
}

export async function submitHelperJob(ssh: SshSession, job: HelperJobFile): Promise<void> {
  const b64 = Buffer.from(JSON.stringify(job), 'utf8').toString('base64');
  await runPowerShellChecked(ssh, `
$path = '${ROOT}\\inbox\\${job.id}.job.json'
if (-not (Test-Path '${ROOT}\\done\\${job.id}.result.json') -and -not (Test-Path '${ROOT}\\running\\${job.id}.job.json')) {
  [IO.File]::WriteAllText($path, [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))
}
Start-ScheduledTask -TaskName 'LiminalHelper' -TaskPath '\\Liminal\\'
Write-Output 'submitted'
`, { timeoutMs: 60_000, label: `Windows helper: submit job ${job.id}` });
}

interface HelperPoll {
  state: 'queued' | 'running' | 'done' | 'missing';
  result: { state: string; exitCode: number; rebootRequired: boolean; summary: string; installed?: string[]; failed?: string[] } | null;
  log: string[];
  taskRunning: boolean;
}

export async function pollHelperJob(ssh: SshSession, id: string, skipLines: number): Promise<HelperPoll> {
  return runPowerShellJson<HelperPoll>(ssh, `
$id = ${psq(id)}
$state = 'missing'; $result = $null
if (Test-Path "${ROOT}\\done\\$id.result.json") { $state = 'done'; $result = Get-Content -Raw "${ROOT}\\done\\$id.result.json" | ConvertFrom-Json }
elseif (Test-Path "${ROOT}\\running\\$id.job.json") { $state = 'running' }
elseif (Test-Path "${ROOT}\\inbox\\$id.job.json") { $state = 'queued' }
$log = @(); if (Test-Path "${ROOT}\\logs\\$id.log") { $log = @(Get-Content "${ROOT}\\logs\\$id.log" | Select-Object -Skip ${skipLines}) }
$task = Get-ScheduledTask -TaskName 'LiminalHelper' -TaskPath '\\Liminal\\' -ErrorAction SilentlyContinue
${emitJson('[ordered]@{ state = $state; result = $result; log = $log; taskRunning = [bool]($task -and $task.State -eq "Running") }')}
`, { timeoutMs: 60_000, label: `Windows helper: poll job ${id}` });
}

export async function windowsApply(openSsh: () => Promise<SshSession>, io: JobIO): Promise<ApplyResult> {
  const id = `${io.jobId}-update`;
  if (!io.memo.helperJob) {
    // Holds (item 18b): when an update is held back, list the KBs this job may install.
    const holds = (io.memo.hold as Array<{ name: string }> | undefined) ?? [];
    const allowed = ((io.memo.updates as string[] | undefined) ?? []).filter((k) => /^KB\d+$/.test(k));
    const payload = holds.length ? { kbs: allowed } : {};
    if (holds.length) await io.log(`Held back in this run: ${holds.map((x) => x.name).join(', ')}; installing only ${allowed.join(', ') || 'nothing'}`);
    // The helper reads an empty list as "everything", which would include the held
    // update. Updates without a KB number cannot be selected, so nothing runs.
    if (holds.length && !allowed.length) {
      await io.log('Nothing can be installed without the held update: the other pending updates have no KB number to select them by');
      return { changed: false, rebootRequired: false, summary: 'Nothing installed: the only selectable update is held back' };
    }
    const s = await openSsh();
    try {
      await submitHelperJob(s, { version: 1, id, type: 'windows-update', payload, attachment: null, timeoutSeconds: 4 * 3600, expectedExitCodes: [0] });
    } finally {
      s.close();
    }
    io.memo.helperJob = id;
    io.memo.helperLogLines = 0;
    io.memo.helperSubmittedAt = io.now().toISOString();
    await io.saveMemo();
    await io.log('Handed to the Windows helper');
  } else {
    await io.log('Resuming: polling the Windows helper');
  }
  for (;;) {
    let p: HelperPoll | null = null;
    try {
      const s = await openSsh();
      try {
        p = await pollHelperJob(s, id, Number(io.memo.helperLogLines ?? 0));
        // The runner exits between jobs; restart it if our job still waits.
        if (p.state === 'queued' && !p.taskRunning) await runPowerShellChecked(s, "Start-ScheduledTask -TaskName 'LiminalHelper' -TaskPath '\\Liminal\\'", { timeoutMs: 30_000, label: 'Windows helper: start task' });
      } finally {
        s.close();
      }
    } catch (err) {
      // The full error once; a repeat of the same error only as a short line.
      const message = (err as Error).message;
      if (message !== io.memo.lastPollError) {
        await io.log(`Poll failed (will retry): ${message}`);
        io.memo.lastPollError = message;
        await io.saveMemo();
      } else {
        await io.log('Poll failed again with the same error (will retry)');
      }
    }
    if (p) {
      const lines = Array.isArray(p.log) ? p.log : p.log ? [p.log as unknown as string] : [];
      if (lines.length) {
        await io.log(lines.join('\n'));
        io.memo.helperLogLines = Number(io.memo.helperLogLines ?? 0) + lines.length;
        await io.saveMemo();
      }
      if (p.state === 'done' && p.result) {
        if (p.result.state !== 'succeeded') {
          const failed = Array.isArray(p.result.failed) && p.result.failed.length ? ` Failed updates: ${p.result.failed.join('; ')}.` : '';
          throw new Error(
            `Windows Update failed in helper job ${id} (helper job type windows-update, exit code ${p.result.exitCode ?? 'unknown'}, expected 0): ${p.result.summary}.${failed} ` +
            `The helper log lines above give the result code and HRESULT of every update; on the target the files are ${ROOT}\\logs\\${id}.log and ${ROOT}\\done\\${id}.result.json.`,
          );
        }
        const installed = Array.isArray(p.result.installed) ? p.result.installed.length : 0;
        return { changed: installed > 0, rebootRequired: !!p.result.rebootRequired, summary: p.result.summary };
      }
      if (p.state === 'missing') throw new Error('The helper has no record of this job');
    }
    if (io.now().getTime() - new Date(String(io.memo.helperSubmittedAt)).getTime() > 5 * 3600_000) throw new Error('Windows Update did not finish within 5 hours');
    await io.sleep(20_000);
  }
}

// Services that start and stop on their own; a change in them says nothing about health.
const TRANSIENT_SERVICES = new Set([
  'sppsvc', 'RemoteRegistry', 'MapsBroker', 'wuauserv', 'BITS', 'TrustedInstaller', 'UsoSvc', 'WaaSMedicSvc', 'DoSvc',
  'InstallService', 'TokenBroker', 'CDPSvc', 'edgeupdate', 'gupdate', 'msiserver', 'TabletInputService', 'WinRM',
]);

export async function windowsPreflight(ssh: SshSession, io: JobIO): Promise<CheckLine[]> {
  const r = await runPowerShellJson<{ freeGb: number; services: string[]; rebootPending: boolean }>(ssh, `
$c = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
$svc = @(Get-CimInstance Win32_Service | Where-Object { $_.StartMode -eq 'Auto' -and $_.State -eq 'Running' } | ForEach-Object { $_.Name })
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
  return lines;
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
