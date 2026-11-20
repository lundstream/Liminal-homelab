// Daily log collection (item 13), read-only and bounded in lines, bytes and time.
// Linux and Proxmox nodes: the journal at warning and above (kernel messages
// included), failed systemd units, uptime; Proxmox also failed tasks from the API.
// Windows: System and Application at Critical, Error and Warning plus configurable
// channels, and uptime. Docker: error and warning lines of container logs, restart
// counts and exit codes. Log text is untrusted data: it is only ever stored,
// reduced and shown, never executed.
import type { SshSession } from '../transport/ssh';
import type { DockerApi } from '../transport/docker-api';
import type { ProxmoxApi } from '../transport/proxmox-api';
import { emitJson, psq, runPowerShellJson } from '../transport/powershell';
import type { CollectedLogs, CollectLogsOptions, LogLine } from './types';

const enc = encodeURIComponent;
const epoch = (d: Date) => Math.floor(d.getTime() / 1000);
const clip = (s: string, n = 2000) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Applies the line and byte bounds; reports whether anything was dropped. */
export function bound(lines: LogLine[], opts: Pick<CollectLogsOptions, 'maxLines' | 'maxBytes'>): { lines: LogLine[]; truncated: boolean } {
  const out: LogLine[] = [];
  let bytes = 0;
  for (const l of lines) {
    const size = l.text.length + l.source.length + 40;
    if (out.length >= opts.maxLines || bytes + size > opts.maxBytes) return { lines: out, truncated: true };
    out.push(l);
    bytes += size;
  }
  return { lines: out, truncated: false };
}

// ---------------------------------------------------------------------------
// Linux and Proxmox nodes
// ---------------------------------------------------------------------------

export function linuxLogScript(opts: CollectLogsOptions): string {
  return `
SUDO=""; [ "$(id -u)" != 0 ] && SUDO="sudo -n"
echo "##journal"
if command -v journalctl >/dev/null 2>&1 && [ -z "$($SUDO find /var/log/journal /run/log/journal -name '*.journal' 2>/dev/null | head -n 1)" ]; then
  echo "##no-journal-files"
elif command -v journalctl >/dev/null 2>&1; then
  $SUDO journalctl --since "@${epoch(opts.since)}" --until "@${epoch(opts.until)}" -p warning -o json --no-pager -n ${Math.max(1, opts.maxLines)} 2>/dev/null || echo "##journal-failed"
else
  echo "##no-journal"
fi
echo "##failed"
systemctl list-units --state=failed --no-legend --plain 2>/dev/null | awk '{print $1}'
echo "##uptime"
cut -d' ' -f1 /proc/uptime
`;
}

const PRIORITY: Record<string, string> = { 0: 'critical', 1: 'critical', 2: 'critical', 3: 'error', 4: 'warning' };

interface JournalEntry {
  __REALTIME_TIMESTAMP?: string;
  PRIORITY?: string;
  MESSAGE?: string | number[];
  SYSLOG_IDENTIFIER?: string;
  _SYSTEMD_UNIT?: string;
  _COMM?: string;
  _TRANSPORT?: string;
}

/** Parses the script's output into lines and facts. */
export function parseLinuxLogs(stdout: string): { lines: LogLine[]; facts: CollectedLogs['facts'] } {
  const sections: Record<string, string[]> = {};
  let current = '';
  for (const raw of stdout.split('\n')) {
    const m = /^##([a-z-]+)$/.exec(raw.trim());
    if (m) {
      current = m[1];
      sections[current] ??= [];
      continue;
    }
    if (current && raw.trim()) (sections[current] ??= []).push(raw);
  }
  const lines: LogLine[] = [];
  for (const row of sections.journal ?? []) {
    let e: JournalEntry;
    try {
      e = JSON.parse(row) as JournalEntry;
    } catch {
      continue;
    }
    const message = Array.isArray(e.MESSAGE) ? Buffer.from(e.MESSAGE).toString('utf8') : String(e.MESSAGE ?? '');
    if (!message) continue;
    const source = e._TRANSPORT === 'kernel' ? 'kernel' : (e._SYSTEMD_UNIT ?? e.SYSLOG_IDENTIFIER ?? e._COMM ?? 'journal');
    const us = Number(e.__REALTIME_TIMESTAMP);
    lines.push({
      source,
      ts: Number.isFinite(us) ? new Date(Math.floor(us / 1000)).toISOString() : null,
      level: PRIORITY[e.PRIORITY ?? ''] ?? 'warning',
      text: clip(message),
    });
  }
  const failedUnits = sections.failed ?? [];
  for (const unit of failedUnits) lines.push({ source: 'systemd', ts: null, level: 'error', text: `Unit ${unit} is in the failed state` });
  const uptime = Number((sections.uptime ?? [])[0]);
  return {
    lines,
    facts: {
      journal: sections['no-journal'] ? 'not available'
        : sections['no-journal-files'] ? 'no journal files (systemd-journald is not running)'
        : sections['journal-failed'] ? 'could not be read' : 'read',
      failedUnits: failedUnits.length,
      uptimeSeconds: Number.isFinite(uptime) ? Math.round(uptime) : null,
    },
  };
}

