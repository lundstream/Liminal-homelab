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

const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/**
 * PowerShell writes its error stream as CLIXML ("#< CLIXML <Objs ...>") when it is not attached
 * to a console, which is how the app runs it over SSH. This turns that back into the lines the
 * owner would see in a console: the error, warning and information strings, with XML entities
 * and PowerShell's _xHHHH_ escapes decoded; progress records are dropped. Other text is
 * returned unchanged (D-166: on the lab, a failed helper install showed only the CLIXML).
 */
export function readablePowerShellText(text: string): string {
  const at = text.indexOf('#< CLIXML');
  if (at < 0) return text;
  const before = text.slice(0, at);
  const strings = [...text.slice(at).matchAll(/<S S="(Error|Warning|Information|Verbose|Debug)">([\s\S]*?)<\/S>/g)].map(([, kind, body]) => {
    const decoded = body
      .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&(lt|gt|amp|quot|apos);/g, (_, e: string) => XML_ENTITIES[e])
      .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)));
    return kind === 'Error' ? decoded : `${kind}: ${decoded}`;
  });
  return `${before}${strings.join('')}`.replace(/\r\n/g, '\n').trim();
}

/** A failure with everything needed to diagnose it: what ran, exit code, full output. */
export class PowerShellError extends Error {
  constructor(label: string, public readonly result: ExecResult, extra = '') {
    super(
      `PowerShell "${label}" failed with exit code ${result.code ?? 'none'}${result.signal ? ` (signal ${result.signal})` : ''}${extra ? `: ${extra}` : ''}.\n` +
      `Command: ${POWERSHELL_FORM}\n` +
      `stderr:\n${bounded(readablePowerShellText(result.stderr).trim()) || '(empty)'}\n` +
      `stdout:\n${bounded(readablePowerShellText(result.stdout).trim()) || '(empty)'}`,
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
