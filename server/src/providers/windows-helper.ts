// The one interface to the Windows helper (item 16, D-147). Everything that knows
// the helper's folders, its scheduled task, its job file and its result files is in
// this file and in deploy/windows/helper/runner.ps1. Windows Update, script jobs and
// software installs all go through `helperOver(ssh)` and `runHelperJob`, so a later
// change to the helper (another delivery, another layout) touches these two files.
//
// The helper ran for real on the lab (items 25 to 27: install, update, Windows Update, zip,
// winget); the job file stays transport-neutral (D-077) so a relay or an HTTPS fetch could
// deliver the same files later.
import type { SshSession } from '../transport/ssh';
import { emitJson, POWERSHELL_FORM, PowerShellError, psq, runPowerShellChecked, runPowerShellJson } from '../transport/powershell';
import type { Detection, JobIO } from './types';
import { helperFiles } from '../lib/windows-helper-files';
import { compareVersions } from '../lib/version';

export const HELPER_ROOT = 'C:\\ProgramData\\LiminalHelper';
const SFTP_INBOX = ['/C:/ProgramData/LiminalHelper/inbox', 'C:/ProgramData/LiminalHelper/inbox'];
const TASK = "-TaskName 'LiminalHelper' -TaskPath '\\Liminal\\'";

/** The helper version that first understands each job type (runner.ps1 says the same). */
export const HELPER_SINCE: Record<HelperJobType, string> = {
  'windows-update': '1.0.0',
  script: '1.1.0',
  detect: '1.1.0',
  'install-zip': '1.1.0',
  'uninstall-zip': '1.1.0',
  // 1.1.3 puts winget's framework packages on PATH; without it winget exits 0xC0000135 as SYSTEM (D-175).
  winget: '1.1.3',
};

export type HelperJobType = 'windows-update' | 'script' | 'detect' | 'install-zip' | 'uninstall-zip' | 'winget';

export interface HelperJobFile {
  version: 1;
  id: string;
  type: HelperJobType;
  payload: Record<string, unknown>;
  /** A file written into the inbox before the job; the runner checks its SHA-256 before using it. */
  attachment: { name: string; sha256: string } | null;
  timeoutSeconds: number;
  expectedExitCodes: number[];
}

export interface HelperResult {
  state: string;
  exitCode: number;
  rebootRequired: boolean;
  summary: string;
  installed?: string[];
  failed?: string[];
  /** Detection jobs: whether it is installed, and what was found. */
  detected?: boolean | null;
  detail?: string;
}

export interface HelperPoll {
  state: 'queued' | 'running' | 'done' | 'missing';
  result: HelperResult | null;
  log: string[];
  taskRunning: boolean;
}

export interface WingetInfo {
  /** Where winget.exe is; null when it is not installed. */
  path: string | null;
  /** How it was found (the App Installer package folder, or not at all). */
  source: string;
  version: string | null;
  /** Windows build number. */
  build: number;
  error: string | null;
}

export interface HelperClient {
  status(): Promise<{ installed: boolean; version: string | null }>;
  install(io?: JobIO): Promise<string>;
  /** Writes a file into the helper's inbox over SFTP. */
  putAttachment(name: string, data: Buffer): Promise<void>;
  submit(job: HelperJobFile): Promise<void>;
  poll(id: string, skipLines: number): Promise<HelperPoll>;
  startTask(): Promise<void>;
  /** Read only: where winget is, its version, and the Windows build. */
  wingetInfo(): Promise<WingetInfo>;
  /** Read only: a file or registry detection rule, checked over the session. */
  detect(d: Exclude<Detection, { kind: 'command' }>): Promise<{ installed: boolean; detail: string }>;
}

