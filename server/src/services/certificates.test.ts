// Item 50: the certificate watch, end to end on 127.0.0.1. Real TLS servers with the committed
// fixtures (server/src/test/tls) stand in for a Proxmox node's API, the backup server and an address
// the owner added; the real reader reads them, wrapped to record what it was asked. Only the endpoints
// the app knows and the owner's addresses are read; pretend (fake:) ones never; a manual address is a
// host, never a URL, range or subnet; the owner's number of days; the overview line, the Status page
// reason and section; one event per certificate and stage, by mail and to a channel (fetch replaced:
// nothing leaves); a failed read keeps the last good one; the app's own certificate from its file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, settings, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { readPeerCertificate } from '../transport/tls-cert';
import { DEMO_SKIPS, periodicTasks } from '../background';
import { createCredential } from './credentials';
import { createTarget, type TargetRow } from './targets';
import { saveBackupConfig } from './backups';
import { saveMailConfig } from './mail';
import { sendPendingMail } from './notify';
import { deliverChannels } from './channels';
import { computeStatus } from './status';
import { coreStatusSections, machineStatus } from './machine-status';
import {
  addManualCertificate, certificateEndpoints, certificateOverview, checkCertificates, checkManualHost, setCertificateReader,
  type CertificateView,
} from './certificates';

const DIR = path.resolve(import.meta.dirname, '../test/tls');
const read = (f: string) => fs.readFileSync(path.join(DIR, f));
const DAY = 86400_000;

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId: string;
let node: TargetRow;
const asked: string[] = [];
const received: number[] = [];
const sockets = new Set<net.Socket>();
const servers: tls.Server[] = [];
const sent: Array<{ url: string; body: { title?: string; message?: string } }> = [];
const realFetch = globalThis.fetch;
let nodeServer: tls.Server;
let manualServer: tls.Server;
const ports = { node: 0, backup: 0, manual: 0 };

function serve(cert: string, key: string): Promise<{ server: tls.Server; port: number }> {
  const server = tls.createServer({ cert: read(cert), key: read(key) }, (s) => {
    s.on('data', (d: Buffer) => received.push(d.length));
    s.on('error', () => undefined);
  });
  server.on('tlsClientError', () => undefined);
  server.on('connection', (raw: net.Socket) => { raw.on('error', () => undefined); sockets.add(raw); raw.once('close', () => sockets.delete(raw)); });
  servers.push(server);
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: (server.address() as net.AddressInfo).port })));
}

before(async () => {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  ({ server: nodeServer, port: ports.node } = await serve('long.pem', 'long.key'));
  ports.backup = (await serve('expiring-chain.pem', 'expiring.key')).port;
  ({ server: manualServer, port: ports.manual } = await serve('expiring-chain.pem', 'expiring.key'));
  setCertificateReader(async (o) => {
    asked.push(`${o.host}:${o.port}`);
    return readPeerCertificate(o);
  });
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
  // A pretend node (never read) and one at a real address whose API port is the test server.
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  const cred = await createCredential(ctx, userId, { name: 'node token', kind: 'proxmox_token', username: 'liminal@pve!patch', tokenSecret: 'secret' });
  node = (await createTarget(ctx, userId, { name: 'pve-real', kind: 'proxmox', address: '127.0.0.1', port: 22, credentialId: cred.id, settings: { apiPort: ports.node } })).target;
  await saveBackupConfig(ctx, userId, { host: '127.0.0.1', port: ports.backup, tokenId: 'liminal@pbs!status', maxAgeDays: 7 });
  await saveMailConfig(ctx, userId, {
    enabled: true, host: 'mail.test', port: 587, security: 'starttls', username: 'homelab@mail.test', password: 'smtp-pass-8f2a71',
    verifyTls: true, from: 'Homelab <homelab@mail.test>', to: ['owner@mail.test'], baseUrl: 'http://homelab.lan:3400/',
  });
  assert.equal((await call('POST', '/api/v1/channels', { kind: 'ntfy', name: 'Phone', url: 'https://ntfy.example.org/liminal-certs' })).statusCode, 200);
});
after(async () => {
  globalThis.fetch = realFetch;
  setCertificateReader(null);
  for (const s of sockets) s.destroy();
  await app.close();
  await ctx.close();
  for (const s of servers) if (s.listening) await new Promise((r) => s.close(() => r(undefined)));
});

