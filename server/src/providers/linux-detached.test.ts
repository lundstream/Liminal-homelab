// The detached package run on a Linux target (D-076), against a scripted SSH
// session that behaves like the remote shell: output grows between polls and the
// poll answers with byte offsets (item 19: a real dist-upgrade showed that the
// log froze after 30 KB, lost apt's "N upgraded" line and smeared dpkg progress).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { ExecResult, SshSession } from '../transport/ssh';
import type { JobIO } from './types';
import { cleanProgress, consumeChunk, linuxApply, parseDetachedPoll, runDetached, startDetached } from './linux-patch';

const ok = (stdout: string): ExecResult => ({ code: 0, signal: null, stdout, stderr: '', truncated: false });

/** A target whose detached job writes `growth[i]` before poll i and finishes after the last. */
function scriptedTarget(growth: string[], rc = 0) {
  let output = Buffer.alloc(0);
  let polls = 0;
  let started = false;
  const commands: string[] = [];
  const session = (): SshSession => ({
    hostKey: 'SHA256:test',
    async exec(command: string) {
      commands.push(command);
      if (command.includes('reboot=')) return ok('reboot=no\n');
      if (command.includes('run.sh') && command.includes('tee')) {
        if (started) return ok('already=1\n');
        started = true;
        return ok('mode=setsid\n');
      }
      const m = /tail -c \+(\d+)/.exec(command);
      if (!m) throw new Error(`unexpected command: ${command.slice(0, 80)}`);
      if (!started) return ok('##state\nnot_started\n');
      if (polls < growth.length) output = Buffer.concat([output, Buffer.from(growth[polls], 'utf8')]);
      polls++;
      const done = polls >= growth.length;
      const from = Number(m[1]) - 1;
      const max = Number(/head -c (\d+)/.exec(command)?.[1] ?? 65536);
      const text = output.toString('utf8');
      const summary = text.split('\n').filter((l) => /^\d+ upgraded|^(Upgraded|Installed|Removed):|^Complete!/.test(l)).slice(-5);
      return ok([
        '##state', done ? 'done' : 'running',
        '##rc', done ? String(rc) : '',
        '##size', String(output.length),
        '##summary', ...summary,
        '##tail64', output.subarray(Math.max(0, output.length - 3000)).toString('base64'),
        '##chunk64', output.subarray(from, from + max).toString('base64'),
        '',
      ].join('\n'));
    },
    async readFile() { return Buffer.alloc(0); },
    async writeFile() {},
    async openUnixSocket() { throw new Error('no'); },
    async execStream() { throw new Error('no'); },
    close() {},
  });
  return { session: async () => session(), commands };
}

function jobIO(memo: Record<string, unknown> = {}) {
  const logs: string[] = [];
  const io: JobIO = {
    jobId: crypto.randomUUID(), dryRun: false, attempt: 1, params: {}, memo,
    saveMemo: async () => undefined, log: async (l) => void logs.push(l), now: () => new Date(), sleep: async () => undefined,
  };
  return { io, logs };
}

/** apt output of a large upgrade: the summary line comes first, then hundreds of package lines. */
function bigUpgrade(packages: number): string[] {
  const head = 'Reading package lists...\nBuilding dependency tree...\nCalculating upgrade...\n' +
    `${packages} upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n`;
  const lines: string[] = [];
  for (let i = 0; i < packages; i++) {
    lines.push(`Preparing to unpack .../package-number-${i}_1.2.3-4+deb13u1_amd64.deb ...`);
    lines.push(`Unpacking package-number-${i} (1.2.3-4+deb13u1) over (1.2.3-4) ...`);
    lines.push(`Setting up package-number-${i} (1.2.3-4+deb13u1) ...`);
  }
  // Three polls' worth of growth, cut mid-line on purpose.
  const body = lines.join('\n') + '\n';
  const cut1 = Math.floor(body.length / 3) + 7;
  const cut2 = Math.floor((body.length * 2) / 3) + 3;
  return [head + body.slice(0, cut1), body.slice(cut1, cut2), body.slice(cut2)];
}

test('every line of a large upgrade reaches the job log, in order, once', async () => {
  const growth = bigUpgrade(400);
  assert.ok(growth.join('').length > 60_000, 'the output is well past the old 30 KB window');
  const t = scriptedTarget(growth);
  const { io, logs } = jobIO();
  const res = await runDetached(t.session, io, 'k1-apply', 'apt-get dist-upgrade', { timeoutMs: 60_000 });
  assert.equal(res.rc, 0);
  const logged = logs.join('\n').split('\n').filter((l) => /package-number-\d+/.test(l));
  assert.equal(logged.length, 1200, 'three lines per package, none lost, none repeated');
  assert.match(logged[0], /package-number-0_/);
  assert.match(logged.at(-1)!, /Setting up package-number-399 /);
  assert.deepEqual(res.summary, ['400 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.']);
});

