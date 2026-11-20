// Patching Linux over SSH. Long work runs detached on the target so it survives
// the SSH session and a restart of the app: as a transient systemd unit (output
// in the journal) where systemd runs, otherwise under setsid with a log file.
// The exit code always lands in /var/lib/liminal-jobs/<key>/rc; the app polls it.
import type { SshSession } from '../transport/ssh';
import { shq } from '../transport/ssh';
import type { ApplyResult, CheckLine, HealthCheckDef, HealthResult, JobIO, ProbeResult } from './types';
import { parseKv } from './common';
import { runRemoteChecks } from './health';
import { BRAND } from '../brand';

const JOB_ROOT = '/var/lib/liminal-jobs';
const SUDO = 'SUDO=""; [ "$(id -u)" != 0 ] && SUDO="sudo -n"';

export const jobKey = (jobId: string, step: string) => `${jobId.replace(/-/g, '').slice(0, 16)}-${step}`;

export interface DetachedStatus {
  state: 'not_started' | 'running' | 'done';
  rc: number | null;
  output: string;
  systemd: boolean;
}

/** Starts `command` detached unless this key already started (idempotent on resume). */
export async function startDetached(ssh: SshSession, key: string, command: string): Promise<void> {
  const dir = `${JOB_ROOT}/${key}`;
  const runScript = [
    '#!/bin/sh',
    `cd /`,
    `( ${command} )`,
    `rc=$?`,
    `echo $rc > ${dir}/rc.tmp && mv ${dir}/rc.tmp ${dir}/rc`,
    'exit $rc',
  ].join('\n');
  const script = `
set -e
${SUDO}
$SUDO mkdir -p ${dir}
if [ -f ${dir}/started ]; then echo already=1; exit 0; fi
$SUDO tee ${dir}/run.sh >/dev/null
$SUDO chmod 700 ${dir}/run.sh
$SUDO touch ${dir}/started
if [ -d /run/systemd/system ] && command -v systemd-run >/dev/null 2>&1; then
  $SUDO systemd-run --unit=liminal-${key} --description=${shq(`${BRAND.shortName} job ${key}`)} --collect --quiet /bin/sh ${dir}/run.sh
  echo mode=systemd
else
  $SUDO sh -c ${shq(`setsid nohup /bin/sh ${dir}/run.sh > ${dir}/output.log 2>&1 < /dev/null &`)}
  echo mode=setsid
fi
`;
  // The run script travels on stdin (after the shell script reads it with tee).
  const res = await ssh.exec(`sh -c ${shq(script)}`, { stdin: runScript + '\n', timeoutMs: 60_000 });
  if (res.code !== 0) throw new Error(`Could not start the job on the target: ${(res.stderr || res.stdout).trim().slice(0, 400)}`);
}

export async function pollDetached(ssh: SshSession, key: string): Promise<DetachedStatus> {
  const dir = `${JOB_ROOT}/${key}`;
  const res = await ssh.exec(`sh -c ${shq(`
${SUDO}
if [ ! -f ${dir}/started ]; then echo "##state"; echo not_started; exit 0; fi
echo "##state"; if [ -f ${dir}/rc ]; then echo done; else echo running; fi
echo "##rc"; cat ${dir}/rc 2>/dev/null
echo "##output"
if [ -f ${dir}/output.log ]; then tail -c 30000 ${dir}/output.log;
else $SUDO journalctl -u liminal-${key} -o cat --no-pager 2>/dev/null | tail -c 30000; fi
`)}`, { timeoutMs: 60_000, maxBytes: 64 * 1024 });
  const sections: Record<string, string> = {};
  let cur = '';
  for (const line of res.stdout.split('\n')) {
    const m = /^##(\w+)$/.exec(line);
    if (m) {
      cur = m[1];
      sections[cur] = '';
    } else if (cur) sections[cur] += line + '\n';
  }
  const state = (sections.state ?? '').trim() as DetachedStatus['state'];
  const rcText = (sections.rc ?? '').trim();
  return { state: state || 'not_started', rc: rcText ? Number(rcText) : null, output: sections.output ?? '', systemd: !/output\.log/.test(res.stdout) };
}

/** Runs a command detached and waits for it, resuming after a restart of the app. */
export async function runDetached(ssh: () => Promise<SshSession>, io: JobIO, key: string, command: string, opts: { timeoutMs: number; pollMs?: number }): Promise<{ rc: number; output: string }> {
  const memoKey = `detached:${key}`;
  if (!io.memo[memoKey]) {
    const s = await ssh();
    try {
      await startDetached(s, key, command);
    } finally {
      s.close();
    }
    io.memo[memoKey] = io.now().toISOString();
    await io.saveMemo();
    await io.log(`Started on the target (key ${key})`);
  } else {
    await io.log(`Resuming: polling the job started at ${io.memo[memoKey]}`);
  }
  const started = new Date(String(io.memo[memoKey])).getTime();
  let lastLen = 0;
  for (;;) {
    let st: DetachedStatus | null = null;
    try {
      const s = await ssh();
      try {
        st = await pollDetached(s, key);
      } finally {
        s.close();
      }
    } catch (err) {
      await io.log(`Poll failed (will retry): ${(err as Error).message}`);
    }
    if (st) {
      const lines = st.output.split('\n');
      if (lines.length > lastLen + 1) {
        const fresh = lines.slice(Math.max(lastLen, lines.length - 40), -1).filter((l) => l.trim());
        if (fresh.length) await io.log(fresh.join('\n'));
        lastLen = lines.length;
      }
      if (st.state === 'done') return { rc: st.rc ?? -1, output: st.output };
      if (st.state === 'not_started') throw new Error('The job is not on the target any more (was the machine reset?)');
    }
    if (io.now().getTime() - started > opts.timeoutMs) throw new Error(`Timed out after ${Math.round(opts.timeoutMs / 60_000)} minutes`);
    await io.sleep(opts.pollMs ?? 10_000);
  }
}