/** A request as the owner; signed in again when the fake clock has moved past the session. */
async function call(method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) {
  const send = () => app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });
  let res = await send();
  if (res.statusCode === 401) {
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-liminal': '1' }, payload: { username: 'owner', password: 'correct horse battery' } });
    cookie = String(login.headers['set-cookie']).split(';')[0];
    res = await send();
  }
  return res;
}
const byName = async () => new Map((await certificateOverview(ctx)).certificates.map((c) => [c.name, c] as [string, CertificateView]));
const key = (port: number) => `127.0.0.1:${port}`;

test('only the endpoints the app knows; a pretend node is left out; nothing is read before a check', async () => {
  const list = await certificateEndpoints(ctx);
  assert.deepEqual(list.map((e) => [e.source, e.name, e.key]), [['proxmox', 'pve-real', key(ports.node)], ['backup', 'Backup server', key(ports.backup)]]);
  assert.equal(list[0].targetId, node.id);
  const o = await certificateOverview(ctx);
  assert.deepEqual(o.certificates.map((c) => c.stage), ['unknown', 'unknown']);
  assert.equal(o.warnDays, 21, 'the default');
  assert.equal(asked.length, 0);
});

test('an address added by hand is one host and one port: never a URL, a range, a subnet or a pretend machine', async () => {
  const refused = ['https://nas.lan', 'nas.lan/admin', '192.168.1.0/24', 'fd00::/64', '192.168.1.1-192.168.1.20', '192.168.1.1-20', '10.0.0.*', '*.lan',
    'user@nas.lan', 'nas.lan:5001', 'fake:pve', '', '999.1.1.1', '10.0.0', 'nas lan', 'nas.lan,pve.lan', '-nas.lan', 'nas_1.lan'];
  for (const host of refused) {
    const r = await call('POST', '/api/v1/certificates/manual', { host, port: 443 });
    assert.equal(r.statusCode, 400, `${host}: ${r.body}`);
  }
  for (const port of [0, 65536, -1]) assert.equal((await call('POST', '/api/v1/certificates/manual', { host: 'nas.lan', port })).statusCode, 400, String(port));
  assert.match((await call('POST', '/api/v1/certificates/manual', { host: '10.0.0.0/8', port: 443 })).json().error, /not a range or a subnet: nothing is ever scanned/);
  // What is accepted, as it is stored (checked without adding: a name would be looked up when read).
  assert.equal(checkManualHost(' NAS.lan. '), 'nas.lan');
  assert.equal(checkManualHost('192.168.1.20'), '192.168.1.20');
  assert.equal(checkManualHost('fd00::1'), '[fd00::1]');
  assert.equal(checkManualHost('[fd00::1]'), '[fd00::1]');
  assert.equal(asked.length, 0, 'a refused address is never read');

  const ok = await call('POST', '/api/v1/certificates/manual', { host: '127.0.0.1', port: ports.manual, label: 'Test NAS' });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(ok.json().manual.map((m: { host: string; port: number; label: string }) => [m.host, m.port, m.label]), [['127.0.0.1', ports.manual, 'Test NAS']]);
  // Added and read at once, that address alone; then a full check reads exactly the three, each once.
  assert.deepEqual(asked, [key(ports.manual)]);
  assert.equal(ok.json().certificates.find((c: CertificateView) => c.name === 'Test NAS').cert.subject, 'expiring.test');
  await checkCertificates(ctx);
  assert.deepEqual(asked.slice(1).sort(), [key(ports.node), key(ports.backup), key(ports.manual)].sort());
  assert.ok(!asked.some((a) => a.startsWith('fake:')));
  assert.deepEqual(received, [], 'no server received application data');
  const dup = await call('POST', '/api/v1/certificates/manual', { host: '127.0.0.1', port: ports.node });
  assert.equal(dup.statusCode, 400);
  assert.equal(dup.json().error, 'Already watched: pve-real, a Proxmox node');
});