/** "HKLM\SOFTWARE\..." or "HKEY_LOCAL_MACHINE\SOFTWARE\..." as a PowerShell path; only the machine hive (installs as SYSTEM). */
export function registryPath(key: string): string {
  const k = key.trim().replace(/\//g, '\\');
  const m = /^(?:HKLM:?|HKEY_LOCAL_MACHINE)\\(.+)$/i.exec(k);
  if (!m) throw new Error(`"${key}" is not a key under HKLM (HKEY_LOCAL_MACHINE)`);
  return `HKLM:\\${m[1]}`;
}

/** True when the installed helper is at least `min`. */
export function helperAtLeast(version: string | null | undefined, min: string): boolean {
  return !!version && compareVersions(version, min) >= 0;
}

/**
 * The block of runner.ps1 between "# BEGIN <name>" and "# END <name>", so the app and
 * the runner share one copy of a function (winget resolution).
 */
export function runnerBlock(name: string, runner = helperFiles().runner): string {
  const m = new RegExp(`# BEGIN ${name}\\r?\\n([\\s\\S]*?)# END ${name}`).exec(runner);
  if (!m) throw new Error(`runner.ps1 has no ${name} block`);
  return m[1];
}

export function helperOver(ssh: SshSession): HelperClient {
  return {
    async status() {
      const r = await runPowerShellJson<{ version: string | null; task: boolean }>(ssh, `
$v = $null; try { $v = (Get-Content '${HELPER_ROOT}\\bin\\VERSION' -ErrorAction Stop | Select-Object -First 1).Trim() } catch {}
$t = [bool](Get-ScheduledTask ${TASK} -ErrorAction SilentlyContinue)
${emitJson('[ordered]@{ version = $v; task = $t }')}
`, { timeoutMs: 60_000, label: 'Windows helper: status' });
      return { installed: !!(r.version && r.task), version: r.version };
    },

    async install(io) {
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
    },

    async putAttachment(name, data) {
      if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`Bad attachment name ${name}`);
      // Windows OpenSSH's SFTP server takes "/C:/..." paths; some builds take "C:/...". Try both.
      let last: Error | null = null;
      for (const dir of SFTP_INBOX) {
        try {
          await ssh.writeFile(`${dir}/${name}`, data);
          return;
        } catch (err) {
          last = err as Error;
        }
      }
      throw new Error(`Could not copy ${name} into the helper's inbox over SFTP: ${last?.message ?? 'unknown error'}`);
    },

    async submit(job) {
      const b64 = Buffer.from(JSON.stringify(job), 'utf8').toString('base64');
      // The job travels base64-encoded inside the script on stdin, never on a command line.
      await runPowerShellChecked(ssh, `
$path = '${HELPER_ROOT}\\inbox\\${job.id}.job.json'
if (-not (Test-Path '${HELPER_ROOT}\\done\\${job.id}.result.json') -and -not (Test-Path '${HELPER_ROOT}\\running\\${job.id}.job.json')) {
  [IO.File]::WriteAllText($path, [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))
}
Start-ScheduledTask ${TASK}
Write-Output 'submitted'
`, { timeoutMs: 60_000, label: `Windows helper: submit job ${job.id}` });
    },

    async poll(id, skipLines) {
      return runPowerShellJson<HelperPoll>(ssh, `
$id = ${psq(id)}
$state = 'missing'; $result = $null
if (Test-Path "${HELPER_ROOT}\\done\\$id.result.json") { $state = 'done'; $result = Get-Content -Raw "${HELPER_ROOT}\\done\\$id.result.json" | ConvertFrom-Json }
# Helpers before 1.1.2 wrote helperVersion as an object with Get-Content's PSPath, PSDrive and
# PSProvider (a 100 MB result on the lab, D-169): keep only its value, or the answer is cut off.
if ($result -and $result.helperVersion -and -not ($result.helperVersion -is [string])) { $result.helperVersion = [string]$result.helperVersion.value }
elseif (Test-Path "${HELPER_ROOT}\\running\\$id.job.json") { $state = 'running' }
elseif (Test-Path "${HELPER_ROOT}\\inbox\\$id.job.json") { $state = 'queued' }
$log = @(); if (Test-Path "${HELPER_ROOT}\\logs\\$id.log") { $log = @(Get-Content "${HELPER_ROOT}\\logs\\$id.log" | Select-Object -Skip ${Math.max(0, Math.floor(skipLines))} | ForEach-Object { $_.ToString() }) }
$task = Get-ScheduledTask ${TASK} -ErrorAction SilentlyContinue
${emitJson('[ordered]@{ state = $state; result = $result; log = $log; taskRunning = [bool]($task -and $task.State -eq "Running") }')}
`, { timeoutMs: 60_000, label: `Windows helper: poll job ${id}` });
    },

    async startTask() {
      await runPowerShellChecked(ssh, `Start-ScheduledTask ${TASK}`, { timeoutMs: 30_000, label: 'Windows helper: start task' });
    },

    async wingetInfo() {
      // The same resolution the runner uses as SYSTEM (one copy, in runner.ps1).
      return runPowerShellJson<WingetInfo>(ssh, `
${runnerBlock('Resolve-Winget')}
$build = [int](Get-CimInstance Win32_OperatingSystem).BuildNumber
$w = Resolve-Winget
$ver = $null; $err = $w.error
if ($w.path) {
  [void](Add-WingetDependencies $w.path)
  try { $ver = (& $w.path --version 2>$null | Select-Object -First 1) } catch { $err = $_.Exception.Message }
  if (-not $ver -and $LASTEXITCODE -eq -1073741515) { $err = 'winget.exe cannot start: a DLL of a framework package it depends on was not found (0xC0000135)' }
}
${emitJson('[ordered]@{ path = $w.path; source = $w.source; version = $ver; build = $build; error = $err }')}
`, { timeoutMs: 60_000, label: 'Windows: where is winget (read only)' });
    },

    async detect(d) {
      if (d.kind === 'file') {
        const r = await runPowerShellJson<{ ok: boolean }>(ssh, `${emitJson(`[ordered]@{ ok = [bool](Test-Path -LiteralPath ${psq(d.path)}) }`)}`, { timeoutMs: 60_000, label: 'Windows: detection rule (file, read only)' });
        return { installed: r.ok, detail: r.ok ? `${d.path} exists` : `${d.path} does not exist` };
      }
      const r = await runPowerShellJson<{ exists: boolean; value: string | null }>(ssh, `
$k = ${psq(registryPath(d.key))}
$name = ${psq(d.value ?? '')}
$exists = Test-Path -LiteralPath $k
$val = $null
if ($exists -and $name) { try { $val = [string](Get-ItemPropertyValue -LiteralPath $k -Name $name -ErrorAction Stop) } catch { $exists = $false } }
${emitJson('[ordered]@{ exists = $exists; value = $val }')}
`, { timeoutMs: 60_000, label: 'Windows: detection rule (registry, read only)' });
      const installed = r.exists && (d.equals ? r.value === d.equals : true);
      const where = `${d.key}${d.value ? ` value ${d.value}` : ''}`;
      return { installed, detail: !r.exists ? `${where} does not exist` : d.equals ? `${where} is "${r.value ?? ''}"${installed ? '' : `, not "${d.equals}"`}` : `${where} exists` };
    },
  };
}

