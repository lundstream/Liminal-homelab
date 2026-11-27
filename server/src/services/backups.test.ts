// Item 39: backup status from a Proxmox Backup Server, read only, against a fake server. The
// certificate is confirmed first; the preflight says when the token has more rights than it needs;
// each guest gets its newest backup, its age and whether it was verified; too old or missing shows
// on the overview and the Status page; only GET requests ever go out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { settings, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { discoverAll } from './inventory';
import { backupAttention, backupOverview, extraPrivileges, readBackups, setBackupClientFactory, type BackupClientOptions } from './backups';
import { machineStatus } from './machine-status';
import { computeStatus } from './status';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
const FP = 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89';
const calls: Array<{ path: string; params?: Record<string, unknown>; secret: string }> = [];
let perms: Record<string, Record<string, number>> = { '/datastore/store1': { 'Datastore.Audit': 1 } };
let failRead = false;
/** More backups in the namespace "lab" (a second node sharing the server). */
let extraLab: unknown[] = [];
const day = 86400;
let now = 0;
const snaps = () => [
  { 'backup-type': 'vm', 'backup-id': '101', 'backup-time': now - 2 * day, size: 1000, verification: { state: 'ok' } },
  { 'backup-type': 'vm', 'backup-id': '101', 'backup-time': now - 9 * day, size: 900 },
  { 'backup-type': 'vm', 'backup-id': '102', 'backup-time': now - 10 * day, verification: { state: 'ok' } },
];

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  const [owner] = await ctx.db.select().from(users).where(eq(users.username, 'owner'));
  await addFakeTarget(ctx, owner.id, 'proxmox', 'pve');
  await addFakeTarget(ctx, owner.id, 'linux', 'docker01');
  await addFakeTarget(ctx, owner.id, 'windows', 'dc01');
  await discoverAll(ctx);
  now = Math.floor(ctx.clock.now().getTime() / 1000);
  setBackupClientFactory((o: BackupClientOptions) => ({
    async get<T>(path: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ path, params, secret: o.tokenSecret });
      if (!o.tlsFingerprint) throw Object.assign(new Error(`New TLS certificate ${FP}`), { stage: 'tls', fingerprint: FP, fingerprintChanged: false });
      if (failRead && path.includes('/snapshots')) throw Object.assign(new Error('Timed out connecting to the API'), { stage: 'timeout' });
      const answers: Record<string, unknown> = {
        '/version': { version: '4.2', release: '14' },
        '/access/permissions': perms,
        '/admin/datastore': [{ store: 'store1' }],
        '/admin/datastore/store1/namespace': [{ ns: '' }, { ns: 'lab' }],
        '/admin/datastore/store1/snapshots': params?.ns === 'lab' ? [{ 'backup-type': 'ct', 'backup-id': '104', 'backup-time': now - day, verification: { state: 'failed' } }, ...extraLab] : snaps(),
      };
      if (!(path in answers)) throw Object.assign(new Error(`unexpected path ${path}`), { stage: 'api' });
      return answers[path] as T;
    },
  }));
});
after(async () => {
  setBackupClientFactory(null);
  await app.close();
  await ctx.close();
});

const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

test('nothing set: nothing read, nothing on the overview', async () => {
  const o = await backupOverview(ctx);
  assert.equal(o.config, null);
  assert.deepEqual(await backupAttention(ctx), []);
  await readBackups(ctx);
  assert.equal(calls.length, 0);
});

test('the server is saved with a sealed secret that never comes back, and the address is checked', async () => {
  assert.equal((await call('PUT', '/api/v1/backups', { host: 'https://pbs.lan', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7 })).statusCode, 400);
  assert.equal((await call('PUT', '/api/v1/backups', { host: 'pbs.lan', port: 8007, tokenId: 'liminal', maxAgeDays: 7 })).statusCode, 400);
  const r = await call('PUT', '/api/v1/backups', { host: 'pbs.lan', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7, secret: 'pbs-secret-0f1e2d3c' });
  assert.equal(r.statusCode, 200);
  const got = await call('GET', '/api/v1/backups');
  assert.equal(got.json().config.hasSecret, true);
  assert.ok(!got.body.includes('pbs-secret-0f1e2d3c'));
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, 'backups.secret'));
  assert.ok(!JSON.stringify(row.value).includes('pbs-secret'), 'sealed');
});