export async function collectLinuxLogs(ssh: SshSession, opts: CollectLogsOptions): Promise<CollectedLogs> {
  const res = await ssh.exec(`sh -c ${shq(linuxLogScript(opts))}`, { timeoutMs: opts.timeoutMs, maxBytes: opts.maxBytes * 4 });
  const parsed = parseLinuxLogs(res.stdout);
  // The journal is newest-last; keep the newest when bounding.
  const b = bound(parsed.lines.reverse(), opts);
  return { lines: b.lines.reverse(), truncated: b.truncated || res.truncated, facts: parsed.facts };
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Proxmox tasks that ended with an error in the window, from every node of the cluster. */
export async function collectProxmoxTaskFailures(api: ProxmoxApi, opts: CollectLogsOptions): Promise<LogLine[]> {
  const nodes = await api.get<Array<{ node: string }>>('/nodes');
  const lines: LogLine[] = [];
  for (const { node } of nodes) {
    const tasks = await api.get<Array<{ upid: string; type: string; id?: string; user?: string; status?: string; starttime?: number }>>(
      `/nodes/${enc(node)}/tasks`, { errors: 1, since: epoch(opts.since), until: epoch(opts.until), limit: 500 },
    ).catch(() => []);
    for (const t of tasks) {
      if (!t.status || t.status === 'OK') continue;
      lines.push({
        source: `pve-task/${t.type}`,
        ts: t.starttime ? new Date(t.starttime * 1000).toISOString() : null,
        level: 'error',
        text: clip(`${t.type}${t.id ? ` ${t.id}` : ''} on ${node} by ${t.user ?? 'unknown'} failed: ${t.status}`),
      });
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

export const DEFAULT_WINDOWS_CHANNELS = [
  'Microsoft-Windows-Windows Defender/Operational',
  'Microsoft-Windows-AppLocker/EXE and DLL',
  'Microsoft-Windows-WindowsUpdateClient/Operational',
  'Microsoft-Windows-TaskScheduler/Operational',
];

export function windowsLogScript(opts: CollectLogsOptions): string {
  const channels = ['System', 'Application', ...(opts.windowsChannels ?? DEFAULT_WINDOWS_CHANNELS)];
  const perChannel = Math.max(10, Math.floor(opts.maxLines / channels.length));
  return `
$since = [DateTime]::Parse(${psq(opts.since.toISOString())}).ToUniversalTime().ToLocalTime()
$until = [DateTime]::Parse(${psq(opts.until.toISOString())}).ToUniversalTime().ToLocalTime()
$lines = New-Object System.Collections.ArrayList
$missing = New-Object System.Collections.ArrayList
foreach ($ch in @(${channels.map(psq).join(', ')})) {
  try {
    $events = Get-WinEvent -FilterHashtable @{ LogName = $ch; Level = 1, 2, 3; StartTime = $since; EndTime = $until } -MaxEvents ${perChannel} -ErrorAction Stop
    foreach ($e in $events) {
      $msg = $null; try { $msg = $e.Message } catch {}
      if (-not $msg) { $msg = "Event $($e.Id)" }
      $first = ($msg -split "\`r?\`n")[0]
      if ($first.Length -gt 2000) { $first = $first.Substring(0, 2000) }
      [void]$lines.Add([ordered]@{ source = "$ch/$($e.ProviderName)"; ts = $e.TimeCreated.ToUniversalTime().ToString('o'); level = [int]$e.Level; id = $e.Id; text = $first })
    }
  } catch {
    if ($_.Exception.Message -notmatch 'No events were found') { [void]$missing.Add("$ch") }
  }
}
$os = Get-CimInstance Win32_OperatingSystem
${emitJson('[ordered]@{ lines = $lines; missing = $missing; uptime = [int]((Get-Date) - $os.LastBootUpTime).TotalSeconds }')}
`;
}

interface WinLogs {
  lines: Array<{ source: string; ts: string; level: number; id: number; text: string }> | null;
  missing: string[] | string | null;
  uptime: number;
}

const WIN_LEVEL: Record<number, string> = { 1: 'critical', 2: 'error', 3: 'warning' };

export function parseWindowsLogs(r: WinLogs): { lines: LogLine[]; facts: CollectedLogs['facts'] } {
  const raw = Array.isArray(r.lines) ? r.lines : r.lines ? [r.lines] : [];
  const missing = Array.isArray(r.missing) ? r.missing : r.missing ? [r.missing] : [];
  const lines = raw
    .map((l) => ({ source: l.source, ts: l.ts ?? null, level: WIN_LEVEL[l.level] ?? 'warning', text: clip(`[${l.id}] ${l.text}`) }))
    .sort((a, b) => (a.ts ?? '').localeCompare(b.ts ?? ''));
  return { lines, facts: { uptimeSeconds: r.uptime ?? null, channelsNotReadable: missing.join(', ') || null } };
}

export async function collectWindowsLogs(ssh: SshSession, opts: CollectLogsOptions): Promise<CollectedLogs> {
  const r = await runPowerShellJson<WinLogs>(ssh, windowsLogScript(opts), { timeoutMs: opts.timeoutMs, maxBytes: opts.maxBytes * 4, label: 'Windows event logs' });
  const parsed = parseWindowsLogs(r);
  const b = bound(parsed.lines.reverse(), opts);
  return { lines: b.lines.reverse(), truncated: b.truncated, facts: parsed.facts };
}

// ---------------------------------------------------------------------------
// Docker
// ---------------------------------------------------------------------------

const PROBLEM = /\b(err(or)?s?|warn(ing)?s?|fatal|panic(ked)?|crit(ical)?|exception|fail(ed|ure|s)?|denied|refused|timed? ?out|traceback|oom|killed)\b/i;

/** Splits Docker's multiplexed log stream (8-byte frame headers) into text. */
export function demuxDockerLogs(buf: Buffer): string {
  // A TTY container sends plain text; frames start with 0, 1 or 2 followed by three zero bytes.
  if (!(buf.length >= 8 && buf[0] <= 2 && buf[1] === 0 && buf[2] === 0 && buf[3] === 0)) return buf.toString('utf8');
  const parts: Buffer[] = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const size = buf.readUInt32BE(i + 4);
    parts.push(buf.subarray(i + 8, Math.min(buf.length, i + 8 + size)));
    i += 8 + size;
  }
  return Buffer.concat(parts).toString('utf8');
}

/** "2026-11-20T10:00:00.123456789Z message" lines into log lines; only warning and error lines are kept. */
export function parseContainerLog(name: string, text: string): LogLine[] {
  const out: LogLine[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (!line) continue;
    const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s(.*)$/.exec(line);
    const msg = m ? m[2] : line;
    if (!PROBLEM.test(msg)) continue;
    out.push({
      source: `container/${name}`,
      ts: m ? new Date(m[1].replace(/(\.\d{3})\d+Z$/, '$1Z')).toISOString() : null,
      level: /\b(err(or)?s?|fatal|panic|crit(ical)?|exception|traceback|oom)\b/i.test(msg) ? 'error' : 'warning',
      text: clip(msg),
    });
  }
  return out;
}

export async function collectDockerLogs(docker: DockerApi, opts: CollectLogsOptions): Promise<CollectedLogs> {
  await docker.connect();
  const containers = await docker.json<Array<{ Id: string; Names: string[]; State: string }>>('GET', '/containers/json?all=1');
  const lines: LogLine[] = [];
  let restarting = 0;
  let exited = 0;
  const perContainer = Math.max(20, Math.floor(opts.maxLines / Math.max(1, containers.length)) * 4);
  for (const c of containers) {
    const name = (c.Names[0] ?? c.Id.slice(0, 12)).replace(/^\//, '');
    const info = await docker.json<{ RestartCount?: number; State?: { ExitCode?: number; Status?: string; FinishedAt?: string } }>('GET', `/containers/${enc(c.Id)}/json`);
    if (info.RestartCount) {
      restarting++;
      lines.push({ source: `container/${name}`, ts: null, level: 'warning', text: `Container restarted ${info.RestartCount} times` });
    }
    if (info.State?.Status === 'exited' && info.State.ExitCode) {
      exited++;
      lines.push({ source: `container/${name}`, ts: info.State.FinishedAt ?? null, level: 'error', text: `Container exited with code ${info.State.ExitCode}` });
    }
    const res = await docker.raw('GET', `/containers/${enc(c.Id)}/logs?stdout=1&stderr=1&timestamps=1&since=${epoch(opts.since)}&until=${epoch(opts.until)}&tail=${perContainer}`, undefined, { timeoutMs: opts.timeoutMs });
    if (res.status >= 400) continue;
    lines.push(...parseContainerLog(name, demuxDockerLogs(res.body)));
  }
  lines.sort((a, b) => (a.ts ?? '').localeCompare(b.ts ?? ''));
  const b = bound(lines.reverse(), opts);
  return { lines: b.lines.reverse(), truncated: b.truncated, facts: { containers: containers.length, restarting, exitedWithError: exited } };
}
