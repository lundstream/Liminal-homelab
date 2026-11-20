// Integration test against the dev Docker host (Docker-in-Docker with sshd,
// compose profile "targets", port 2223). Skipped unless LIMINAL_IT_SSH=1.
// Expects the demo containers: "web" (nginx:1.27-alpine) and the compose
// project "demo" (traefik/whoami:v1.10); see CLAUDE.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPair } from '../lib/sshkeys';
import { DockerProvider } from './docker';
import type { Access } from './types';

const enabled = process.env.LIMINAL_IT_SSH === '1';
const keysDir = path.resolve(import.meta.dirname, '..', '..', '..', '.dev', 'test-target');

test('real Docker host over SSH: test and discover', { skip: !enabled && 'set LIMINAL_IT_SSH=1' }, async () => {
  const pair = generateKeyPair('liminal-it-docker');
  fs.mkdirSync(keysDir, { recursive: true });
  fs.appendFileSync(path.join(keysDir, 'authorized_keys'), pair.publicKey + '\n');
  const access: Access = {
    target: { id: 't', name: 'dind', kind: 'docker', address: '127.0.0.1', port: 2223, settings: {} },
    credential: { kind: 'ssh_key', id: 'c', username: 'liminal', privateKey: pair.privateKey },
    known: { ssh: {}, tls: {} },
  };
  const p = new DockerProvider();
  const first = await p.testConnection(access);
  access.known.ssh['127.0.0.1:2223'] = first.needsTrust!.fingerprint;
  const ok = await p.testConnection(access);
  assert.equal(ok.ok, true, JSON.stringify(ok, null, 2));
  // Alpine's sshd in the dev container refuses stream-local forwarding, so this
  // exercises the dial-stdio fallback; Debian hosts use the socket forward.
  assert.ok(['socket', 'dial-stdio'].includes(String(ok.facts.access)));

  const { items } = await p.discover(access);
  const web = items.find((i) => i.name === 'web');
  assert.ok(web, `containers: ${items.map((i) => i.name).join(', ')}`);
  assert.equal(web.data.image, 'nginx:1.27-alpine');
  assert.equal(web.data.tag, '1.27-alpine');
  assert.match(String(web.data.digest), /^sha256:[0-9a-f]{64}$/);
  const whoami = items.find((i) => (i.data.compose as { project?: string } | null)?.project === 'demo');
  assert.ok(whoami);
  assert.equal((whoami.data.compose as { service: string }).service, 'whoami');
  assert.equal((whoami.data.compose as { workingDir: string }).workingDir, '/opt/demo');

  // Registry check through the daemon (needs internet access to Docker Hub).
  const state = await p.getState(access, { refreshPackageLists: false, checkRegistries: true, previous: null });
  const webState = state.containers?.find((c) => c.name === 'web');
  assert.ok(webState);
  assert.match(String(webState.registryDigest), /^sha256:[0-9a-f]{64}$/, webState.error);
  assert.equal(typeof webState.updateAvailable, 'boolean');
  assert.ok((webState.imageAgeDays ?? -1) >= 0);
  console.log(`  real registry: nginx:1.27-alpine running ${webState.runningDigest?.slice(7, 19)} registry ${webState.registryDigest?.slice(7, 19)} update=${webState.updateAvailable}`);
});