export const APT_UPGRADE = [
  'export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a',
  'apt-get update -q',
  'apt-get -y -q -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold dist-upgrade',
].join(' && ');

export const DNF_UPGRADE = 'dnf -y upgrade --refresh';

const REBOOT_CHECK = `
${SUDO}
newest=$(ls -1 /boot 2>/dev/null | sed -n 's/^vmlinuz-//p' | sort -V | tail -n 1)
running=$(uname -r)
if [ -f /var/run/reboot-required ]; then echo reboot=yes;
elif command -v dnf >/dev/null 2>&1 && ! $SUDO dnf -q needs-restarting -r >/dev/null 2>&1; then echo reboot=yes;
elif [ -n "$newest" ] && [ "$newest" != "$running" ]; then echo reboot=yes;
else echo reboot=no; fi
`;

const SAFE_TOKEN = /^[A-Za-z0-9._+:~-]+$/;

/**
 * Holds (item 18b): exact versions rolled back earlier are excluded from this run.
 * apt: an apt preferences file pins each held version to priority -1 (newer versions
 * still install); written base64-encoded so package text never reaches the shell.
 * dnf: --exclude per held name-version.
 */
export function holdCommands(packageManager: 'apt' | 'dnf', holds: Array<{ name: string; version: string }>): { before: string; dnfArgs: string } {
  const safe = holds.filter((h) => SAFE_TOKEN.test(h.name) && SAFE_TOKEN.test(h.version));
  if (packageManager === 'apt') {
    const file = '/etc/apt/preferences.d/liminal-holds';
    if (!safe.length) return { before: `rm -f ${file}`, dnfArgs: '' };
    const body = safe.map((h) => `Explanation: held back after a rollback\nPackage: ${h.name}\nPin: version ${h.version}\nPin-Priority: -1\n`).join('\n');
    return { before: `echo ${Buffer.from(body).toString('base64')} | base64 -d > ${file}`, dnfArgs: '' };
  }
  return { before: 'true', dnfArgs: safe.map((h) => ` --exclude=${h.name}-${h.version.replace(/^\d+:/, '')}`).join('') };
}

export async function linuxApply(ssh: () => Promise<SshSession>, io: JobIO, packageManager: 'apt' | 'dnf'): Promise<ApplyResult> {
  const key = jobKey(io.jobId, 'apply');
  const holds = (io.memo.hold as Array<{ name: string; version: string }> | undefined) ?? [];
  const h = holdCommands(packageManager, holds);
  if (holds.length) await io.log(`Held back in this run: ${holds.map((x) => `${x.name} ${x.version}`).join(', ')}`);
  const cmd = packageManager === 'apt' ? `${h.before} && ${APT_UPGRADE}` : `${DNF_UPGRADE}${h.dnfArgs}`;
  await io.log(`Running: ${cmd}`);
  const { rc, output } = await runDetached(ssh, io, key, cmd, { timeoutMs: 3 * 3600_000 });
  if (rc !== 0) throw new Error(`The package manager exited with ${rc}: ${output.trim().split('\n').slice(-5).join(' | ')}`);
  const s = await ssh();
  try {
    const r = await s.exec(`sh -c ${shq(REBOOT_CHECK)}`, { timeoutMs: 120_000 });
    const rebootRequired = parseKv(r.stdout).reboot === 'yes';
    const changed = /\b(\d+) upgraded|Upgraded:|Installed:/.test(output) && !/^0 upgraded, 0 newly installed/m.test(output);
    return { changed, rebootRequired, summary: output.trim().split('\n').filter((l) => /upgraded|Complete!/.test(l)).pop() ?? 'done' };
  } finally {
    s.close();
  }
}

