import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { buildApp } from './app';
import { ensureSetupToken } from '../auth/sessions';
import { credentials } from '../db/schema';
import { generateKeyPair } from '../lib/sshkeys';
import { seedDemoWorld } from '../providers/fake/world';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';

before(async () => {
  ctx = await createTestContext();
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
});
after(async () => {
  await app.close();
  await ctx.close();
});

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

test('generated SSH key: public key shown, private key sealed', async () => {
  const res = await call('POST', '/api/v1/credentials', { name: 'homelab key', kind: 'ssh_key', username: 'liminal', generate: true });
  assert.equal(res.statusCode, 200, res.body);
  const cred = res.json().credential;
  assert.match(cred.publicInfo.publicKey, /^ssh-ed25519 /);
  assert.match(cred.publicInfo.fingerprint, /^SHA256:/);
  assert.equal(JSON.stringify(res.json()).includes('PRIVATE KEY'), false);

  const [row] = await ctx.db.select().from(credentials);
  assert.ok(row.secret?.startsWith('v1.'));
  assert.equal(row.secret?.includes('PRIVATE'), false);
  assert.equal(row.secretHolder, 'core');
});

test('pasted keys are validated; public keys and junk are refused', async () => {
  const pair = generateKeyPair('test');
  const ok = await call('POST', '/api/v1/credentials', { name: 'pasted', kind: 'ssh_key', username: 'root', privateKey: pair.privateKey });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().credential.publicInfo.fingerprint, pair.fingerprint);

  const pub = await call('POST', '/api/v1/credentials', { name: 'pub', kind: 'ssh_key', username: 'root', privateKey: pair.publicKey });
  assert.equal(pub.statusCode, 400);
  const junk = await call('POST', '/api/v1/credentials', { name: 'junk', kind: 'ssh_key', username: 'root', privateKey: 'hello' });
  assert.equal(junk.statusCode, 400);
});

test('Proxmox token ids must be user@realm!name', async () => {
  const bad = await call('POST', '/api/v1/credentials', { name: 'pve bad', kind: 'proxmox_token', username: 'liminal', tokenSecret: 'x' });
  assert.equal(bad.statusCode, 400);
  const ok = await call('POST', '/api/v1/credentials', { name: 'pve token', kind: 'proxmox_token', username: 'liminal@pve!patch', tokenSecret: '7f0c5e8a-0000-4000-8000-000000000000' });
  assert.equal(ok.statusCode, 200, ok.body);
});

async function credId(name: string): Promise<string> {
  const list = (await call('GET', '/api/v1/credentials')).json().credentials as Array<{ id: string; name: string }>;
  return list.find((c) => c.name === name)!.id;
}

test('connection test: new host key needs trust, then succeeds', async () => {
  const created = await call('POST', '/api/v1/targets', { name: 'web01', kind: 'linux', address: 'fake:web01', credentialId: await credId('homelab key') });
  assert.equal(created.statusCode, 200, created.body);
  const id = created.json().target.id;

  const first = (await call('POST', `/api/v1/targets/${id}/test`)).json();
  assert.equal(first.result.ok, false);
  assert.equal(first.result.needsTrust.kind, 'ssh');
  assert.equal(first.target.status, 'untrusted');

  const trust = await call('POST', '/api/v1/trust', first.result.needsTrust);
  assert.equal(trust.statusCode, 200, trust.body);

  const second = (await call('POST', `/api/v1/targets/${id}/test`)).json();
  assert.equal(second.result.ok, true, JSON.stringify(second.result));
  assert.equal(second.target.status, 'ok');
  assert.ok(second.target.lastOkAt);
});

test('connection test reports unreachable and bad authentication clearly', async () => {
  const keyId = await credId('homelab key');
  const down = (await call('POST', '/api/v1/targets', { name: 'down', kind: 'linux', address: 'fake:unreachable', credentialId: keyId })).json().target;
  const res = (await call('POST', `/api/v1/targets/${down.id}/test`)).json();
  assert.equal(res.result.ok, false);
  assert.equal(res.result.stage, 'tcp');
  assert.equal(res.target.status, 'unreachable');

  const bad = (await call('POST', '/api/v1/targets', { name: 'badauth', kind: 'linux', address: 'fake:badauth', credentialId: keyId })).json().target;
  await call('POST', '/api/v1/trust', { kind: 'ssh', host: 'fake:badauth', port: 22, fingerprint: 'SHA256:fake-badauth' });
  const res2 = (await call('POST', `/api/v1/targets/${bad.id}/test`)).json();
  assert.equal(res2.result.stage, 'auth');
  assert.equal(res2.target.status, 'auth_failed');
  assert.match(res2.result.message, /Authentication failed/);
});

test('a Proxmox target needs a token credential; an SSH key alone is refused', async () => {
  const wrong = await call('POST', '/api/v1/targets', { name: 'pve', kind: 'proxmox', address: 'fake:pve', credentialId: await credId('homelab key') });
  assert.equal(wrong.statusCode, 400);
  const ok = await call('POST', '/api/v1/targets', {
    name: 'pve', kind: 'proxmox', address: 'fake:pve', port: 22,
    credentialId: await credId('pve token'), sshCredentialId: await credId('homelab key'), settings: { apiPort: 8006 },
  });
  assert.equal(ok.statusCode, 200, ok.body);
  const t = (await call('POST', `/api/v1/targets/${ok.json().target.id}/test`)).json();
  assert.equal(t.result.needsTrust.kind, 'tls');
});

