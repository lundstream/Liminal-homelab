// Integration test against a real sshd (dev container, profile "targets").
// Skipped unless LIMINAL_IT_SSH=1:
//   docker compose -f docker-compose.dev.yml --profile targets up -d --build
//   LIMINAL_IT_SSH=1 npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPair } from '../lib/sshkeys';
import { LinuxProvider } from './linux';
import type { Access } from './types';

const enabled = process.env.LIMINAL_IT_SSH === '1';
const keysDir = path.resolve(import.meta.dirname, '..', '..', '..', '.dev', 'test-target');

test('real sshd: host key needs trust, then the probe passes', { skip: !enabled && 'set LIMINAL_IT_SSH=1' }, async () => {
  const pair = generateKeyPair('liminal-it');
  fs.mkdirSync(keysDir, { recursive: true });
  fs.appendFileSync(path.join(keysDir, 'authorized_keys'), pair.publicKey + '\n');

  const access: Access = {
    target: { id: 't', name: 'it', kind: 'linux', address: '127.0.0.1', port: 2222, settings: {} },
    credential: { kind: 'ssh_key', id: 'c', username: 'liminal', privateKey: pair.privateKey },
    known: { ssh: {}, tls: {} },
  };
  const p = new LinuxProvider();
  const first = await p.testConnection(access);
  assert.equal(first.ok, false);
  assert.equal(first.needsTrust?.kind, 'ssh');
  assert.match(first.needsTrust!.fingerprint, /^SHA256:/);

  access.known.ssh['127.0.0.1:2222'] = first.needsTrust!.fingerprint;
  const second = await p.testConnection(access);
  assert.equal(second.ok, true, JSON.stringify(second, null, 2));
  assert.equal(second.facts.packageManager, 'apt');
  assert.equal(second.facts.privilege, 'ok');

  const state = await p.getState(access, { refreshPackageLists: true, checkRegistries: false, previous: null });
  assert.equal(state.packageManager, 'apt');
  assert.equal(state.os?.id, 'debian');
  assert.equal(state.os?.eol?.isEol, false);
  assert.ok(Array.isArray(state.pendingUpdates));
  assert.equal(state.warnings.filter((w) => /could not be refreshed|apt reported/.test(w)).length, 0, state.warnings.join('; '));
  console.log(`  real Debian container: ${state.pendingUpdates.length} pending (${state.pendingUpdates.filter((u) => u.security).length} security), reboot ${state.rebootRequired}`);

  access.known.ssh['127.0.0.1:2222'] = 'SHA256:somethingelse';
  const changed = await p.testConnection(access);
  assert.equal(changed.ok, false);
  assert.equal(changed.needsTrust?.changed, true);
  assert.match(changed.message, /Host key changed/);
});
