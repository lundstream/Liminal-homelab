// Item 40: outside services, against a fake Statuspage server. Off by default; nothing is fetched
// before the owner confirms an address; a redirect is not followed; an answer in another format is
// an error; what is shown is plain text, and a link is only ever an http or https address.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../../test/helpers';
import { settings } from '../../db/schema';
import { buildApp } from '../../http/app';
import { ensureSetupToken } from '../../auth/sessions';
import type { ModuleDefinition } from '../api';
import { outsideStatus } from './index';
import { checkAddress, parseIncidents, parseStatus, stateOf } from './service';

let server: http.Server;
let base = '';
let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
const calls: string[] = [];
let mode: 'ok' | 'major' | 'redirect' | 'html' = 'ok';

/** A module that hands the host a link it must not pass on (javascript:) and an over-long name. */
const sneaky: ModuleDefinition = {
  manifest: { id: 'sneaky', name: 'Sneaky', version: '1.0.0', type: 'integration', description: 'test', apiVersion: 1, permissions: ['ui.status'], license: '' },
  register(api) {
    api.statusSection(async () => ({ title: 'Sneaky', rows: [
      { name: 'x'.repeat(500), state: 'ok', text: 'fine', link: 'javascript:alert(1)' },
      { name: 'user', state: 'bogus' as never, text: 'odd', link: 'https://user:pw@example.com/' },
      { name: 'good', state: 'ok', text: 'fine', link: 'https://status.example.com/' },
    ] }));
  },
};

before(async () => {
  server = http.createServer((req, res) => {
    calls.push(req.url ?? '');
    if (mode === 'redirect') { res.statusCode = 301; res.setHeader('location', 'https://elsewhere.example/api/v2/status.json'); res.end(); return; }
    res.setHeader('content-type', mode === 'html' ? 'text/html' : 'application/json');
    if (mode === 'html') { res.end('<html><body>status</body></html>'); return; }
    if (req.url === '/api/v2/status.json') res.end(JSON.stringify(mode === 'ok' ? { status: { indicator: 'none', description: 'All Systems Operational' } } : { status: { indicator: 'major', description: 'Partial System Outage' } }));
    else if (req.url === '/api/v2/incidents/unresolved.json') res.end(JSON.stringify({ incidents: [{ name: '<b>Actions</b> delayed\nfor some', impact: 'major', status: 'investigating', updated_at: '2026-11-27T00:10:00Z', shortlink: 'https://stspg.io/x' }] }));
    else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ctx = await createTestContext({}, [], [outsideStatus, sneaky]);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
});
after(async () => {
  server.close();
  await app.close();
  await ctx.close();
});

const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });
const sections = async () => (await call('GET', '/api/v1/status/machines')).json().sections as Array<{ module: string; title: string; rows: Array<{ name: string; state: string; text: string; link: string | null }> }>;
const MOD = '/api/v1/modules/outside-status';

test('off by default: no section, nothing fetched', async () => {
  assert.deepEqual(await sections(), []);
  assert.equal(calls.length, 0);
});

test('on, but nothing is fetched until an address is confirmed', async () => {
  await ctx.db.insert(settings).values({ key: 'modules.enabled', value: { 'outside-status': true, sneaky: true } });
  await ctx.modules.start();
  // Switching a module on takes a restart: its routes come with the app.
  await app.close();
  app = await buildApp(ctx, { logger: false });
  await call('POST', `${MOD}/refresh`);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls.length, 0, 'nothing confirmed: nothing asked');
  const s = (await sections()).find((x) => x.module === 'outside-status')!;
  assert.deepEqual(s.rows.map((r) => [r.name, r.state, r.link]), [['GitHub', 'unknown', null], ['Cloudflare', 'unknown', null]]);
  assert.match(s.rows[0].text, /Not checked: confirm its address/);
});