/**
 * Submits a helper job once and follows it to the end, resuming after an app restart
 * (the job id is in the memo) and after a reboot of the target (the runner resumes).
 * Log lines from the helper reach the job log as they are written.
 */
export async function runHelperJob(
  openSsh: () => Promise<SshSession>, io: JobIO, job: HelperJobFile,
  opts: { memoPrefix?: string; attachment?: { name: string; read: () => Promise<Buffer> }; maxMs: number; what: string },
): Promise<HelperResult> {
  const p = opts.memoPrefix ?? '';
  const k = { job: `${p}helperJob`, lines: `${p}helperLogLines`, at: `${p}helperSubmittedAt`, err: `${p}lastPollError` };
  if (!io.memo[k.job]) {
    const s = await openSsh();
    try {
      if (opts.attachment) {
        await io.log(`Copying ${opts.attachment.name} to the helper's inbox over SFTP`);
        await helperOver(s).putAttachment(opts.attachment.name, await opts.attachment.read());
      }
      await helperOver(s).submit(job);
    } finally {
      s.close();
    }
    io.memo[k.job] = job.id;
    io.memo[k.lines] = 0;
    io.memo[k.at] = io.now().toISOString();
    await io.saveMemo();
    await io.log(`Handed to the Windows helper (job ${job.id}, type ${job.type})`);
  } else {
    await io.log('Resuming: polling the Windows helper');
  }
  for (;;) {
    let r: HelperPoll | null = null;
    try {
      const s = await openSsh();
      try {
        const h = helperOver(s);
        r = await h.poll(job.id, Number(io.memo[k.lines] ?? 0));
        // The runner exits between jobs; start it again if our job still waits.
        if (r.state === 'queued' && !r.taskRunning) await h.startTask();
      } finally {
        s.close();
      }
    } catch (err) {
      // The full error once; a repeat of the same error only as a short line (D-090).
      const message = (err as Error).message;
      if (message !== io.memo[k.err]) {
        await io.log(`Poll failed (will retry): ${message}`);
        io.memo[k.err] = message;
        await io.saveMemo();
      } else {
        await io.log('Poll failed again with the same error (will retry)');
      }
    }
    if (r) {
      const lines = Array.isArray(r.log) ? r.log : r.log ? [r.log as unknown as string] : [];
      if (lines.length) {
        await io.log(lines.join('\n'));
        io.memo[k.lines] = Number(io.memo[k.lines] ?? 0) + lines.length;
        await io.saveMemo();
      }
      if (r.state === 'done' && r.result) return r.result;
      if (r.state === 'missing') throw new Error(`The helper has no record of job ${job.id}`);
    }
    if (io.now().getTime() - new Date(String(io.memo[k.at])).getTime() > opts.maxMs) {
      throw new Error(`${opts.what} did not finish within ${Math.round(opts.maxMs / 60_000)} minutes (helper job ${job.id}; on the target: ${HELPER_ROOT}\\logs\\${job.id}.log)`);
    }
    await io.sleep(20_000);
  }
}
