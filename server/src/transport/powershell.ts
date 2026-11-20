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

export async function runPowerShell(ssh: SshSession, script: string, opts: { timeoutMs?: number; maxBytes?: number } = {}): Promise<ExecResult> {
  return ssh.exec(POWERSHELL_COMMAND, { stdin: script, timeoutMs: opts.timeoutMs ?? 120_000, maxBytes: opts.maxBytes });
}

/**
 * Runs a script whose last output is one JSON document. Anything printed before
 * the marker line is ignored, so module banners do not break parsing.
 */
export async function runPowerShellJson<T>(ssh: SshSession, script: string, opts: { timeoutMs?: number; maxBytes?: number } = {}): Promise<T> {
  const wrapped = `${script}\n`;
  const res = await runPowerShell(ssh, wrapped, opts);
  const marker = '##LIMINAL-JSON##';
  const idx = res.stdout.lastIndexOf(marker);
  if (res.code !== 0 || idx < 0) {
    const err = (res.stderr || res.stdout).trim().split(/\r?\n/).slice(-8).join('\n');
    throw new Error(`PowerShell failed (exit ${res.code}): ${err || 'no output'}`);
  }
  const json = res.stdout.slice(idx + marker.length).trim();
  try {
    return JSON.parse(json) as T;
  } catch {
    throw new Error(`PowerShell returned invalid JSON: ${json.slice(0, 200)}`);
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