test('a new certificate is shown for the owner to confirm; nothing else is asked before', async () => {
  const t = (await call('POST', '/api/v1/backups/test')).json();
  assert.equal(t.ok, false);
  assert.equal(t.newFingerprint, FP);
  assert.equal(t.checks[0].name, 'Certificate');
  assert.equal(calls.length, 1, 'stopped at the certificate');
  assert.equal((await call('POST', '/api/v1/trust', { kind: 'tls', host: 'pbs.lan', port: 8007, fingerprint: FP })).statusCode, 200);
  const ok = (await call('POST', '/api/v1/backups/test')).json();
  assert.equal(ok.ok, true, JSON.stringify(ok.checks));
  assert.deepEqual(ok.checks.map((c: { name: string }) => c.name), ['Certificate', 'Token', 'Token rights', 'Datastores', 'Backups readable']);
  assert.match(ok.checks[2].detail, /^Only Datastore\.Audit .* on \/datastore\/store1$/);
  assert.ok(calls.every((c) => c.secret === 'pbs-secret-0f1e2d3c'), 'the sealed secret is what goes to the server');
});

test('a token with more rights than it needs fails the preflight, saying which and how to fix it', async () => {
  perms = { '/datastore/store1': { 'Datastore.Audit': 1, 'Datastore.Prune': 1, 'Datastore.Modify': 0 }, '/': { 'Sys.Modify': 1 } };
  const t = (await call('POST', '/api/v1/backups/test')).json();
  const line = t.checks.find((c: { name: string }) => c.name === 'Token rights');
  assert.equal(line.ok, false);
  assert.match(line.detail, /Datastore\.Prune on \/datastore\/store1, Datastore\.Modify on \/datastore\/store1, Sys\.Modify on \//);
  assert.match(line.fix, /DatastoreAudit --auth-id 'liminal@pbs!status'/);
  perms = { '/datastore/store1': { 'Datastore.Audit': 1 } };
  assert.deepEqual(extraPrivileges(perms), []);
});

test('the value of a privilege is its propagate flag: false is still granted (found in review)', async () => {
  // DatastorePowerUser on the datastore without "propagate": still the right to prune and write.
  perms = { '/datastore': { 'Datastore.Audit': 1 }, '/datastore/store1': { 'Datastore.Audit': 1, 'Datastore.Prune': 0, 'Datastore.Backup': 0 } };
  let line = (await call('POST', '/api/v1/backups/test')).json().checks.find((c: { name: string }) => c.name === 'Token rights');
  assert.equal(line.ok, false);
  assert.match(line.detail, /Datastore\.Prune on \/datastore\/store1, Datastore\.Backup on \/datastore\/store1/);
  // DatastoreAudit granted on the datastore without propagation is enough.
  perms = { '/datastore/store1': { 'Datastore.Audit': 0 } };
  line = (await call('POST', '/api/v1/backups/test')).json().checks.find((c: { name: string }) => c.name === 'Token rights');
  assert.equal(line.ok, true, line.detail);
  perms = { '/datastore/store1': { 'Datastore.Audit': 1 } };
});

test('each guest with its newest backup, age and verification; namespaces read too', async () => {
  await readBackups(ctx);
  const o = await backupOverview(ctx);
  assert.equal(o.ok, true);
  const by = new Map(o.guests.map((g) => [g.vmid, g]));
  assert.equal(by.get(101)!.verified, 'ok');
  assert.equal(by.get(101)!.count, 2);
  assert.equal(Math.round(by.get(101)!.ageDays!), 2);
  assert.equal(by.get(101)!.lacking, false);
  assert.equal(by.get(102)!.lacking, true, '10 days is older than 7');
  assert.equal(by.get(104)!.lacking, true, 'a VM with only a container backup of the same id has none');
  assert.equal(by.get(100)!.last, null);
  assert.ok(!o.guests.some((g) => g.vmid === 900), 'templates are left out');
  assert.ok(calls.some((c) => c.params?.ns === 'lab'), 'the namespace was read');
  // Only GETs: the client has nothing else, and only the read paths were asked.
  assert.ok(calls.every((c) => /^\/(version|access\/permissions|admin\/datastore(\/store1\/(namespace|snapshots))?)$/.test(c.path)), calls.map((c) => c.path).join());

  const items = await backupAttention(ctx);
  assert.equal(items.length, 1);
  assert.match(items[0].title, /^\d+ guests have no backup newer than 7 days$/);
  const st = await computeStatus(ctx);
  const line = st.items.find((i) => i.key === 'backups_old')!;
  assert.equal(line.link, '/settings#backups');
  assert.equal(line.severity, 'warning');

  // The Status page: a fresh backup is said quietly, an old one is a reason.
  const rows = (await machineStatus(ctx)).rows;
  const docker01 = rows.find((r) => r.name === 'docker01')!;
  assert.ok(docker01.reasons.some((r) => r.state === 'ok' && /^Last backup 2 days old, verified$/.test(r.text)), JSON.stringify(docker01.reasons));
  const dc01 = rows.find((r) => r.name === 'dc01')!;
  assert.equal(dc01.state, 'attention');
  assert.ok(dc01.reasons.some((r) => r.label === 'Backup too old' && /Last backup 10 days old, older than the 7 days you set; verified/.test(r.text)));
});

test('the same VMID in two namespaces: the app says it cannot tell, never "healthy" (found in review)', async () => {
  extraLab = [{ 'backup-type': 'vm', 'backup-id': '101', 'backup-time': now - day, verification: { state: 'ok' } }];
  await readBackups(ctx);
  const g = (await backupOverview(ctx)).guests.find((x) => x.vmid === 101)!;
  assert.match(g.unclear ?? '', /vm\/101 has backups in the namespaces lab and the root namespace/);
  assert.equal(g.lacking, false, 'neither lacking nor fine: unclear');
  assert.ok((await backupAttention(ctx)).some((i) => i.key === 'backups_unclear' && /1 guest whose backups cannot be told apart/.test(i.title)));
  const docker01 = (await machineStatus(ctx)).rows.find((r) => r.name === 'docker01')!;
  assert.equal(docker01.state, 'attention');
  assert.ok(docker01.reasons.some((r) => r.label === 'Backup unclear' && /matches backups by VMID only/.test(r.text)));
  extraLab = [];
  await readBackups(ctx);
  assert.equal((await backupOverview(ctx)).guests.find((x) => x.vmid === 101)!.unclear, null);
});

test('a host no URL can hold is refused; an empty secret removes the old one for a new address (found in review)', async () => {
  assert.equal((await call('PUT', '/api/v1/backups', { host: '192.168.1.300', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7 })).statusCode, 400);
  await call('PUT', '/api/v1/backups', { host: 'pbs.lan', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7, secret: 'pbs-secret-0f1e2d3c' });
  const r = await call('PUT', '/api/v1/backups', { host: 'evil.lan', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7, secret: '' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().config.hasSecret, false, 'the old secret never follows a new address');
  await call('PUT', '/api/v1/backups', { host: 'pbs.lan', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7, secret: 'pbs-secret-0f1e2d3c' });
  await readBackups(ctx);
});

test('a server that cannot be read says so and keeps what was read before', async () => {
  failRead = true;
  ctx.clock.advance(3600_000);
  await readBackups(ctx);
  const o = await backupOverview(ctx);
  assert.equal(o.ok, false);
  assert.match(o.error ?? '', /Timed out/);
  assert.ok(o.guests.length > 0, 'the earlier list stays');
  assert.ok((await backupAttention(ctx)).some((i) => i.key === 'backups_unreadable'));
  failRead = false;
});

test('a new address drops the secret and what was read; Remove forgets the server', async () => {
  await call('PUT', '/api/v1/backups', { host: 'other.lan', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7 });
  const o = (await call('GET', '/api/v1/backups')).json();
  assert.equal(o.config.hasSecret, false);
  assert.equal(o.readAt, null);
  assert.equal((await call('DELETE', '/api/v1/backups')).statusCode, 200);
  assert.equal((await backupOverview(ctx)).config, null);
});