test('the credential list counts the targets that use each credential', async () => {
  const list = (await call('GET', '/api/v1/credentials')).json().credentials as Array<{ name: string; usedBy: number }>;
  // homelab key: web01, down, badauth, and the SSH key of pve.
  assert.equal(list.find((c) => c.name === 'homelab key')!.usedBy, 4);
  assert.equal(list.find((c) => c.name === 'pve token')!.usedBy, 1);
  assert.equal(list.find((c) => c.name === 'pasted')!.usedBy, 0);
});

test('a credential in use cannot be deleted', async () => {
  const res = await call('DELETE', `/api/v1/credentials/${await credId('homelab key')}`);
  assert.equal(res.statusCode, 409);
  assert.match(res.json().error, /Still used by/);
});

test('a Proxmox node is discovered right after its first good test, and its guest targets link at once (D-153)', async () => {
  seedDemoWorld(ctx.world);
  const pve = (await call('GET', '/api/v1/targets')).json().targets.find((t: { name: string }) => t.name === 'pve');
  assert.equal((await call('GET', '/api/v1/inventory/guests')).json().guests.length, 0, 'nothing discovered before the node connects');

  const first = (await call('POST', `/api/v1/targets/${pve.id}/test`)).json();
  assert.equal(first.result.needsTrust.kind, 'tls');
  await call('POST', '/api/v1/trust', first.result.needsTrust);
  const ok = (await call('POST', `/api/v1/targets/${pve.id}/test`)).json();
  assert.equal(ok.result.ok, true, JSON.stringify(ok.result));
  // Before the fix the guests appeared only at the next hourly discovery.
  const guests = (await call('GET', '/api/v1/inventory/guests')).json().guests as Array<{ id: string; name: string }>;
  assert.ok(guests.some((g) => g.name === 'docker01'), `guests right after the test: ${guests.map((g) => g.name).join(', ')}`);
  assert.ok(ok.target.lastDiscoveryAt, 'the node records its discovery');

  // A guest added afterwards links as soon as its own test passes.
  const added = (await call('POST', '/api/v1/targets', { name: 'docker01', kind: 'linux', address: 'fake:docker01', credentialId: await credId('homelab key') })).json().target;
  const t1 = (await call('POST', `/api/v1/targets/${added.id}/test`)).json();
  await call('POST', '/api/v1/trust', t1.result.needsTrust);
  const t2 = (await call('POST', `/api/v1/targets/${added.id}/test`)).json();
  assert.equal(t2.result.ok, true, JSON.stringify(t2.result));
  assert.equal(t2.target.guestItemId, guests.find((g) => g.name === 'docker01')!.id);
});

test('a target deleted and added again under its name gets a new key; its own old key went with it (D-167)', async () => {
  const keyNames = async () => ((await call('GET', '/api/v1/credentials')).json().credentials as Array<{ name: string }>).map((c) => c.name);
  const first = await call('POST', '/api/v1/targets', { name: 'again01', kind: 'windows', address: 'fake:again01', newKey: { username: 'Administrator' } });
  assert.equal(first.statusCode, 200, first.body);
  assert.ok((await keyNames()).includes('again01 key'));
  assert.equal((await call('DELETE', `/api/v1/targets/${first.json().target.id}`)).statusCode, 200);
  assert.equal((await keyNames()).includes('again01 key'), false, 'the key made for it alone is deleted with it');
  // Before the fix: 500 "duplicate key value violates unique constraint credentials_name_uq".
  const second = await call('POST', '/api/v1/targets', { name: 'again01', kind: 'windows', address: 'fake:again01', newKey: { username: 'Administrator' } });
  assert.equal(second.statusCode, 200, second.body);
  // A shared key is never deleted with a target, and a kept key of the same name gets a number.
  const shared = await call('POST', '/api/v1/targets', { name: 'again02', kind: 'linux', address: 'fake:again02', credentialId: await credId('homelab key') });
  await call('DELETE', `/api/v1/targets/${shared.json().target.id}`);
  assert.ok((await keyNames()).includes('homelab key'));
  await call('POST', '/api/v1/credentials', { name: 'again03 key', kind: 'ssh_key', username: 'root', generate: true });
  const third = await call('POST', '/api/v1/targets', { name: 'again03', kind: 'linux', address: 'fake:again03', newKey: { username: 'liminal' } });
  assert.equal(third.statusCode, 200, third.body);
  assert.equal(third.json().generatedKey.name, 'again03 key 2');
});

test('a guest made after the last discovery is discovered and linked when its target first passes (D-162)', async () => {
  // As on the lab: the VM did not exist when the node was discovered.
  ctx.world.cluster.guests.push({ vmid: 140, name: 'win-new', node: 'pve', type: 'qemu', status: 'running', ips: ['192.168.1.140'], ostype: 'win11', onboot: true });
  ctx.world.host('win-new', 'windows').facts = { hostname: 'WIN-NEW' };
  ctx.clock.advance(3 * 60_000);
  const added = (await call('POST', '/api/v1/targets', { name: 'win-new', kind: 'windows', address: 'fake:win-new', credentialId: await credId('homelab key') })).json().target;
  const t1 = (await call('POST', `/api/v1/targets/${added.id}/test`)).json();
  await call('POST', '/api/v1/trust', t1.result.needsTrust);
  const t2 = (await call('POST', `/api/v1/targets/${added.id}/test`)).json();
  assert.equal(t2.result.ok, true, JSON.stringify(t2.result));
  const guest = ((await call('GET', '/api/v1/inventory/guests')).json().guests as Array<{ id: string; name: string }>).find((g) => g.name === 'win-new');
  assert.ok(guest, 'the new VM is in the inventory right after the test');
  assert.equal(t2.target.guestItemId, guest!.id, 'and the target is linked to it');
});
