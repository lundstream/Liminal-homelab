// Item 13a: parsing what the targets return, and the bounds on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bound, demuxDockerLogs, linuxLogScript, parseContainerLog, parseLinuxLogs, parseWindowsLogs, windowsLogScript } from './logs';

const opts = { since: new Date('2026-11-19T05:00:00Z'), until: new Date('2026-11-20T05:00:00Z'), maxLines: 1000, maxBytes: 1_000_000, timeoutMs: 60_000 };

test('the Linux script reads the journal at warning and above for the window, read-only', () => {
  const s = linuxLogScript(opts);
  assert.match(s, /journalctl --since "@1795064400" --until "@1795150800" -p warning -o json --no-pager -n 1000/);
  assert.match(s, /systemctl list-units --state=failed/);
  assert.equal(/\b(rm|truncate|vacuum|rotate|restart)\b/.test(s), false);
});

test('journal JSON, failed units and uptime are parsed; byte-array messages decoded', () => {
  const out = [
    '##journal',
    JSON.stringify({ __REALTIME_TIMESTAMP: '1763600000000000', PRIORITY: '4', _SYSTEMD_UNIT: 'smartd.service', MESSAGE: 'Device: /dev/sda, 8 Currently unreadable (pending) sectors' }),
    JSON.stringify({ __REALTIME_TIMESTAMP: '1763600100000000', PRIORITY: '3', _TRANSPORT: 'kernel', MESSAGE: [73, 47, 79, 32, 101, 114, 114, 111, 114] }),
    JSON.stringify({ __REALTIME_TIMESTAMP: '1763600200000000', PRIORITY: '2', SYSLOG_IDENTIFIER: 'sudo', MESSAGE: 'critical thing' }),
    'not json',
    '##failed',
    'nginx.service',
    '##uptime',
    '7200.55',
  ].join('\n');
  const r = parseLinuxLogs(out);
  assert.deepEqual(r.lines.map((l) => `${l.source}|${l.level}|${l.text}`), [
    'smartd.service|warning|Device: /dev/sda, 8 Currently unreadable (pending) sectors',
    'kernel|error|I/O error',
    'sudo|critical|critical thing',
    'systemd|error|Unit nginx.service is in the failed state',
  ]);
  assert.equal(r.lines[0].ts, new Date(1763600000000).toISOString());
  assert.deepEqual(r.facts, { journal: 'read', failedUnits: 1, uptimeSeconds: 7201 });
  assert.equal(parseLinuxLogs('##journal\n##no-journal\n##failed\n##uptime\n12').facts.journal, 'not available');
});

test('the Windows script reads System, Application and the extra channels at levels 1 to 3', () => {
  const s = windowsLogScript({ ...opts, windowsChannels: ["Microsoft-Windows-Windows Defender/Operational", "O'Brien/Custom"] });
  assert.match(s, /'System', 'Application', 'Microsoft-Windows-Windows Defender\/Operational', 'O''Brien\/Custom'/);
  assert.match(s, /Level = 1, 2, 3/);
  const r = parseWindowsLogs({ lines: [{ source: 'System/Time-Service', ts: '2026-11-19T10:00:00Z', level: 3, id: 36, text: 'Not synchronized' }], missing: 'Microsoft-Windows-AppLocker/EXE and DLL', uptime: 3600 });
  assert.deepEqual(r.lines, [{ source: 'System/Time-Service', ts: '2026-11-19T10:00:00Z', level: 'warning', text: '[36] Not synchronized' }]);
  assert.deepEqual(r.facts, { uptimeSeconds: 3600, channelsNotReadable: 'Microsoft-Windows-AppLocker/EXE and DLL' });
});

test('Docker logs: multiplexed frames are split, only warning and error lines kept', () => {
  const frame = (stream: number, s: string) => {
    const payload = Buffer.from(s);
    const h = Buffer.alloc(8);
    h[0] = stream;
    h.writeUInt32BE(payload.length, 4);
    return Buffer.concat([h, payload]);
  };
  const buf = Buffer.concat([
    frame(1, '2026-11-19T10:00:00.123456789Z GET / 200\n'),
    frame(2, '2026-11-19T10:00:01.000000001Z [error] upstream timed out\n'),
    frame(1, '2026-11-19T10:00:02.5Z WARNING: disk almost full\n'),
  ]);
  const text = demuxDockerLogs(buf);
  assert.equal(text.split('\n').filter(Boolean).length, 3);
  const lines = parseContainerLog('nginx', text);
  assert.deepEqual(lines.map((l) => `${l.level}|${l.text}`), ['error|[error] upstream timed out', 'warning|WARNING: disk almost full']);
  assert.equal(lines[0].ts, '2026-11-19T10:00:01.000Z');
  assert.equal(demuxDockerLogs(Buffer.from('plain tty output error\n')), 'plain tty output error\n');
});

test('collection is bounded in lines and bytes', () => {
  const lines = Array.from({ length: 50 }, (_, i) => ({ source: 's', ts: null, level: 'warning', text: `line ${i}` }));
  assert.equal(bound(lines, { maxLines: 10, maxBytes: 1e6 }).lines.length, 10);
  assert.equal(bound(lines, { maxLines: 10, maxBytes: 1e6 }).truncated, true);
  assert.ok(bound(lines, { maxLines: 1000, maxBytes: 300 }).lines.length < 10);
  assert.equal(bound(lines, { maxLines: 1000, maxBytes: 1e6 }).truncated, false);
});
