// Item 20: the read-only preflight against the real dev containers. The Debian
// target is a Docker container, so "Reboot possible" must say it cannot reboot;
// sudo and the package manager are real. Proves it changes nothing: the package
// database and the job folder are byte for byte the same afterwards.
// Skipped unless LIMINAL_IT_SSH=1 (needs the compose profile "targets").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateKeyPair } from '../lib/sshkeys';
import { sshConnect, shq } from '../transport/ssh';
import { DockerApi } from '../transport/docker-api';
import { LINUX_READINESS_SCRIPT, linuxReadinessLines } from './readiness';
import { dockerReadiness } from './docker-update';

const enabled = process.env.LIMINAL_IT_SSH === '1';
const keysDir = path.resolve(import.meta.dirname, '..', '..', '..', '.dev', 'test-target');

async function open(port: number) {
  const pair = generateKeyPair('liminal-it-readiness');
  fs.appendFileSync(path.join(keysDir, 'authorized_keys'), pair.publicKey + '\n');
  let hostKey = '';
  try {
    await sshConnect({ host: '127.0.0.1', port, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: null });
  } catch (e) {
    hostKey = (e as { hostKey: string }).hostKey;
  }
  return sshConnect({ host: '127.0.0.1', port, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: hostKey });
}

const fingerprint = (container: string) => execFileSync('docker', ['exec', container, 'sh', '-c',
  'md5sum /var/lib/dpkg/status; ls -la --time-style=+%s /var/lib/liminal-jobs 2>/dev/null; ls -la --time-style=+%s /etc/apt/preferences.d /etc/sudoers.d'], { encoding: 'utf8' });

test('real Debian container: the preflight reads sudo, locks, space and reboot, and changes nothing', { skip: !enabled && 'set LIMINAL_IT_SSH=1', timeout: 120_000 }, async () => {
  const before = fingerprint('liminal-homelab-dev-linux-target-1');
  const ssh = await open(2222);
  try {
    const res = await ssh.exec(`sh -c ${shq(LINUX_READINESS_SCRIPT)}`, { timeoutMs: 60_000 });
    const lines = linuxReadinessLines(res.stdout, '127.0.0.1');
    const by = (n: string) => lines.find((l) => l.name === n);
    assert.equal(by('sudo for the patch commands')?.ok, true, JSON.stringify(lines));
    assert.match(String(by('sudo for the patch commands')?.detail), /sh, apt-get/);
    assert.equal(by('Package manager free')?.ok, true);
    assert.equal(by('Free space on /')?.ok, true);
    assert.equal(by('Reboot possible')?.ok, false, 'a Docker container cannot reboot');
    assert.match(String(by('Reboot possible')?.detail), /docker container/);
    console.log(`  ${lines.map((l) => `${l.ok ? 'ok' : l.warning ? 'warn' : 'FAIL'} ${l.name}: ${l.detail}`).join('\n  ')}`);
  } finally {
    ssh.close();
  }
  assert.equal(fingerprint('liminal-homelab-dev-linux-target-1'), before, 'nothing changed on the target');
});

test('real Docker host: compose projects and free space, read only', { skip: !enabled && 'set LIMINAL_IT_SSH=1', timeout: 120_000 }, async () => {
  const ssh = await open(2223);
  try {
    const lines = await dockerReadiness(ssh, new DockerApi(ssh), '127.0.0.1');
    assert.ok(lines.some((l) => l.name === 'docker compose' && l.ok), JSON.stringify(lines));
    assert.ok(lines.some((l) => l.name === 'Free space for images'));
    console.log(`  ${lines.map((l) => `${l.ok ? 'ok' : 'FAIL'} ${l.name}: ${l.detail}`).join('\n  ')}`);
  } finally {
    ssh.close();
  }
});
