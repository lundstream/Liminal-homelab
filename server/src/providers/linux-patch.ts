// Patching Linux over SSH. Long work runs detached on the target so it survives
// the SSH session and a restart of the app: as a transient systemd unit where systemd
// runs, otherwise under setsid. Either way its output goes to output.log in the job's
// root-only folder, never to the journal (D-163: a script's output, secrets it printed
// included, stayed in the target's persistent journal). The exit code always lands in
// /var/lib/liminal-jobs/<key>/rc; the app polls it.
import type { SshSession } from '../transport/ssh';
import { shq } from '../transport/ssh';
import type { ApplyResult, CheckLine, HealthCheckDef, HealthResult, JobIO, ProbeResult } from './types';
import { parseKv } from './common';
import { runRemoteChecks } from './health';
import { BRAND } from '../brand';

export const JOB_ROOT = '/var/lib/liminal-jobs';
export const SUDO = 'SUDO=""; [ "$(id -u)" != 0 ] && SUDO="sudo -n"';

export const jobKey = (jobId: string, step: string) => `${jobId.replace(/-/g, '').slice(0, 16)}-${step}`;

/** At most this much output is read per poll. */
const MAX_CHUNK = 65_536;
/** Output past this many bytes stays on the target instead of in the job log. */
const MAX_LOGGED = 2 * 1024 * 1024;
/** Lines anywhere in the output that sum a run up: apt's "N upgraded, ...", dnf's sections and "Complete!". */
const SUMMARY_RE = '^[0-9]+ upgraded|^(Upgraded|Installed|Removed):|^Complete!';

export interface DetachedStatus {
  state: 'not_started' | 'running' | 'done';
  rc: number | null;
  /** Bytes of output so far. */
  size: number;
  /** Summary lines from the whole output (apt prints its count first, so a tail misses it). */
  summary: string[];
  /** The last 3000 bytes of output, for error messages. */
  tail: string;
  /** Output from the requested byte offset, at most MAX_CHUNK bytes. */
  chunk: Buffer;
}

/** Parses the poll answer; tail and chunk travel base64-encoded, so their bytes and offsets are exact. */
export function parseDetachedPoll(stdout: string): DetachedStatus {
  const sec: Record<string, string[]> = {};
  let cur = '';
  for (const line of stdout.split('\n')) {
    const m = /^##(\w+)$/.exec(line);
    if (m) {
      cur = m[1];
      sec[cur] = [];
    } else if (cur) sec[cur].push(line);
  }
  const text = (k: string) => (sec[k] ?? []).join('\n').trim();
  const b64 = (k: string) => Buffer.from((sec[k] ?? []).join('').trim(), 'base64');
  const rcText = text('rc');
  return {
    state: (text('state') || 'not_started') as DetachedStatus['state'],
    rc: rcText ? Number(rcText) : null,
    size: Number(text('size')) || 0,
    summary: (sec.summary ?? []).map((l) => l.trim()).filter(Boolean),
    tail: b64('tail64').toString('utf8'),
    chunk: b64('chunk64'),
  };
}

/** A line that progress output rewrote with carriage returns, reduced to what it finally showed. */
export function cleanProgress(line: string): string {
  if (!line.includes('\r')) return line.trimEnd();
  const parts = line.split('\r').filter((p) => p.trim());
  return (parts.at(-1) ?? '').trimEnd();
}

/**
 * The complete lines in a chunk of output, and how many bytes they took. A line cut
 * at the chunk's end waits for the next poll, unless the run is over (or one line
 * fills the whole chunk).
 */
export function consumeChunk(chunk: Buffer, final: boolean): { lines: string[]; bytes: number } {
  const lastNl = chunk.lastIndexOf(0x0a);
  const bytes = final || (lastNl < 0 && chunk.length >= MAX_CHUNK) ? chunk.length : lastNl + 1;
  const text = chunk.subarray(0, bytes).toString('utf8');
  const lines = text.split('\n').map(cleanProgress).filter((l) => l.trim());
  return { lines, bytes };
}

/**
 * The lines that say why a package manager failed: apt's "E:" and dnf's "Error:" lines
 * when there are any (item 16.3: "Reading package lists..." pushed the reason out of
 * the summary), otherwise the last five lines.
 */
export function failureLines(tail: string): string {
  const lines = tail.split('\n').map(cleanProgress).filter((l) => l.trim());
  const errors = lines.filter((l) => /^(E|Error|Err):?\s/.test(l.trim()) || /^No match for argument/.test(l.trim()));
  return (errors.length ? errors.slice(-3) : lines.slice(-5)).join(' | ');
}

/** A file written into the job's folder before the command starts (only root can read it). */
export interface DetachedFile {
  name: string;
  content: string;
}

/**
 * Starts `command` detached unless this key already started (idempotent on resume).
 * `files` are written first, each through stdin into the job folder (mode 700), so their
 * content never appears on a command line (item 16.2: secret parameters).
 */