test('days left, issuer, names and self-signed; the owner\'s number of days decides what is close', async () => {
  const now = ctx.clock.now().getTime();
  let c = await byName();
  const pve = c.get('pve-real')!;
  assert.equal(pve.stage, 'ok');
  assert.equal(pve.daysLeft, Math.floor((Date.parse('2036-01-01T00:00:00Z') - now) / DAY));
  assert.equal(pve.cert!.selfSigned, true);
  assert.equal(pve.cert!.issuer, 'long.test');
  const backup = c.get('Backup server')!;
  assert.equal(backup.daysLeft, 23, '16 November 10:00 to 10 December');
  assert.equal(backup.stage, 'ok', '23 days is not fewer than 21');
  assert.equal(backup.cert!.selfSigned, false);
  assert.equal(backup.cert!.issuer, 'Fixture Test CA, Test fixtures');
  assert.deepEqual(backup.cert!.names, ['expiring.test', 'www.expiring.test', '127.0.0.1']);
  assert.equal(c.get('Test NAS')!.sourceLabel, 'Added by you');

  for (const warnDays of [0, 366]) assert.equal((await call('PUT', '/api/v1/certificates/settings', { warnDays })).statusCode, 400);
  assert.equal((await call('PUT', '/api/v1/certificates/settings', { warnDays: 30 })).statusCode, 200);
  c = await byName();
  assert.deepEqual([c.get('Backup server')!.stage, c.get('Test NAS')!.stage, c.get('pve-real')!.stage], ['expiring', 'expiring', 'ok']);
  assert.equal((await call('PUT', '/api/v1/certificates/settings', { warnDays: 21 })).statusCode, 200);

  ctx.clock.set('2026-11-20T00:00:00Z');
  c = await byName();
  assert.equal(c.get('Backup server')!.daysLeft, 20);
  assert.equal(c.get('Backup server')!.stage, 'expiring', 'the days count down from what was read, without a new read');
});

test('the overview says it in one line, linked to Settings, Certificates', async () => {
  const items = (await computeStatus(ctx)).items.filter((i) => i.key.startsWith('certificates_'));
  assert.equal(items.length, 1);
  assert.equal(items[0].key, 'certificates_expiring');
  assert.equal(items[0].severity, 'warning');
  assert.equal(items[0].link, '/settings#certificates');
  assert.equal(items[0].title, '2 certificates expire in fewer than 21 days');
  assert.match(items[0].detail, new RegExp(`^The backup server \\(127\\.0\\.0\\.1:${ports.backup}\\), 20 days left \\(10 Dec 2026\\)`));
  assert.match(items[0].detail, new RegExp(`Test NAS \\(127\\.0\\.0\\.1:${ports.manual}\\), 20 days left`));
});

test('the Status page: a reason on the node\'s row; the others in a section of their own', async () => {
  let row = (await machineStatus(ctx)).rows.find((r) => r.key === `target:${node.id}`)!;
  assert.ok(row.reasons.some((r) => r.state === 'ok' && /^Its API certificate is valid for \d+ days more$/.test(r.text)), JSON.stringify(row.reasons));
  // The node's certificate renewed into one that expires soon: read again.
  nodeServer.setSecureContext({ cert: read('expiring-chain.pem'), key: read('expiring.key') });
  await checkCertificates(ctx);
  row = (await machineStatus(ctx)).rows.find((r) => r.key === `target:${node.id}`)!;
  assert.equal(row.state, 'attention');
  assert.equal(row.label, 'Certificate expires');
  assert.match(row.reasons[0].text, /^Its API certificate expires in 20 days, fewer than the 21 days you set$/);
  assert.equal(row.reasons[0].at, '2026-12-10T00:00:00.000Z');
  assert.equal(row.reasons[0].when, 'expires');

  const sections = await coreStatusSections(ctx);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].title, 'Certificates');
  assert.equal(sections[0].link, '/settings#certificates');
  assert.deepEqual(sections[0].rows.map((r) => [r.name, r.state, r.label]), [['Backup server', 'warning', 'expires soon'], ['Test NAS', 'warning', 'expires soon']]);
  assert.equal(sections[0].rows[0].text, `127.0.0.1:${ports.backup}: 20 days left; issued by Fixture Test CA, Test fixtures`);
  assert.deepEqual([sections[0].rows[0].at, sections[0].rows[0].when], ['2026-12-10T00:00:00.000Z', 'until'], 'the time beside the text, for the browser to show');
  const page = (await call('GET', '/api/v1/status/machines')).json();
  assert.equal(page.sections[0].title, 'Certificates', 'on the page and the wall view, before the modules\' sections');
});

