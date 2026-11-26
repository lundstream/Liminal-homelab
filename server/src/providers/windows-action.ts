// Scripts and software installs on Windows (item 16), as SYSTEM, only through the
// helper interface (windows-helper.ts). Zip installs with a file rule and winget ran for
// real on the lab (item 27); what has not (PowerShell scripts, registry and command
// detection) is said in the preflight and the job log (windowsFakesOnly). Decisions D-147,
// D-150, D-177.
import type { SshSession } from '../transport/ssh';
import type { ActionInspection, ActionResult, AttachmentSource, CheckLine, JobIO, TargetAction } from './types';
import { HELPER_SINCE, helperAtLeast, helperOver, runHelperJob, type HelperJobFile, type HelperJobType } from './windows-helper';
import { helperFiles } from '../lib/windows-helper-files';

/** winget ships with Windows 10 1809 / Windows Server 2019 (build 17763) and later. */
export const WINGET_MIN_BUILD = 17763;
const WINGET_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;

function helperType(a: TargetAction): HelperJobType {
  if (a.kind === 'script') return 'script';
  if (a.kind === 'zip') return a.op === 'install' ? 'install-zip' : 'uninstall-zip';
  if (a.kind === 'winget') return 'winget';
  throw new Error('Distribution packages are for Linux targets');
}

export function wingetCommand(a: Extract<TargetAction, { kind: 'winget' }>): string {
  if (!WINGET_ID.test(a.id) || (a.version && !WINGET_ID.test(a.version))) throw new Error(`"${a.id}" is not a winget package id this app runs`);
  return a.op === 'install'
    ? `winget install --id "${a.id}" --exact --silent --scope machine --accept-package-agreements --accept-source-agreements --disable-interactivity${a.version ? ` --version "${a.version}"` : ''}`
    : `winget uninstall --id "${a.id}" --exact --silent --accept-source-agreements --disable-interactivity`;
}

/** The job file a Windows action becomes (secret values travel only inside it, never on a command line). */
export function helperJobFor(jobId: string, a: TargetAction, attachmentName: string | null): HelperJobFile {
  const id = `${jobId}-action`;
  if (a.kind === 'script') {
    return {
      version: 1, id, type: 'script', attachment: null, timeoutSeconds: a.timeoutSeconds, expectedExitCodes: a.expectedExitCodes,
      payload: { script: a.body, parameters: Object.fromEntries(a.params.map((p) => [p.name, p.value])), secretNames: a.params.filter((p) => p.secret).map((p) => p.name) },
    };
  }
  if (a.kind === 'zip') {
    return {
      version: 1, id, type: helperType(a), attachment: { name: attachmentName!, sha256: a.file.sha256 }, timeoutSeconds: a.timeoutSeconds,
      expectedExitCodes: a.expectedExitCodes, payload: { installCommand: a.installCommand, uninstallCommand: a.uninstallCommand, detection: a.detection },
    };
  }
  if (a.kind === 'winget') {
    wingetCommand(a);
    return { version: 1, id, type: 'winget', attachment: null, timeoutSeconds: a.timeoutSeconds, expectedExitCodes: [0], payload: { id: a.id, version: a.version, op: a.op } };
  }
  throw new Error('Distribution packages are for Linux targets');
}

/**
 * What has still only run against fakes, said where the owner relies on it. Zip installs with a
 * file rule and winget installs ran for real on the lab (Windows Server 2025, item 27); PowerShell
 * scripts and the registry and command rules have not (docs/verification-log.md).
 */
export function windowsFakesOnly(a: TargetAction): string | null {
  if (a.kind === 'script') return 'PowerShell scripts through the Windows helper have only been verified against fakes so far (docs/verification-log.md); try one machine first';
  if (a.kind === 'zip' && a.detection && a.detection.kind !== 'file') {
    return `Detection by ${a.detection.kind === 'registry' ? 'a registry value' : 'a command'} has only been verified against fakes; zip installs with a file rule ran for real (docs/verification-log.md)`;
  }
  return null;
}