test('a confirmed address is checked: up, then an outage with its incident as plain text', async () => {
  // The fake stands in for githubstatus.com: the owner confirms an address for the endpoint "github".
  assert.equal((await call('PUT', `${MOD.replace('/outside-status', '')}/outside-status/endpoints/github`, { url: base })).statusCode, 200);
  await call('POST', `${MOD}/refresh`);
  for (let i = 0; i < 50 && !(await call('GET', `${MOD}/overview`)).json().services[0].result; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls, ['/api/v2/status.json'], 'all fine: the incidents are not asked for');
  let row = (await sections()).find((x) => x.module === 'outside-status')!.rows[0];
  assert.deepEqual([row.state, row.text, row.link], ['ok', 'All Systems Operational', `${base}/`]);

  mode = 'major';
  calls.length = 0;
  await call('POST', `${MOD}/refresh`);
  for (let i = 0; i < 50 && calls.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 100));
  row = (await sections()).find((x) => x.module === 'outside-status')!.rows[0];
  assert.equal(row.state, 'critical');
  assert.equal(row.text, 'Partial System Outage: <b>Actions</b> delayed for some', 'the incident name as text, one line');
  assert.equal((await sections()).find((x) => x.module === 'outside-status')!.rows[1].state, 'unknown', 'Cloudflare is still not asked');
});

test('a redirect is not followed, and an answer in another format is an error', async () => {
  mode = 'redirect';
  calls.length = 0;
  await call('POST', `${MOD}/refresh`);
  for (let i = 0; i < 50 && !calls.length; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 100));
  let row = (await sections()).find((x) => x.module === 'outside-status')!.rows[0];
  assert.equal(row.state, 'unknown');
  assert.match(row.text, /answered HTTP 301 \(a redirect; redirects are not followed\)/);
  assert.equal(calls.length, 1, 'only the confirmed address was asked');
  mode = 'html';
  await call('POST', `${MOD}/refresh`);
  await new Promise((r) => setTimeout(r, 200));
  row = (await sections()).find((x) => x.module === 'outside-status')!.rows[0];
  assert.match(row.text, /not JSON: is this a Statuspage status page\?/);
  mode = 'ok';
});

test('a service of the owner\'s: https only; added, it waits for its confirmation; removed again', async () => {
  assert.equal((await call('POST', `${MOD}/services`, { name: 'Plain', url: 'http://status.example.com' })).statusCode, 400);
  assert.equal((await call('POST', `${MOD}/services`, { name: 'Creds', url: 'https://u:p@status.example.com' })).statusCode, 400);
  assert.equal((await call('POST', `${MOD}/services`, { name: 'GitHub again', url: 'https://www.githubstatus.com' })).statusCode, 400, 'already listed');
  const r = await call('POST', `${MOD}/services`, { name: 'Discord', url: 'https://discordstatus.com/' });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json(), { endpoint: 'custom_discord', url: 'https://discordstatus.com' });
  const ov = (await call('GET', `${MOD}/overview`)).json();
  const d = ov.services.find((s: { endpoint: string }) => s.endpoint === 'custom_discord');
  assert.equal(d.confirmedUrl, null, 'stored, not yet confirmed: not fetched');
  assert.equal((await call('DELETE', `${MOD}/services/github`)).statusCode, 400, 'a built-in one cannot be removed');
  assert.equal((await call('DELETE', `${MOD}/services/custom_discord`)).statusCode, 200);
  assert.ok(!(await call('GET', `${MOD}/overview`)).json().services.some((s: { endpoint: string }) => s.endpoint === 'custom_discord'));
});

test('the host passes on only plain text and http or https links', async () => {
  const s = (await sections()).find((x) => x.module === 'sneaky')!;
  assert.equal(s.rows[0].name.length, 80);
  assert.equal(s.rows[0].link, null, 'javascript: is never a link');
  assert.equal(s.rows[1].state, 'unknown');
  assert.equal(s.rows[1].link, null, 'no user name or password in a link');
  assert.equal(s.rows[2].link, 'https://status.example.com/');
});

test('the parsers keep to Statuspage\'s fields', () => {
  assert.deepEqual(parseStatus('{"status":{"indicator":"minor","description":"Minor Service Outage"}}'), { indicator: 'minor', description: 'Minor Service Outage' });
  assert.throws(() => parseStatus('{"status":{"indicator":"<script>"}}'), /not in the Statuspage format/);
  assert.equal(stateOf('maintenance'), 'warning');
  assert.equal(stateOf('critical'), 'critical');
  assert.equal(parseIncidents('{"incidents":[{"name":""},{"name":"x","updated_at":"no date"}]}')[0].updatedAt, null);
  assert.equal(checkAddress('https://status.example.com/'), 'https://status.example.com');
  assert.throws(() => checkAddress('https://status.example.com/?x=1'), /without \?/);
});