test('told once per certificate and stage, by mail and to the channels', async () => {
  const count = async (type: string) => (await ctx.db.select().from(events).where(eq(events.type, type))).length;
  assert.equal(await count('certificate_expiring'), 3, 'the node, the backup server and the address added by hand');
  await checkCertificates(ctx);
  await checkCertificates(ctx);
  assert.equal(await count('certificate_expiring'), 3, 'not again');
  const [e] = await ctx.db.select().from(events).where(eq(events.targetId, node.id));
  assert.equal(e.title, 'pve-real: certificate expires in 20 days');
  assert.match(e.body, /^The certificate of pve-real \(Proxmox node\) expires on 10 Dec 2026, 00:00 UTC, in 20 days: fewer than the 21 days set in Settings, Certificates\. Issued by Fixture Test CA, Test fixtures for expiring\.test, www\.expiring\.test, 127\.0\.0\.1\. Renew it on the node/);
  assert.match(e.body, /Certificates: http:\/\/homelab\.lan:3400\/settings#certificates$/);

  ctx.clock.advance(60_000);
  const mail = await sendPendingMail(ctx);
  assert.equal(mail.sent, 3);
  const m = ctx.mailer.sent.find((x) => /certificates about to expire/.test(x.subject))!;
  assert.ok(m, ctx.mailer.sent.map((x) => x.subject).join());
  assert.match(m.subject, /3 certificates about to expire$/);
  assert.match(m.text, /Test NAS: certificate expires in 20 days/);
  const ch = await deliverChannels(ctx);
  assert.equal(ch.sent, 3);
  const post = sent.find((s) => s.url.startsWith('https://ntfy.example.org'))!;
  assert.equal(post.body.title, '3 certificates about to expire');
  assert.match(post.body.message!, /Backup server: certificate expires in 20 days/);

  // Expired: one more event each, critical; the stage before is not told again.
  ctx.clock.set('2026-12-10T00:00:01Z');
  await checkCertificates(ctx);
  await checkCertificates(ctx);
  assert.equal(await count('certificate_expired'), 3);
  assert.equal(await count('certificate_expiring'), 3);
  const expired = await ctx.db.select().from(events).where(eq(events.type, 'certificate_expired'));
  assert.ok(expired.every((x) => x.severity === 'critical' && /: certificate expired$/.test(x.title)));
  sent.length = 0;
  await deliverChannels(ctx);
  assert.equal(sent[0]?.body.title, '3 certificates expired');
  const items = (await computeStatus(ctx)).items.filter((i) => i.key.startsWith('certificates_'));
  assert.deepEqual(items.map((i) => [i.key, i.severity, i.title]), [['certificates_expired', 'critical', '3 certificates have expired']]);
  assert.match(items[0].detail, /^The backup server \(127\.0\.0\.1:\d+\), expired today \(10 Dec 2026\), pve-real \(Proxmox node\), expired today/, 'a machine\'s name is never changed');
  const row = (await machineStatus(ctx)).rows.find((r) => r.key === `target:${node.id}`)!;
  assert.deepEqual([row.state, row.label], ['problem', 'Certificate expired']);
  assert.equal((await byName()).get('Backup server')!.daysLeft, 0);
});

test('a failed read keeps the last good certificate with its time, and says so; a day later the overview does too', async () => {
  for (const s of sockets) s.destroy();
  await new Promise((r) => manualServer.close(() => r(undefined)));
  const goodAt = (await byName()).get('Test NAS')!.certAt!;
  ctx.clock.advance(3600_000);
  await checkCertificates(ctx);
  let nas = (await byName()).get('Test NAS')!;
  assert.equal(nas.ok, false);
  assert.match(nas.error!, new RegExp(`Connection refused on 127\\.0\\.0\\.1:${ports.manual}`));
  assert.equal(nas.cert!.subject, 'expiring.test', 'what was read before stays');
  assert.equal(nas.certAt, goodAt);
  assert.equal(nas.failingSince, nas.checkedAt);
  assert.equal(nas.stage, 'expired', 'judged on the last certificate read');
  const firstFailure = nas.failingSince;
  assert.ok(!(await computeStatus(ctx)).items.some((i) => i.key === 'certificates_unread'), 'not after one hour');

  ctx.clock.advance(25 * 3600_000);
  await checkCertificates(ctx);
  nas = (await byName()).get('Test NAS')!;
  assert.equal(nas.failingSince, firstFailure, 'failing since the first failure');
  const line = (await computeStatus(ctx)).items.find((i) => i.key === 'certificates_unread')!;
  assert.equal(line.title, '1 certificate could not be read for more than a day');
  assert.match(line.detail, /Test NAS \(127\.0\.0\.1:\d+\): Connection refused .* What was read before is still shown, with its date\./);
  const row = (await coreStatusSections(ctx))[0].rows.find((r) => r.name === 'Test NAS')!;
  assert.match(row.text, /; the last check failed: Connection refused/);

  // While its server does not answer, the certificate read before is still judged and told (here: told
  // again only because its event was removed for the test), saying the check failed.
  await ctx.db.delete(events).where(eq(events.title, 'Test NAS: certificate expired'));
  await checkCertificates(ctx);
  const [told] = await ctx.db.select().from(events).where(eq(events.title, 'Test NAS: certificate expired'));
  assert.match(told.body, /The last check failed \(Connection refused on 127\.0\.0\.1:\d+\); this is the certificate read 10 Dec 2026, 00:00 UTC\./);
});

test('the app\'s own certificate is read from its file, without a connection', async () => {
  ctx.cfg.tls = { cert: path.join(DIR, 'long.pem'), key: path.join(DIR, 'long.key') };
  const before = asked.length;
  await checkCertificates(ctx);
  assert.equal(asked.length - before, 3, 'the three addresses; the own certificate is not connected to');
  const self = (await byName()).get('This app')!;
  assert.deepEqual([self.source, self.host, self.port, self.ok], ['self', null, null, true]);
  assert.equal(self.cert!.subject, 'long.test');
  assert.equal(self.cert!.selfSigned, true);
  assert.equal(self.stage, 'ok');
  ctx.cfg.tls = { cert: path.join(DIR, 'missing.pem'), key: path.join(DIR, 'long.key') };
  await checkCertificates(ctx);
  const gone = (await byName()).get('This app')!;
  assert.equal(gone.ok, false);
  assert.match(gone.error!, /The certificate file .*missing\.pem cannot be read \(ENOENT\)/);
  assert.equal(gone.cert!.subject, 'long.test', 'the last good one is kept');
  ctx.cfg.tls = null;
  await checkCertificates(ctx);
  assert.ok(!(await byName()).has('This app'), 'no TLS, no own certificate');
});

test('removing an address removes its result; the demo and pretend addresses read nothing', async () => {
  const id = (await certificateOverview(ctx)).manual[0].id;
  assert.equal((await call('DELETE', `/api/v1/certificates/manual/${id}`)).statusCode, 200);
  await checkCertificates(ctx);
  assert.deepEqual((await certificateEndpoints(ctx)).map((e) => e.source), ['proxmox', 'backup']);
  const [state] = await ctx.db.select().from(settings).where(eq(settings.key, 'state:certificates.results'));
  assert.deepEqual(Object.keys(state.value as object).sort(), [key(ports.node), key(ports.backup)].sort());

  // A pretend address that reached the stored list some other way is still never read.
  await ctx.db.update(settings).set({ value: [{ id: '00000000-0000-4000-8000-000000000001', host: 'fake:nas', port: 443, label: '', addedAt: ctx.clock.now().toISOString() }] }).where(eq(settings.key, 'certificates.manual'));
  assert.ok(!(await certificateEndpoints(ctx)).some((e) => e.host?.startsWith('fake:')));

  // The demo: its task is left out, and a check or an addition reads nothing.
  assert.ok(periodicTasks().some((t) => t.name === 'certificates'));
  assert.ok(DEMO_SKIPS.has('certificates'));
  const before = asked.length;
  ctx.cfg.demo = true;
  try {
    await checkCertificates(ctx);
    await assert.rejects(addManualCertificate(ctx, userId, { host: '127.0.0.1', port: 9 }), /The demo reads no certificates/);
  } finally {
    ctx.cfg.demo = false;
  }
  assert.equal(asked.length, before);
  assert.deepEqual(received, [], 'no server ever received application data');
});
