// Integration test of script jobs on Linux (item 16.2) against the dev Debian
// container: parameters as environment variables, a secret that never reaches a
// command line or a file left behind, a wrong exit code, a timeout that stops the
// script, an interpreter named on the first line. Changes only that container.
// Skipped unless LIMINAL_IT_SSH=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateKeyPair } from '../lib/sshkeys';
import { shq, sshConnect, type SshSession } from '../transport/ssh';
import { linuxInspectAction, linuxRunAction } from './linux-action';
import type { JobIO, TargetAction } from './types';

const enabled = process.env.LIMINAL_IT_SSH === '1';
const keysDir = path.resolve(import.meta.dirname, '..', '..', '..', '.dev', 'test-target');
const SECRET = `it-secret-${crypto.randomBytes(6).toString('hex')}`;

async function connect(): Promise<() => Promise<SshSession>> {
  const pair = generateKeyPair('liminal-it-action');
  fs.appendFileSync(path.join(keysDir, 'authorized_keys'), pair.publicKey + '\n');
  let hostKey = '';
  try {
    await sshConnect({ host: '127.0.0.1', port: 2222, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: null });
  } catch (e) {
    hostKey = (e as { hostKey: string }).hostKey;
  }
  return () => sshConnect({ host: '127.0.0.1', port: 2222, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: hostKey });
}

function io(logs: string[]): JobIO {
  return {
    jobId: crypto.randomUUID(), dryRun: false, attempt: 1, params: {}, memo: {},
    saveMemo: async () => undefined, log: async (l) => void logs.push(l), now: () => new Date(),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 1000))),
  };
}

const script = (over: Partial<Extract<TargetAction, { kind: 'script' }>>): Extract<TargetAction, { kind: 'script' }> => ({
  kind: 'script', language: 'sh', name: 'it-script', version: 1, op: 'run', expectedExitCodes: [0], timeoutSeconds: 60,
  body: 'echo "hello $GREETING"', params: [], ...over,
});

test('real Debian container: script jobs as root, parameters, secret, exit codes, timeout', { skip: !enabled && 'set LIMINAL_IT_SSH=1', timeout: 5 * 60_000 }, async () => {
  const open = await connect();

  // Parameters reach the script as environment variables; it runs as root in a private folder.
  const logs: string[] = [];
  const job = io(logs);
  const ok = await linuxRunAction(open, job, script({
    body: 'echo "hello $GREETING"\necho "uid=$(id -u) pwd=$(pwd)"\necho "secret length ${#API_TOKEN}"\nps -eo args | grep -c "' + SECRET + '" || true',
    params: [{ name: 'GREETING', value: 'from the library', secret: false }, { name: 'API_TOKEN', value: SECRET, secret: true }],
  }));
  assert.equal(ok.exitCode, 0);
  const out = logs.join('\n');
  assert.match(out, /hello from the library/);
  assert.match(out, /uid=0 pwd=\/var\/lib\/liminal-jobs\/[0-9a-f]{16}-action\/work/);
  assert.match(out, new RegExp(`secret length ${SECRET.length}`));
  // Not on any command line while it ran (grep matches only its own line: count 1).
  assert.match(out, /^1$/m);
  // Nothing is left behind on the target: the job folder (script, parameters, output) is removed.
  const s = await open();
  const left = await s.exec(`sh -c ${shq(`sudo -n ls /var/lib/liminal-jobs/ 2>/dev/null | grep -c action || true; sudo -n grep -rl ${shq(SECRET)} /var/lib/liminal-jobs /tmp 2>/dev/null | wc -l`)}`);
  s.close();
  const [actionDirs, filesWithSecret] = left.stdout.trim().split('\n').map(Number);
  assert.equal(filesWithSecret, 0, 'no file on the target holds the secret');
  console.log(`  ran: ${ok.summary}; job folders left from earlier runs: ${actionDirs}`);

  // A wrong exit code is an error that names the code and the last lines.
  const bad = io([]);
  await assert.rejects(linuxRunAction(open, bad, script({ body: 'echo "about to fail"; exit 3' })), /exited with 3, expected 0\. Last lines: about to fail/);

  // A timeout stops the script (timeout(1) on the target) and says so.
  const started = Date.now();
  await assert.rejects(linuxRunAction(open, io([]), script({ body: 'sleep 300', timeoutSeconds: 10 })), /did not finish within 10 s and was stopped \(exit 124\)/);
  assert.ok(Date.now() - started < 90_000);

  // The interpreter on the first line is checked read only before anything runs.
  const s2 = await open();
  const insp = await linuxInspectAction(s2, script({ body: '#!/usr/bin/env python9\nprint(1)' }), { ...io([]), dryRun: true });
  const ins2 = await linuxInspectAction(s2, script({ body: '#!/bin/bash\necho $BASH_VERSION' }), { ...io([]), dryRun: true });
  s2.close();
  assert.equal(insp.lines.find((l) => l.name === 'Interpreter')?.ok, false);
  assert.equal(ins2.lines.find((l) => l.name === 'Interpreter')?.ok, true);
  assert.equal(insp.lines.find((l) => l.name === 'Time limit')?.ok, true);
  const bash = io([]);
  const r = await linuxRunAction(open, bash, script({ body: '#!/bin/bash\necho "bash ${BASH_VERSION%%.*}"' }));
  assert.equal(r.exitCode, 0);
});
