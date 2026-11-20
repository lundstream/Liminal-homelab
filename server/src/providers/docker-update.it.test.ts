// Integration test of a real container update in the dev Docker-in-Docker host.
// Sets up a "canary" running an outdated nginx:mainline-alpine (the 1.27-alpine
// image retagged), so the registry has a newer digest. Changes only that dev host.
// Skipped unless LIMINAL_IT_SSH=1; needs internet access (Docker Hub).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { generateKeyPair } from '../lib/sshkeys';
import { sshConnect } from '../transport/ssh';
import { DockerApi } from '../transport/docker-api';
import { containerHealth, dockerPreflight, finishContainer, findContainer, recordContainer, restoreContainer, updateContainer } from './docker-update';
import type { JobIO } from './types';

const enabled = process.env.LIMINAL_IT_SSH === '1';
const C = 'liminal-homelab-dev-docker-target-1';
const keysDir = path.resolve(import.meta.dirname, '..', '..', '..', '.dev', 'test-target');
const dx = (...args: string[]) => execFileSync('docker', ['exec', C, 'docker', ...args], { encoding: 'utf8' }).trim();

test('real container update: preflight, record, recreate, health, restore', { skip: !enabled && 'set LIMINAL_IT_SSH=1', timeout: 10 * 60_000 }, async () => {
  try { dx('rm', '-f', 'canary'); } catch { /* not there */ }
  try { dx('rm', '-f', 'canary-liminal-old'); } catch { /* not there */ }
  dx('pull', '-q', 'nginx:1.27-alpine');
  dx('tag', 'nginx:1.27-alpine', 'nginx:mainline-alpine');
  dx('run', '-d', '--name', 'canary', '-e', 'CANARY=1', '--label', 'role=canary', '--restart', 'unless-stopped', 'nginx:mainline-alpine');
  const oldImage = dx('inspect', '-f', '{{.Image}}', 'canary');

  const pair = generateKeyPair('liminal-it-update');
  fs.appendFileSync(path.join(keysDir, 'authorized_keys'), pair.publicKey + '\n');
  let hostKey = '';
  try {
    await sshConnect({ host: '127.0.0.1', port: 2223, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: null });
  } catch (e) {
    hostKey = (e as { hostKey: string }).hostKey;
  }
  const ssh = await sshConnect({ host: '127.0.0.1', port: 2223, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: hostKey });
  const api = new DockerApi(ssh);
  const logs: string[] = [];
  const io: JobIO = {
    jobId: crypto.randomUUID(), dryRun: false, attempt: 1, params: { container: 'canary' }, memo: {},
    saveMemo: async () => undefined, log: async (l) => void logs.push(l), now: () => new Date(), sleep: async () => undefined,
  };
  try {
    const pre = await dockerPreflight(ssh, api, io, 'canary');
    assert.ok(pre.every((l) => l.ok), JSON.stringify(pre));
    assert.equal(io.memo.updateAvailable, true, 'the retagged 1.27 image is older than mainline');

    const net = await recordContainer(api, 'canary');
    io.memo.safetyNet = net;
    const res = await updateContainer(ssh, api, io, net);
    assert.equal(res.changed, true, logs.join('\n'));
    const updated = await findContainer(api, 'canary');
    assert.ok(updated && updated.Image !== oldImage, 'runs the new image');
    assert.ok(updated.Config.Env?.includes('CANARY=1'), 'environment kept');
    assert.equal(updated.Config.Labels?.role, 'canary', 'labels kept');
    assert.equal((updated.HostConfig as { RestartPolicy: { Name: string } }).RestartPolicy.Name, 'unless-stopped', 'host config kept');
    assert.ok(await findContainer(api, 'canary-liminal-old'), 'the old container is kept until the new one is healthy');

    const health = await containerHealth(api, '127.0.0.1', 'canary', [], io);
    assert.equal(health.ok, true, JSON.stringify(health));
    await finishContainer(api, 'canary');
    assert.equal(await findContainer(api, 'canary-liminal-old'), null);

    // Restore from the recorded configuration (the kept container is gone now).
    await restoreContainer(ssh, api, io, net);
    const restored = await findContainer(api, 'canary');
    assert.equal(restored?.Image, oldImage, 'back on the recorded image');
    assert.ok(restored?.State.Running);
    assert.ok(restored?.Config.Env?.includes('CANARY=1'));
    console.log(`  canary: ${oldImage.slice(7, 19)} > ${updated.Image.slice(7, 19)} > restored ${restored?.Image.slice(7, 19)}`);
  } finally {
    ssh.close();
  }
});
