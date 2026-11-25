// Scripts and software installs on Linux (item 16) over SSH, as root. Long work runs
// detached (runDetached, D-076, D-121), so it survives the SSH session and an app
// restart. Parameters reach a script as environment variables from a file only root
// can read, removed before the script starts; nothing secret is ever on a command
// line. Decisions D-146, D-149.
import type { SshSession } from '../transport/ssh';
import { shq } from '../transport/ssh';
import type { ActionInspection, ActionResult, CheckLine, Detection, JobIO, TargetAction } from './types';
import { cleanProgress, JOB_ROOT, jobKey, runDetached, SUDO, type DetachedFile } from './linux-patch';

type ScriptAction = Extract<TargetAction, { kind: 'script' }>;

/** Exit codes of `timeout` when the time ran out (TERM, then KILL after 30 s). */
const TIMED_OUT = [124, 137];

function sections(stdout: string): Record<string, string[]> {
  const sec: Record<string, string[]> = {};
  let cur = '';
  for (const line of stdout.split('\n')) {
    const m = /^##(\w+)$/.exec(line.trim());
    if (m) {
      cur = m[1];
      sec[cur] = [];
    } else if (cur && line.trim()) sec[cur].push(line.trim());
  }
  return sec;
}

/** The interpreter a script's first line asks for ("#!/usr/bin/env bash" is bash on the path). */
export function interpreterOf(body: string): { check: string; label: string } | null {
  if (!body.startsWith('#!')) return null;
  const parts = body.split('\n')[0].slice(2).trim().split(/\s+/);
  if (!parts[0]) return null;
  if (parts[0].endsWith('/env') && parts[1]) return { check: `command -v ${shq(parts[1])} >/dev/null 2>&1`, label: parts[1] };
  return { check: `[ -x ${shq(parts[0])} ]`, label: parts[0] };
}

/** The environment file, the script file and the command that runs it (no secret on any command line). */
export function scriptCommand(dir: string, a: ScriptAction): { command: string; files: DetachedFile[]; display: string } {
  const shebang = !!interpreterOf(a.body);
  const files: DetachedFile[] = [{ name: 'script', content: a.body.endsWith('\n') ? a.body : `${a.body}\n` }];
  if (a.params.length) files.push({ name: 'params.env', content: `${a.params.map((p) => `${p.name}=${shq(p.value)}`).join('\n')}\n` });
  const run = shebang ? `${dir}/script` : `/bin/sh ${dir}/script`;
  const command = [
    'umask 077',
    `mkdir -p ${dir}/work && cd ${dir}/work`,
    `if [ -f ${dir}/params.env ]; then set -a; . ${dir}/params.env; set +a; rm -f ${dir}/params.env; fi`,
    shebang ? `chmod 700 ${dir}/script` : ':',
    `if command -v timeout >/dev/null 2>&1; then timeout -k 30 ${a.timeoutSeconds} ${run}; else ${run}; fi`,
  ].join('\n');
  const display = `timeout -k 30 ${a.timeoutSeconds} ${shebang ? 'script (its own first line names the interpreter)' : '/bin/sh script'}, as root, in a private folder${a.params.length ? `; parameters as environment variables: ${a.params.map((p) => p.name).join(', ')}` : ''}`;
  return { command, files, display };
}

/** Read-only detection; a command rule runs only in a real run (it is the owner's code). */
function detectionScript(d: Detection | null | undefined, dryRun: boolean): string {
  if (!d) return '';
  if (d.kind === 'file') return `echo "##detect"; if [ -e ${shq(d.path)} ]; then echo yes; else echo no; fi`;
  if (d.kind === 'command' && !dryRun) return `echo "##detect"; if $SUDO sh -c ${shq(d.command)} >/dev/null 2>&1; then echo "rc=0"; else echo "rc=$?"; fi`;
  return '';
}

export async function linuxInspectAction(ssh: SshSession, a: TargetAction, io: JobIO): Promise<ActionInspection> {
  if (a.kind === 'zip' || a.kind === 'winget') throw new Error(`${a.kind} packages are for Windows targets`);
  if (a.kind === 'package') return linuxInspectPackage(ssh, a);
  const interp = interpreterOf(a.body);
  const detection = a.op === 'install' ? a.detection ?? null : null;
  const res = await ssh.exec(`sh -c ${shq(`
${SUDO}
echo "##timeout"; if command -v timeout >/dev/null 2>&1; then echo yes; else echo no; fi
echo "##interp"; ${interp ? `if ${interp.check}; then echo yes; else echo no; fi` : 'echo sh'}
${detectionScript(detection, io.dryRun)}
`)}`, { timeoutMs: 60_000 });
  const sec = sections(res.stdout);
  const lines: CheckLine[] = [];
  const hasTimeout = sec.timeout?.[0] === 'yes';
  lines.push({
    name: 'Time limit', ok: true, warning: !hasTimeout,
    detail: hasTimeout ? `The script is stopped after ${a.timeoutSeconds} s` : `"timeout" is not installed: after ${a.timeoutSeconds} s the app stops waiting, but cannot stop the script`,
  });
  if (interp) {
    const ok = sec.interp?.[0] === 'yes';
    lines.push({ name: 'Interpreter', ok, detail: ok ? `${interp.label} is there` : `The script's first line asks for ${interp.label}, which is not on this machine`, fix: ok ? undefined : `Install ${interp.label} on the target, or change the script's first line` });
  }
  const { display } = scriptCommand(`${JOB_ROOT}/${jobKey(io.jobId, 'action')}`, a);
  let installed: boolean | null = null;
  let detail = '';
  if (detection) {
    const d = sec.detect?.[0];
    if (detection.kind === 'file') {
      installed = d === 'yes';
      detail = installed ? `${detection.path} exists` : `${detection.path} does not exist`;
    } else if (detection.kind === 'command' && d?.startsWith('rc=')) {
      const rc = Number(d.slice(3));
      installed = rc === detection.expectExit;
      detail = `the detection command exited ${rc} (${installed ? 'installed' : 'not installed'} when ${detection.expectExit})`;
    } else {
      detail = 'the detection command runs first in a real run (never in a dry run)';
    }
  }
  return { lines, installed, detail, command: display };
}

