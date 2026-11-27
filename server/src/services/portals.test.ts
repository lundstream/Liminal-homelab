// Item 41: Portals. Only http and https links, no credentials in them; the owner adds, edits, groups
// and removes; suggestions only from what the app knows (its Proxmox nodes, the backup server, its own
// address); never a request to any of them; on the wall only when the owner says so.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { settings, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { saveBackupConfig } from './backups';
import { saveMailConfig } from './mail';
import { createTarget } from './targets';
import { checkPortalUrl, PortalError } from './portals';
import { createCredential } from './credentials';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId = '';

before(async () => {
  ctx = await createTestContext();
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
});
after(async () => {
  await app.close();
  await ctx.close();
});
const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

test('only http and https, a host, no user name or password', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'ftp://nas.lan', 'file:///etc/passwd', 'https://admin:pw@router.lan', 'nas.lan', ' ']) {
    assert.throws(() => checkPortalUrl(bad), PortalError, bad);
  }
  assert.equal(checkPortalUrl('https://pve.lan:8006'), 'https://pve.lan:8006/');
  assert.equal(checkPortalUrl('http://192.168.1.1'), 'http://192.168.1.1/');
});

test('the owner adds, edits, groups and removes links; nothing is fetched', async () => {
  const fetched: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL) => { fetched.push(String(u)); throw new Error('no fetch expected'); }) as typeof fetch;
  try {
    assert.equal((await call('POST', '/api/v1/portals', { name: 'Router', url: 'javascript:alert(1)' })).statusCode, 400);
    assert.equal((await call('POST', '/api/v1/portals', { name: 'Router', url: 'https://admin:pw@router.lan' })).statusCode, 400);
    const a = (await call('POST', '/api/v1/portals', { name: 'Router', url: 'https://router.lan', group: 'Network', note: 'the ISP box' })).json().portal;
    const b = (await call('POST', '/api/v1/portals', { name: 'NAS', url: 'http://nas.lan:5000' })).json().portal;
    assert.equal(b.group, 'Other', 'no group: Other');
    assert.equal((await call('PUT', `/api/v1/portals/${b.id}`, { name: 'NAS', url: 'http://nas.lan:5000', group: 'Storage' })).json().portal.group, 'Storage');
    let list = (await call('GET', '/api/v1/portals')).json();
    assert.deepEqual(list.portals.map((p: { name: string; group: string; url: string }) => [p.name, p.group, p.url]), [['Router', 'Network', 'https://router.lan/'], ['NAS', 'Storage', 'http://nas.lan:5000/']]);
    assert.equal((await call('DELETE', `/api/v1/portals/${a.id}`)).statusCode, 200);
    list = (await call('GET', '/api/v1/portals')).json();
    assert.equal(list.portals.length, 1);
    assert.equal(list.wall, false, 'not on the wall unless turned on');
    assert.equal((await call('PUT', '/api/v1/portals-wall', { show: true })).statusCode, 200);
    assert.equal((await call('GET', '/api/v1/portals')).json().wall, true);
    assert.deepEqual(fetched, [], 'the server never visits a link');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a stored backup host no URL can hold does not break the page (found in review)', async () => {
  await ctx.db.insert(settings).values({ key: 'backups.config', value: { host: '192.168.1.300', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7 } })
    .onConflictDoUpdate({ target: settings.key, set: { value: { host: '192.168.1.300', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7 } } });
  const r = await call('GET', '/api/v1/portals');
  assert.equal(r.statusCode, 200);
  assert.ok(!r.json().suggestions.some((s: { group: string }) => s.group === 'Backups'));
  await ctx.db.delete(settings).where(eq(settings.key, 'backups.config'));
});

test('suggestions come only from what the app knows, and leave out what is listed', async () => {
  const cred = await createCredential(ctx, userId, { kind: 'proxmox_token', name: 'pve token', username: 'liminal@pve!patch', tokenSecret: '7f0c5e8a-0000-4000-8000-000000000000' });
  await createTarget(ctx, userId, { name: 'pve', kind: 'proxmox', address: '192.168.1.12', port: 22, credentialId: cred.id, settings: { apiPort: 8006 } } as never);
  await saveBackupConfig(ctx, userId, { host: 'pbs.lan', port: 8007, tokenId: 'liminal@pbs!status', maxAgeDays: 7 });
  await saveMailConfig(ctx, userId, { enabled: false, host: '', port: 587, security: 'starttls', username: '', password: null, verifyTls: true, from: '', to: [], baseUrl: 'https://liminal.lan' });
  let s = (await call('GET', '/api/v1/portals')).json().suggestions;
  assert.deepEqual(s.map((x: { name: string; url: string; group: string }) => [x.group, x.name, x.url]), [
    ['Proxmox', 'pve', 'https://192.168.1.12:8006/'], ['Backups', 'Proxmox Backup Server', 'https://pbs.lan:8007/'], ['This app', 'Liminal', 'https://liminal.lan/'],
  ]);
  await call('POST', '/api/v1/portals', { name: 'pve', url: 'https://192.168.1.12:8006/', group: 'Proxmox' });
  s = (await call('GET', '/api/v1/portals')).json().suggestions;
  assert.ok(!s.some((x: { url: string }) => x.url === 'https://192.168.1.12:8006/'), 'a listed address is not suggested again');
});