test('linuxApply reads "N upgraded" from the whole output, not from its last 30 KB', async () => {
  const t = scriptedTarget(bigUpgrade(400));
  const { io, logs } = jobIO();
  const res = await linuxApply(t.session, io, 'apt');
  assert.equal(res.changed, true);
  assert.match(res.summary, /^400 upgraded/);
  assert.ok(!logs.some((l) => /Nothing was installed/.test(l)));
});

test('a failed run names the last lines of its output', async () => {
  const t = scriptedTarget(['Reading package lists...\nE: Could not get lock /var/lib/dpkg/lock-frontend\n'], 100);
  const { io } = jobIO();
  await assert.rejects(linuxApply(t.session, io, 'apt'), /exited with 100: .*Could not get lock/);
});

test('dpkg progress written with carriage returns becomes its last state', () => {
  assert.equal(cleanProgress('(Reading database ... 5%\r(Reading database ... 50%\r(Reading database ... 7150 files and directories currently installed.)'),
    '(Reading database ... 7150 files and directories currently installed.)');
  assert.equal(cleanProgress('plain line'), 'plain line');
  assert.equal(cleanProgress('Progress: [ 40%]\r'), 'Progress: [ 40%]');
});

test('a chunk is consumed up to its last complete line until the run is over', () => {
  const partial = consumeChunk(Buffer.from('one\ntwo\nthr'), false);
  assert.deepEqual(partial.lines, ['one', 'two']);
  assert.equal(partial.bytes, 8);
  const final = consumeChunk(Buffer.from('thr'), true);
  assert.deepEqual(final.lines, ['thr']);
  assert.equal(final.bytes, 3);
  // Multi-byte text keeps byte offsets right.
  const swedish = consumeChunk(Buffer.from('Hämtar 1\nÅterställer'), false);
  assert.deepEqual(swedish.lines, ['Hämtar 1']);
  assert.equal(swedish.bytes, Buffer.byteLength('Hämtar 1\n'));
});

test('after a restart the run resumes at its saved offset without repeating lines', async () => {
  const growth = bigUpgrade(60);
  const t = scriptedTarget(growth);
  const first = jobIO();
  // The first app instance sees the first poll, then "restarts".
  let polls = 0;
  first.io.sleep = async () => {
    polls++;
    if (polls === 1) throw new Error('app restarted');
  };
  await assert.rejects(runDetached(t.session, first.io, 'k2-apply', 'apt-get dist-upgrade', { timeoutMs: 60_000 }), /restarted/);
  const second = jobIO(first.io.memo);
  await runDetached(t.session, second.io, 'k2-apply', 'apt-get dist-upgrade', { timeoutMs: 60_000 });
  const all = [...first.logs, ...second.logs].join('\n').split('\n').filter((l) => /package-number-\d+/.test(l));
  assert.equal(all.length, 180);
  assert.equal(new Set(all).size, 180, 'no line logged twice');
});

test('the poll answer is parsed, with base64 sections decoded byte for byte', () => {
  const chunk = Buffer.from('a\r\nb ##chunk64\n');
  const p = parseDetachedPoll(['##state', 'running', '##rc', '', '##size', '42', '##summary', '3 upgraded, 0 newly installed', '##tail64', Buffer.from('end').toString('base64'), '##chunk64', chunk.toString('base64'), ''].join('\n'));
  assert.equal(p.state, 'running');
  assert.equal(p.rc, null);
  assert.equal(p.size, 42);
  assert.deepEqual(p.summary, ['3 upgraded, 0 newly installed']);
  assert.equal(p.tail, 'end');
  assert.ok(p.chunk.equals(chunk));
});

test('under systemd too, the output goes to the root-only job folder, never to the journal (D-163)', async () => {
  // Found on the lab: scenario D's script printed its secret, and under systemd that line
  // stayed in the target's persistent journal.
  const commands: string[] = [];
  const session = { hostKey: 'SHA256:test', async exec(command: string) { commands.push(command); return ok('mode=systemd\n'); }, close() {} } as unknown as SshSession;
  await startDetached(session, 'abc123-run', 'echo token: secret-value');
  const script = commands.at(-1)!.replace(/'\\''/g, "'");
  const unitLine = script.split('\n').find((l) => l.includes('systemd-run --unit'))!;
  assert.ok(unitLine, 'there is a systemd branch');
  assert.ok(unitLine.includes('/bin/sh /var/lib/liminal-jobs/abc123-run/run.sh > /var/lib/liminal-jobs/abc123-run/output.log 2>&1 < /dev/null'), unitLine);
  const setsidLine = script.split('\n').find((l) => l.includes('setsid'))!;
  assert.match(setsidLine, /> \/var\/lib\/liminal-jobs\/abc123-run\/output\.log 2>&1/);
});