/** Runs a script detached and waits for it; the result is kept before the job folder is removed. */
export async function linuxRunScript(openSsh: () => Promise<SshSession>, io: JobIO, a: ScriptAction): Promise<ActionResult> {
  const key = jobKey(io.jobId, 'action');
  const doneKey = `actionDone:${key}`;
  const kept = io.memo[doneKey] as { rc: number; tail: string; seconds: number } | undefined;
  let rc: number;
  let tail: string;
  let seconds: number;
  if (kept) {
    ({ rc, tail, seconds } = kept);
  } else {
    const dir = `${JOB_ROOT}/${key}`;
    const { command, files, display } = scriptCommand(dir, a);
    await io.log(`Running ${a.name} v${a.version}: ${display}`);
    const res = await runDetached(openSsh, io, key, command, { timeoutMs: (a.timeoutSeconds + 120) * 1000, files });
    rc = res.rc;
    tail = res.tail;
    seconds = Math.round((io.now().getTime() - new Date(String(io.memo[`detached:${key}`])).getTime()) / 1000);
    // Kept before cleaning up, so a restart in between does not look for a folder that is gone.
    io.memo[doneKey] = { rc, tail, seconds };
    await io.saveMemo();
    await removeJobFolder(openSsh, io, dir);
  }
  const last = tail.split('\n').map(cleanProgress).filter((l) => l.trim()).slice(-5).join(' | ');
  if (TIMED_OUT.includes(rc) && !a.expectedExitCodes.includes(rc)) {
    throw new Error(`${a.name} did not finish within ${a.timeoutSeconds} s and was stopped (exit ${rc})${last ? `. Last lines: ${last}` : ''}`);
  }
  if (!a.expectedExitCodes.includes(rc)) throw new Error(`${a.name} exited with ${rc}, expected ${a.expectedExitCodes.join(' or ')}${last ? `. Last lines: ${last}` : ''}`);
  return { exitCode: rc, summary: `${a.name} v${a.version} exited ${rc} after ${seconds} s`, changed: true };
}

async function removeJobFolder(openSsh: () => Promise<SshSession>, io: JobIO, dir: string) {
  try {
    const s = await openSsh();
    try {
      await s.exec(`sh -c ${shq(`${SUDO}\n$SUDO rm -rf ${dir}`)}`, { timeoutMs: 60_000 });
    } finally {
      s.close();
    }
  } catch (err) {
    await io.log(`Could not remove ${dir} on the target (remove it by hand): ${(err as Error).message}`);
  }
}

export async function linuxRunAction(openSsh: () => Promise<SshSession>, io: JobIO, a: TargetAction): Promise<ActionResult> {
  if (a.kind === 'script') return linuxRunScript(openSsh, io, a);
  if (a.kind === 'package') return linuxRunPackage(openSsh, io, a);
  throw new Error(`${a.kind} packages are for Windows targets`);
}

// ---------------------------------------------------------------------------
// Packages of the distribution's package manager (item 16.3).
// ---------------------------------------------------------------------------
type PackageAction = Extract<TargetAction, { kind: 'package' }>;

/** Package names and versions as apt and dnf write them; nothing else reaches a command line. */
export const PACKAGE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+:~-]{0,127}$/;

/** The exact command for an install or removal (apt keeps local config files, like patching). */
export function packageCommand(pm: 'apt' | 'dnf', a: PackageAction): string {
  if (!PACKAGE_TOKEN.test(a.name) || (a.version && !PACKAGE_TOKEN.test(a.version))) throw new Error(`"${a.name}${a.version ? ` ${a.version}` : ''}" is not a package name and version this app runs`);
  if (pm === 'apt') {
    const env = 'export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a';
    if (a.op === 'uninstall') return `${env} && apt-get remove -y -q ${a.name}`;
    return `${env} && apt-get update -q && apt-get install -y -q -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold ${a.name}${a.version ? `=${a.version}` : ''}`;
  }
  return a.op === 'uninstall' ? `dnf -y remove ${a.name}` : `dnf -y install ${a.name}${a.version ? `-${a.version}` : ''}`;
}