export async function linuxPreflight(ssh: SshSession, io: JobIO): Promise<CheckLine[]> {
  const res = await ssh.exec(`sh -c ${shq(`
${SUDO}
echo "##df"; df -Pk / /var /boot 2>/dev/null | awk 'NR>1 {print $6"="$4}'
echo "##pm"; if command -v apt-get >/dev/null 2>&1; then echo apt; elif command -v dnf >/dev/null 2>&1; then echo dnf; else echo none; fi
echo "##busy"; pgrep -x -l 'apt-get|apt|dpkg|unattended-upgr|dnf|yum' 2>/dev/null | head -n 3
echo "##sudo"; if [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; then echo ok; else echo no; fi
echo "##services"; systemctl list-units --type=service --state=running --no-legend --plain 2>/dev/null | awk '{print $1}'
echo "##failed"; systemctl list-units --state=failed --no-legend --plain 2>/dev/null | awk '{print $1}'
`)}`, { timeoutMs: 60_000 });
  const sec: Record<string, string[]> = {};
  let cur = '';
  for (const line of res.stdout.split('\n')) {
    const m = /^##(\w+)$/.exec(line);
    if (m) {
      cur = m[1];
      sec[cur] = [];
    } else if (cur && line.trim()) sec[cur].push(line.trim());
  }
  const lines: CheckLine[] = [{ name: 'Reachable', ok: true, detail: 'SSH works' }];
  const free = Object.fromEntries((sec.df ?? []).map((l) => l.split('=') as [string, string]));
  const need: Array<[string, number]> = [['/', 1024 * 1024], ['/var', 1024 * 1024], ['/boot', 150 * 1024]];
  for (const [mount, kb] of need) {
    if (free[mount] === undefined) continue;
    const have = Number(free[mount]);
    lines.push({ name: `Free space on ${mount}`, ok: have >= kb, detail: `${Math.round(have / 1024)} MB free, ${Math.round(kb / 1024)} MB needed` });
  }
  const pm = (sec.pm ?? [])[0];
  lines.push({ name: 'Package manager', ok: pm === 'apt' || pm === 'dnf', detail: pm ?? 'unknown' });
  lines.push({ name: 'Root access', ok: (sec.sudo ?? [])[0] === 'ok', detail: (sec.sudo ?? [])[0] === 'ok' ? 'root or passwordless sudo' : 'sudo needs a password' });
  const busy = sec.busy ?? [];
  lines.push({ name: 'No package operation running', ok: busy.length === 0, detail: busy.length ? `Busy: ${busy.join(', ')}` : 'idle' });
  // Health baseline: what ran before, so the health check can compare.
  io.memo.servicesBefore = sec.services ?? [];
  io.memo.failedBefore = sec.failed ?? [];
  io.memo.packageManager = pm;
  return lines;
}

export async function linuxProbe(ssh: SshSession): Promise<ProbeResult> {
  const r = await ssh.exec("cut -d' ' -f1 /proc/uptime", { timeoutMs: 20_000 });
  return { up: r.code === 0, uptimeSeconds: Math.round(Number(r.stdout.trim()) || 0) };
}

export async function linuxReboot(ssh: SshSession): Promise<void> {
  // Delayed by a second so the SSH command returns before the connection drops.
  await ssh.exec(`sh -c ${shq(`${SUDO}; $SUDO sh -c 'sleep 2; (systemctl reboot || reboot)' >/dev/null 2>&1 &`)}`, { timeoutMs: 20_000 }).catch(() => undefined);
}

export async function linuxHealth(ssh: SshSession, host: string, checks: HealthCheckDef[], io: JobIO): Promise<HealthResult> {
  const lines: CheckLine[] = [{ name: 'Reachable', ok: true, detail: 'SSH works' }];
  const r = await ssh.exec(`sh -c ${shq(`
echo "##state"; systemctl is-system-running 2>/dev/null
echo "##services"; systemctl list-units --type=service --state=running --no-legend --plain 2>/dev/null | awk '{print $1}'
echo "##failed"; systemctl list-units --state=failed --no-legend --plain 2>/dev/null | awk '{print $1}'
`)}`, { timeoutMs: 60_000 });
  const sec: Record<string, string[]> = {};
  let cur = '';
  for (const line of r.stdout.split('\n')) {
    const m = /^##(\w+)$/.exec(line);
    if (m) {
      cur = m[1];
      sec[cur] = [];
    } else if (cur && line.trim()) sec[cur].push(line.trim());
  }
  const before = (io.memo.servicesBefore as string[] | undefined) ?? [];
  const failedBefore = new Set((io.memo.failedBefore as string[] | undefined) ?? []);
  const running = new Set(sec.services ?? []);
  if (before.length) {
    const missing = before.filter((s) => !running.has(s));
    lines.push({ name: 'Services', ok: missing.length === 0, detail: missing.length ? `Not running any more: ${missing.join(', ')}` : `${before.length} services that ran before still run` });
  }
  const newFailed = (sec.failed ?? []).filter((u) => !failedBefore.has(u));
  lines.push({ name: 'Failed units', ok: newFailed.length === 0, detail: newFailed.length ? `Newly failed: ${newFailed.join(', ')}` : 'no new failed units' });

  const remote = await runRemoteChecks(host, checks);
  lines.push(...remote.lines);
  for (const c of remote.commands) {
    const res = await ssh.exec(c.command, { timeoutMs: c.timeoutMs ?? 60_000 });
    lines.push({ name: `Command ${c.command.slice(0, 60)}`, ok: res.code === c.expectExit, detail: `exit ${res.code}, expected ${c.expectExit}` });
  }
  return { ok: lines.every((l) => l.ok), checks: lines };
}