export async function windowsInspectAction(ssh: SshSession, a: TargetAction, io: JobIO): Promise<ActionInspection> {
  const h = helperOver(ssh);
  const untried = windowsFakesOnly(a);
  const lines: CheckLine[] = untried ? [{ name: 'Verified only against fakes', ok: true, warning: true, detail: untried }] : [];
  const type = helperType(a);
  const status = await h.status();
  const need = HELPER_SINCE[type];
  const bundled = helperFiles().version;
  const helperOk = status.installed && helperAtLeast(status.version, need);
  lines.push({
    name: 'Windows helper for this job', ok: helperOk,
    detail: !status.installed ? 'Not installed' : helperOk ? `Version ${status.version} runs ${type} jobs` : `Version ${status.version} is older than ${need}, which ${type} jobs need (this app ships ${bundled})`,
    fix: helperOk ? undefined : 'Targets > this target > Helper > Install (it shows the scripts first and runs as a job).',
  });
  let installed: boolean | null = null;
  let detail = '';
  let command: string | undefined;
  if (a.kind === 'script') {
    command = `powershell.exe -File script.ps1 as SYSTEM, named parameters from a file deleted before it runs${a.params.length ? `: ${a.params.map((p) => p.name).join(', ')}` : ''}; stopped after ${a.timeoutSeconds} s`;
  } else if (a.kind === 'winget') {
    command = wingetCommand(a);
    const w = await h.wingetInfo();
    if (w.build && w.build < WINGET_MIN_BUILD) {
      lines.push({ name: 'winget', ok: false, detail: `This Windows version (build ${w.build}) does not support winget: Windows 10 1809, Windows Server 2019 or later is needed`, fix: 'Use a zip package for this machine instead' });
    } else if (!w.path) {
      lines.push({ name: 'winget', ok: false, detail: `winget is not installed: ${w.error ?? 'App Installer was not found'}`, fix: 'Install App Installer (Microsoft.DesktopAppInstaller) for all users on this machine, or use a zip package instead' });
    } else {
      lines.push({ name: 'winget', ok: true, detail: `${w.version ?? 'version unknown'} at ${w.path} (${w.source}); run as SYSTEM from there, since winget is not on the path for SYSTEM` });
    }
    detail = 'winget checks whether it is installed when the job runs';
  } else if (a.kind === 'zip') {
    command = a.op === 'install' ? a.installCommand : a.uninstallCommand ?? undefined;
    if (a.op === 'uninstall' && !a.uninstallCommand) lines.push({ name: 'Uninstall command', ok: false, detail: 'This package has no uninstall command', fix: 'Add a version of the package with an uninstall command' });
    if (a.detection && a.detection.kind !== 'command') {
      const d = await h.detect(a.detection);
      installed = d.installed;
      detail = d.detail;
    } else if (a.detection) {
      detail = io.dryRun ? 'the detection command runs first in a real run, as SYSTEM (never in a dry run)' : 'the helper runs the detection command first, as SYSTEM';
    } else {
      detail = 'no detection rule: it runs every time';
    }
  }
  return { lines, installed, detail, command };
}

export async function windowsRunAction(openSsh: () => Promise<SshSession>, io: JobIO, a: TargetAction, files: AttachmentSource): Promise<ActionResult> {
  if (a.kind === 'package') throw new Error('Distribution packages are for Linux targets');
  const untried = windowsFakesOnly(a);
  await io.log(`Through the Windows helper as SYSTEM.${untried ? ` Note: ${untried}.` : ''}`);
  const attachmentName = a.kind === 'zip' ? `${io.jobId}-${a.file.name.replace(/[^A-Za-z0-9._-]/g, '_')}` : null;
  const job = helperJobFor(io.jobId, a, attachmentName);
  const r = await runHelperJob(openSsh, io, job, {
    memoPrefix: 'action',
    maxMs: (a.timeoutSeconds + 15 * 60) * 1000,
    what: a.kind === 'script' ? `The script ${a.name}` : a.kind === 'winget' ? `winget ${a.op} ${a.id}` : `The ${a.op} from ${a.file.name}`,
    attachment: a.kind === 'zip' ? { name: attachmentName!, read: () => files.read(a.file) } : undefined,
  });
  const res = r as typeof r & { timedOut?: boolean; unchanged?: boolean };
  const name = a.kind === 'script' ? a.name : a.kind === 'winget' ? a.id : a.file.name;
  if (res.timedOut) throw new Error(`${name} did not finish within ${a.timeoutSeconds} s and was stopped`);
  if (res.state !== 'succeeded') {
    const expected = a.kind === 'winget' ? [0] : a.expectedExitCodes;
    throw new Error(`${name}: ${res.summary || `exited with ${res.exitCode}`}${res.exitCode !== -1 ? `, expected ${expected.join(' or ')}` : ''} (helper job ${job.id})`);
  }
  if (res.unchanged) return { exitCode: res.exitCode, summary: `Nothing to do: ${res.detail ?? res.summary}`, changed: false };
  if (res.rebootRequired) await io.log('The installer asks for a restart to finish (exit 3010); the job does not restart the machine');
  return { exitCode: res.exitCode, summary: a.kind === 'script' ? `${a.name} v${a.version} exited ${res.exitCode}` : `${a.op === 'install' ? 'Installed' : 'Removed'} ${name}${res.detail ? ` (${res.detail})` : ''}`, changed: true };
}