/** What the package database says, read only: the manager, the installed version, the candidate. */
export function parsePackageState(stdout: string): { pm: 'apt' | 'dnf' | null; installed: string | null; candidate: string | null } {
  const sec = sections(stdout);
  const pm = sec.pm?.[0] === 'apt' || sec.pm?.[0] === 'dnf' ? sec.pm[0] : null;
  let installed: string | null = null;
  const st = sec.status?.[0] ?? '';
  if (pm === 'apt') {
    const [status, version] = st.split('\t');
    if (/ installed$/.test(status ?? '') && version) installed = version;
  } else if (pm === 'dnf' && st && !/not installed/.test(st)) installed = st;
  const cand = (sec.candidate ?? []).find((l) => l.startsWith('Candidate:'))?.slice('Candidate:'.length).trim() ?? null;
  return { pm, installed, candidate: cand && cand !== '(none)' ? cand : null };
}

async function packageState(ssh: SshSession, name: string) {
  if (!PACKAGE_TOKEN.test(name)) throw new Error(`"${name}" is not a package name`);
  const res = await ssh.exec(`sh -c ${shq(`
echo "##pm"; if command -v apt-get >/dev/null 2>&1; then echo apt; elif command -v dnf >/dev/null 2>&1; then echo dnf; else echo none; fi
echo "##status"; if command -v dpkg-query >/dev/null 2>&1; then dpkg-query -W -f='\${Status}\t\${Version}\\n' ${name} 2>/dev/null; elif command -v rpm >/dev/null 2>&1; then rpm -q --qf '%{VERSION}-%{RELEASE}\\n' ${name} 2>/dev/null; fi
echo "##candidate"; if command -v apt-cache >/dev/null 2>&1; then apt-cache policy ${name} 2>/dev/null; fi
`)}`, { timeoutMs: 60_000 });
  return parsePackageState(res.stdout);
}

async function linuxInspectPackage(ssh: SshSession, a: PackageAction): Promise<ActionInspection> {
  const st = await packageState(ssh, a.name);
  const lines: CheckLine[] = [];
  if (!st.pm) {
    lines.push({ name: 'Package manager', ok: false, detail: 'Neither apt nor dnf found', fix: 'Use a script from the library to install on this machine' });
    return { lines, installed: null, detail: 'no package manager' };
  }
  const want = a.version;
  const installed = st.installed !== null && (!want || st.installed === want || st.installed.endsWith(`:${want}`));
  const detail = st.installed ? `${a.name} ${st.installed} is installed${want && !installed ? ` (not ${want})` : ''}` : `${a.name} is not installed`;
  if (a.op === 'install' && st.pm === 'apt' && !installed) {
    lines.push(st.candidate
      ? { name: 'In the package lists', ok: true, detail: `${a.name} ${st.candidate} can be installed${want && want !== st.candidate ? ` (asked for ${want})` : ''}` }
      : { name: 'In the package lists', ok: true, warning: true, detail: `${a.name} is not in the package lists as they are now; a real run refreshes them first (apt-get update), and fails if it is still not found` });
  }
  return { lines, installed, detail, command: packageCommand(st.pm, a) };
}

async function linuxRunPackage(openSsh: () => Promise<SshSession>, io: JobIO, a: PackageAction): Promise<ActionResult> {
  const key = jobKey(io.jobId, 'action');
  const doneKey = `actionDone:${key}`;
  let kept = io.memo[doneKey] as { rc: number; tail: string; seconds: number; pm: 'apt' | 'dnf' } | undefined;
  if (!kept) {
    const s = await openSsh();
    let pm: 'apt' | 'dnf' | null;
    try {
      pm = (await packageState(s, a.name)).pm;
    } finally {
      s.close();
    }
    if (!pm) throw new Error('Neither apt nor dnf found on the target');
    const cmd = packageCommand(pm, a);
    await io.log(`Running as root: ${cmd}`);
    const dir = `${JOB_ROOT}/${key}`;
    const res = await runDetached(openSsh, io, key, cmd, { timeoutMs: (a.timeoutSeconds + 120) * 1000 });
    const seconds = Math.round((io.now().getTime() - new Date(String(io.memo[`detached:${key}`])).getTime()) / 1000);
    kept = { rc: res.rc, tail: res.tail, seconds, pm };
    io.memo[doneKey] = kept;
    await io.saveMemo();
    await removeJobFolder(openSsh, io, dir);
  }
  if (kept.rc !== 0) {
    const last = kept.tail.split('\n').map(cleanProgress).filter((l) => l.trim()).slice(-5).join(' | ');
    throw new Error(`${kept.pm === 'apt' ? 'apt-get' : 'dnf'} exited with ${kept.rc} while ${a.op === 'install' ? 'installing' : 'removing'} ${a.name}${last ? `: ${last}` : ''}`);
  }
  return { exitCode: 0, summary: `${a.op === 'install' ? 'Installed' : 'Removed'} ${a.name}${a.version ? ` ${a.version}` : ''} in ${kept.seconds} s`, changed: true };
}