export async function startDetached(ssh: SshSession, key: string, command: string, files: DetachedFile[] = []): Promise<void> {
  const dir = `${JOB_ROOT}/${key}`;
  for (const f of files) {
    if (!/^[a-z][a-z0-9._-]*$/.test(f.name)) throw new Error(`Bad job file name ${f.name}`);
    const write = `${SUDO}\n$SUDO mkdir -p ${dir}\n$SUDO chmod 700 ${dir}\nif [ -f ${dir}/started ]; then exit 0; fi\n$SUDO sh -c ${shq(`umask 077; cat > ${dir}/${f.name}`)}`;
    const r = await ssh.exec(`sh -c ${shq(write)}`, { stdin: f.content, timeoutMs: 60_000 });
    if (r.code !== 0) throw new Error(`Could not write the job's files on the target: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
  }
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
$SUDO chmod 700 ${dir}
if [ -f ${dir}/started ]; then echo already=1; exit 0; fi
$SUDO tee ${dir}/run.sh >/dev/null
$SUDO chmod 700 ${dir}/run.sh
$SUDO touch ${dir}/started
if [ -d /run/systemd/system ] && command -v systemd-run >/dev/null 2>&1; then
  $SUDO systemd-run --unit=liminal-${key} --description=${shq(`${BRAND.shortName} job ${key}`)} --collect --quiet /bin/sh -c ${shq(`exec /bin/sh ${dir}/run.sh > ${dir}/output.log 2>&1 < /dev/null`)}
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

/**
 * Reads the run's state and its output from a byte offset. Output is the log file in the
 * job folder; for a run started by a version before D-163 under systemd, the unit's journal
 * copied to a file, so offsets are stable.
 */
export async function pollDetached(ssh: SshSession, key: string, offset = 0): Promise<DetachedStatus> {
  const dir = `${JOB_ROOT}/${key}`;
  // The job folder is root's alone (mode 700, item 16.2: it may hold a script's output), so it is read as root.
  const res = await ssh.exec(`sh -c ${shq(`${SUDO}\n$SUDO sh -c ${shq(`
${SUDO}
if [ ! -f ${dir}/started ]; then echo "##state"; echo not_started; exit 0; fi
echo "##state"; if [ -f ${dir}/rc ]; then echo done; else echo running; fi
echo "##rc"; cat ${dir}/rc 2>/dev/null
out=${dir}/output.log
if [ ! -f "$out" ]; then out=${dir}/journal.log; $SUDO sh -c "journalctl -u liminal-${key} -o cat --no-pager > $out 2>/dev/null"; fi
echo "##size"; wc -c < "$out" 2>/dev/null || echo 0
echo "##summary"; grep -E '${SUMMARY_RE}' "$out" 2>/dev/null | tail -n 5
echo "##tail64"; tail -c 3000 "$out" 2>/dev/null | base64 | tr -d '\\n'; echo
echo "##chunk64"; tail -c +${Math.max(0, Math.floor(offset)) + 1} "$out" 2>/dev/null | head -c ${MAX_CHUNK} | base64 | tr -d '\\n'; echo
`)}`)}`, { timeoutMs: 60_000, maxBytes: 256 * 1024 });
  return parseDetachedPoll(res.stdout);
}

/** Writes lines to the job log in batches that fit one log entry. */
async function logLines(io: JobIO, lines: string[]) {
  let batch: string[] = [];
  let size = 0;
  for (const l of lines) {
    if (batch.length && (batch.length >= 200 || size + l.length > 15_000)) {
      await io.log(batch.join('\n'));
      batch = [];
      size = 0;
    }
    batch.push(l);
    size += l.length + 1;
  }
  if (batch.length) await io.log(batch.join('\n'));
}

/**
 * Runs a command detached and waits for it, resuming after a restart of the app.
 * Every line of output reaches the job log once, in order, while it runs (item 19:
 * a tail-based poll stopped logging once the output passed 30 KB).
 */
export async function runDetached(ssh: () => Promise<SshSession>, io: JobIO, key: string, command: string, opts: { timeoutMs: number; pollMs?: number; files?: DetachedFile[] }): Promise<{ rc: number; tail: string; summary: string[] }> {
  const memoKey = `detached:${key}`;
  const offsetKey = `detachedOffset:${key}`;
  if (!io.memo[memoKey]) {
    const s = await ssh();
    try {
      await startDetached(s, key, command, opts.files ?? []);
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
  // Where the log has got to; kept in the memo so a restarted app neither repeats nor skips lines.
  let offset = Number(io.memo[offsetKey] ?? 0);
  for (;;) {
    let st: DetachedStatus | null = null;
    try {
      const s = await ssh();
      try {
        st = await pollDetached(s, key, offset);
      } finally {
        s.close();
      }
    } catch (err) {
      await io.log(`Poll failed (will retry): ${(err as Error).message}`);
    }
    if (st) {
      if (st.state === 'not_started') throw new Error('The job is not on the target any more (was the machine reset?)');
      if (offset >= MAX_LOGGED) {
        offset = Math.max(offset, st.size);
      } else if (st.chunk.length) {
        const final = st.state === 'done' && offset + st.chunk.length >= st.size;
        const { lines, bytes } = consumeChunk(st.chunk, final);
        await logLines(io, lines);
        offset += bytes;
        if (offset >= MAX_LOGGED) {
          await io.log(`The output passed ${MAX_LOGGED / 1024 / 1024} MB; the rest stays on the target in ${JOB_ROOT}/${key}`);
          offset = Math.max(offset, st.size);
        }
      }
      io.memo[offsetKey] = offset;
      await io.saveMemo();
      if (st.state === 'done') {
        // Read whatever output is left before returning, without waiting between reads.
        if (offset < st.size && st.chunk.length) continue;
        return { rc: st.rc ?? -1, tail: st.tail, summary: st.summary };
      }
    }
    const running = io.now().getTime() - started;
    if (running > opts.timeoutMs) throw new Error(`Timed out after ${Math.round(opts.timeoutMs / 60_000)} minutes`);
    // Close to the start the owner is watching the job page: every 3 seconds, then every 10 (item 21).
    await io.sleep(opts.pollMs ?? (running < 120_000 ? 3000 : 10_000));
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
  const { rc, tail, summary } = await runDetached(ssh, io, key, cmd, { timeoutMs: 3 * 3600_000 });
  if (rc !== 0) throw new Error(`The package manager exited with ${rc}: ${failureLines(tail)}`);
  const s = await ssh();
  try {
    const r = await s.exec(`sh -c ${shq(REBOOT_CHECK)}`, { timeoutMs: 120_000 });
    const rebootRequired = parseKv(r.stdout).reboot === 'yes';
    const text = summary.join('\n');
    const changed = /\b(\d+) upgraded|Upgraded:|Installed:/.test(text) && !/^0 upgraded, 0 newly installed/m.test(text);
    return { changed, rebootRequired, summary: summary.filter((l) => /upgraded|Complete!/.test(l)).pop() ?? 'done' };
  } finally {
    s.close();
  }
}

/**
 * Lists running package-manager processes, one per line as "<pid> <command line>". pgrep -x
 * matches the 15-character process name, and on Debian the unattended-upgrades service keeps
 * `unattended-upgrade-shutdown --wait-for-signal` running all the time under the same name
 * as a real run ("unattended-upgr"). That helper holds no lock and only acts at shutdown, so
 * it is left out; a real `unattended-upgrade` run still counts (D-156: found on the lab host,
 * where every preflight and patch job on a stock Debian VM stopped on it).
 */
export const PACKAGE_PROCESSES = `pgrep -x -a 'apt-get|apt|dpkg|unattended-upgr|dnf|yum' 2>/dev/null | grep -v 'unattended-upgrade-shutdown' | cut -c1-120`;

/**
 * The services the health check holds a machine to: running services whose unit is enabled
 * (started by the machine itself: nginx, docker, ssh, a database). Per-login managers
 * (user@1000.service), services that start on demand and stop when idle
 * (systemd-hostnamed.service) and timer runs (apt-daily.service) are static and left out; a
 * crash of any unit still shows under "Failed units". D-165: on the lab, a rollback was
 * reported "still not healthy" because the lab admin's login session and hostnamed had been
 * running at the preflight; in a patch job the same would roll back a good update whenever
 * someone logged out during it. The same idea as Windows, which compares automatic services.
 */
export const ENABLED_RUNNING_SERVICES = `systemctl list-units --type=service --state=running --no-legend --plain 2>/dev/null | awk '{print $1}' | while read -r u; do case "$(systemctl is-enabled "$u" 2>/dev/null)" in enabled|enabled-runtime|generated|alias) echo "$u" ;; esac; done`;

export async function linuxPreflight(ssh: SshSession, io: JobIO): Promise<CheckLine[]> {
  const res = await ssh.exec(`sh -c ${shq(`
${SUDO}
echo "##df"; df -Pk / /var /boot 2>/dev/null | awk 'NR>1 {print $6"="$4}'
echo "##pm"; if command -v apt-get >/dev/null 2>&1; then echo apt; elif command -v dnf >/dev/null 2>&1; then echo dnf; else echo none; fi
echo "##busy"; ${PACKAGE_PROCESSES} | head -n 3
echo "##sudo"; if [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; then echo ok; else echo no; fi
echo "##services"; ${ENABLED_RUNNING_SERVICES}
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
    lines.push({ name: 'Services', ok: missing.length === 0, detail: missing.length ? `Not running any more: ${missing.join(', ')}` : `${before.length} enabled services that ran before still run` });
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
