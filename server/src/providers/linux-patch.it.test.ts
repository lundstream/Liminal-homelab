// Integration test of the real Linux patch path against the dev Debian container
// (no systemd there, so the setsid fallback runs). Changes only that container.
// Skipped unless LIMINAL_IT_SSH=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateKeyPair } from '../lib/sshkeys';
import { sshConnect } from '../transport/ssh';
import { linuxApply, linuxHealth, linuxPreflight, linuxProbe } from './linux-patch';
import type { JobIO } from './types';

const enabled = process.env.LIMINAL_IT_SSH === '1';
const keysDir = path.resolve(import.meta.dirname, '..', '..', '..', '.dev', 'test-target');

test('real Debian container: preflight, detached dist-upgrade, probe, health', { skip: !enabled && 'set LIMINAL_IT_SSH=1', timeout: 15 * 60_000 }, async () => {
  const pair = generateKeyPair('liminal-it-patch');
  fs.appendFileSync(path.join(keysDir, 'authorized_keys'), pair.publicKey + '\n');
  let hostKey = '';
  try {
    await sshConnect({ host: '127.0.0.1', port: 2222, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: null });
  } catch (e) {
    hostKey = (e as { hostKey: string }).hostKey;
  }
  const open = () => sshConnect({ host: '127.0.0.1', port: 2222, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: hostKey });
  const logs: string[] = [];
  const io: JobIO = {
    jobId: crypto.randomUUID(), dryRun: false, attempt: 1, params: {}, memo: {},
    saveMemo: async () => undefined, log: async (l) => void logs.push(l), now: () => new Date(),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 2000))),
  };

  const s = await open();
  const pre = await linuxPreflight(s, io);
  s.close();
  assert.ok(pre.every((l) => l.ok), JSON.stringify(pre));
  assert.equal(io.memo.packageManager, 'apt');

  const res = await linuxApply(open, io, 'apt');
  assert.equal(typeof res.rebootRequired, 'boolean');
  assert.ok(logs.some((l) => /Started on the target/.test(l)));
  console.log(`  apply: ${res.summary}; reboot required: ${res.rebootRequired}`);

  // Resuming the same key does not start it again; it reads the finished result.
  const again = await linuxApply(open, { ...io, memo: { ...io.memo } }, 'apt');
  assert.equal(again.summary, res.summary);

  const s2 = await open();
  const probe = await linuxProbe(s2);
  const health = await linuxHealth(s2, '127.0.0.1', [{ kind: 'command', command: 'test -x /usr/bin/apt-get', expectExit: 0 }], io);
  s2.close();
  assert.equal(probe.up, true);
  assert.equal(health.ok, true, JSON.stringify(health));
});
