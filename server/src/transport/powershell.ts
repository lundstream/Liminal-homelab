// Runs PowerShell on Windows targets over OpenSSH. The script travels on stdin
// behind a short bootstrap passed as -EncodedCommand, which avoids both quoting
// problems and the cmd.exe 8191-character command line limit.
import type { ExecResult, SshSession } from './ssh';

const BOOTSTRAP = [
  '$ErrorActionPreference = "Stop"',
  '$ProgressPreference = "SilentlyContinue"',
  '[Console]::InputEncoding = [Text.Encoding]::UTF8',
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$__s = [Console]::In.ReadToEnd()',
  '& ([scriptblock]::Create($__s))',
].join('; ');

const ENCODED = Buffer.from(BOOTSTRAP, 'utf16le').toString('base64');

export const POWERSHELL_COMMAND = `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${ENCODED}`;

/** How a PowerShell call is described in errors and job logs (item 18d). */
export const POWERSHELL_FORM = 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <UTF-8 stdin bootstrap>, script on stdin';

export interface PowerShellOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /** What this call does, for error messages: "Windows helper: install". */
  label?: string;
}

const bounded = (s: string, n = 6000) => (s.length > n ? `${s.slice(0, n)}\n... (${s.length - n} more characters)` : s);

/** A failure with everything needed to diagnose it: what ran, exit code, full output. */
export class PowerShellError extends Error {
  constructor(label: string, public readonly result: ExecResult, extra = '') {
    super(
      `PowerShell "${label}" failed with exit code ${result.code ?? 'none'}${result.signal ? ` (signal ${result.signal})` : ''}${extra ? `: ${extra}` : ''}.\n` +
      `Command: ${POWERSHELL_FORM}\n` +
      `stderr:\n${bounded(result.stderr.trim()) || '(empty)'}\n` +
      `stdout:\n${bounded(result.stdout.trim()) || '(empty)'}`,
    );
  }
}

export async function runPowerShell(ssh: SshSession, script: string, opts: PowerShellOptions = {}): Promise<ExecResult> {
  return ssh.exec(POWERSHELL_COMMAND, { stdin: script, timeoutMs: opts.timeoutMs ?? 120_000, maxBytes: opts.maxBytes });
}

/** Like runPowerShell, but a non-zero exit code throws a PowerShellError. */
export async function runPowerShellChecked(ssh: SshSession, script: string, opts: PowerShellOptions = {}): Promise<ExecResult> {
  const res = await runPowerShell(ssh, script, opts);
  if (res.code !== 0) throw new PowerShellError(opts.label ?? 'script', res);
  return res;
}

/**
 * Runs a script whose last output is one JSON document. Anything printed before
 * the marker line is ignored, so module banners do not break parsing.
 */
export async function runPowerShellJson<T>(ssh: SshSession, script: string, opts: PowerShellOptions = {}): Promise<T> {
  const res = await runPowerShell(ssh, `${script}\n`, opts);
  const marker = '##LIMINAL-JSON##';
  const idx = res.stdout.lastIndexOf(marker);
  if (res.code !== 0 || idx < 0) throw new PowerShellError(opts.label ?? 'script', res, idx < 0 ? 'no result was printed' : '');
  const json = res.stdout.slice(idx + marker.length).trim();
  try {
    return JSON.parse(json) as T;
  } catch {
    throw new PowerShellError(opts.label ?? 'script', res, `the result is not valid JSON: ${json.slice(0, 200)}`);
  }
}

/** Appended to a script so its result object is emitted as marked JSON. */
export function emitJson(expr: string): string {
  return `Write-Output "##LIMINAL-JSON##"\n${expr} | ConvertTo-Json -Depth 8 -Compress`;
}

/** Quotes a value as a PowerShell single-quoted string literal. */
export function psq(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
