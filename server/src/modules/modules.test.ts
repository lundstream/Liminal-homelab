// Item 15: the module boundary. A module is loaded only when valid, entitled and
// enabled; a disabled one adds nothing; everything it does is checked against its
// manifest; it stores and finds only its own records; it reaches targets through
// the executor and the network only through endpoints the owner configured, with
// keys it never sees.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, findings, moduleRecords, pendingUpdates, settings, updateFixes, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { jobType } from '../jobs/engine';
import { buildWeeklyReport, sendPendingMail } from '../services/notify';
import { saveMailConfig } from '../services/mail';
import { MODULE_API_VERSION, ModulePermissionError, ModuleRequestError, type ModuleApi, type ModuleDefinition, type ModuleManifest } from './api';

const manifest = (over: Partial<ModuleManifest> = {}): ModuleManifest => ({
  id: 'sample', name: 'Sample', version: '1.0.0', type: 'analysis', description: 'A test module',
  apiVersion: MODULE_API_VERSION, permissions: ['targets.read', 'findings.write', 'findings.read', 'findings.rate', 'events.emit', 'mail.weekly', 'net.endpoints', 'jobs.run', 'targets.state', 'ui.overview', 'updates.read', 'updates.annotate'], license: '',
  ...over,
});

let sampleApi: ModuleApi;
let migrationRuns = 0;
const sample: ModuleDefinition = {
  manifest: manifest(),
  register(api) {
    sampleApi = api;
    api.migrations([{ id: '001-index', async up(m) {
      migrationRuns++;
      await m.index('notes', 'targetId');
    } }]);
    api.route({ method: 'GET', path: '/hello', handler: async (req) => ({ hello: req.userId ? 'owner' : 'nobody' }) });
    api.route({ method: 'POST', path: '/fail', handler: async () => { throw new ModuleRequestError(409, 'Not now'); } });
    api.page({ path: '', title: 'Sample', nav: true });
    api.background({ name: 'tick', intervalMs: 60_000, run: async () => undefined });
    api.weeklySection(async () => ({ title: 'Sample notes', lines: ['- one thing to look at'], attention: true }));
    api.overviewCard(async () => ({ title: 'Sample', tone: 'warning', headline: 'One thing to look at', detail: 'Found today.', action: 'Look at it.', link: { label: 'Open Sample', page: '' }, at: new Date('2026-11-24T10:00:00Z') }));
    api.overviewCard(async () => {
      throw new Error('this card is broken');
    });
    api.jobType({
      name: 'echo', title: 'Echo',
      steps: [{ key: 'say', title: 'Say', inDryRun: true, async run(s) { await s.io.log(`echo for ${s.target.name}`); } }],
      finish: () => ({ status: 'succeeded', summary: 'echoed' }),
    });
  },
};
const other: ModuleDefinition = { manifest: manifest({ id: 'other', name: 'Other', permissions: [] }), register(api) { otherApi = api; } };
let otherApi: ModuleApi;
const broken: ModuleDefinition = { manifest: manifest({ id: 'broken', apiVersion: 99 }), register() {} };
const disabledOne: ModuleDefinition = {
  manifest: manifest({ id: 'off', name: 'Off' }),
  register(api) {
    api.route({ method: 'GET', path: '/hello', handler: async () => ({ off: true }) });
    api.background({ name: 'tick', intervalMs: 1000, run: async () => undefined });
    api.overviewCard(async () => ({ title: 'Off', tone: 'critical', headline: 'Must never show' }));
  },
};

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId: string;
let targetId: string;

before(async () => {
  ctx = await createTestContext({}, [], [sample, other, broken, disabledOne]);
  seedDemoWorld(ctx.world);
  // Enabled before the start, as an owner would have done before a restart.
  await ctx.db.insert(settings).values({ key: 'modules.enabled', value: { sample: true, other: true, broken: true } });
  await ctx.modules.start();
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
  targetId = (await addFakeTarget(ctx, userId, 'linux', 'docker01')).id;
});
after(async () => {
  await app.close();
  await ctx.close();
});

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

test('only valid, enabled modules load; a disabled one adds nothing', async () => {
  const res = await call('GET', '/api/v1/modules');
  assert.equal(res.statusCode, 200);
  const byId = Object.fromEntries(res.json().modules.map((m: { manifest: { id: string } }) => [m.manifest.id, m]));
  assert.equal(byId.sample.active, true);
  assert.equal(byId.sample.entitled, true);
  assert.deepEqual(byId.sample.pages, [{ path: '', title: 'Sample', nav: true }]);
  assert.equal(byId.broken.active, false);
  assert.match(byId.broken.problem, /module API version 99/);
  assert.equal(byId.off.active, false);
  assert.equal(byId.off.enabled, false);

  assert.equal((await call('GET', '/api/v1/modules/sample/hello')).json().hello, 'owner');
  assert.equal((await call('GET', '/api/v1/modules/off/hello')).statusCode, 404, 'a disabled module has no routes');
  assert.deepEqual(ctx.modules.tasks().map((t) => t.name), ['module:sample:tick']);
  assert.equal(jobType('sample.echo').title, 'Echo');
  assert.throws(() => jobType('off.echo'));

  const refused = await call('PUT', '/api/v1/modules/broken/enabled', { enabled: true });
  assert.equal(refused.statusCode, 409);
  const later = await call('PUT', '/api/v1/modules/off/enabled', { enabled: true });
  assert.equal(later.json().restartNeeded, true, 'enabling applies at the next start');
});

test('item 22: a loaded module contributes its overview card; a disabled one and a failing card add nothing', async () => {
  const res = await call('GET', '/api/v1/overview/cards');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().cards, [{
    module: 'sample', moduleName: 'Sample', title: 'Sample', tone: 'warning', headline: 'One thing to look at', detail: 'Found today.',
    action: 'Look at it.', link: { label: 'Open Sample', to: '/m/sample' }, at: '2026-11-24T10:00:00.000Z',
  }]);
  assert.throws(() => otherApi.overviewCard(async () => null), ModulePermissionError, 'the card needs ui.overview in the manifest');
});

test('a module route answers with the status it chose, and module routes need a session', async () => {
  const res = await call('POST', '/api/v1/modules/sample/fail', {});
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'Not now');
  const anon = await app.inject({ method: 'GET', url: '/api/v1/modules/sample/hello' });
  assert.equal(anon.statusCode, 401);
});

test('every capability is checked against the manifest', async () => {
  await assert.rejects(otherApi.targets.list(), ModulePermissionError);
  await assert.rejects(otherApi.emit({ type: 'x', severity: 'info', title: 't', body: 'b' }), ModulePermissionError);
  await assert.rejects(otherApi.http.request('ai', {}), ModulePermissionError);
  await assert.rejects(sampleApi.targets.collectLogs(targetId, { since: new Date(), until: new Date(), maxLines: 1, maxBytes: 1, timeoutMs: 1 }), ModulePermissionError);
  assert.throws(() => otherApi.jobType({ name: 'x', title: 'x', steps: [], finish: () => ({ status: 'succeeded', summary: '' }) }), ModulePermissionError);
  // Item 16.3: running work on targets and storing files are permissions too.
  assert.throws(() => otherApi.actionSource({ name: 'pkg', title: 'Pkg', list: async () => [], get: async () => null }), ModulePermissionError);
  await assert.rejects(otherApi.files.info('00000000-0000-4000-8000-000000000000'), ModulePermissionError);
  // D-191: attaching a public rating to a CVE is a permission of its own.
  await assert.rejects(otherApi.findings.rate([{ vulnId: 'CVE-2024-3094', severity: 'LOW', source: 'me' }]), ModulePermissionError);
});

test('findings.rate: only CVE ids and sane values; findings.known gives the rating beside the scanner\'s severity', async () => {
  await assert.rejects(sampleApi.findings.rate([{ vulnId: 'KB5027690', severity: 'HIGH', source: 'NVD' }]), /Only CVE ids/);
  await assert.rejects(sampleApi.findings.rate([{ vulnId: 'CVE-2024-3094', severity: 'HIGH', score: 11, source: 'NVD' }]), /0 to 10/);
  await assert.rejects(sampleApi.findings.rate([{ vulnId: 'CVE-2024-3094', severity: 'HIGH', source: ' ' }]), /short source/);
  await assert.rejects(sampleApi.findings.rate([{ vulnId: 'CVE-2024-3094', severity: 'SEVERE' as 'HIGH', source: 'NVD' }]), /Unknown severity/);
  assert.equal(await sampleApi.findings.rate([{ vulnId: 'CVE-2024-3094', severity: 'CRITICAL', score: 10, source: 'NVD', summary: '  xz\n backdoor ' }]), 1);
  assert.equal(await sampleApi.findings.rate([{ vulnId: 'CVE-2024-3094', severity: 'CRITICAL', score: 10, source: 'NVD', summary: 'xz backdoor' }]), 1, 'again: replaced, not added');
  const now = ctx.clock.now();
  await ctx.db.insert(findings).values({ targetId, subject: '', source: 'apt', vulnId: 'CVE-2024-3094', pkg: 'xz-utils', installedVersion: '5.6.0', fixedVersion: '5.6.1', severity: 'MEDIUM', fixAvailable: true, title: 'xz', firstSeenAt: now, lastSeenAt: now });
  const known = (await sampleApi.findings.known()).find((f) => f.vulnId === 'CVE-2024-3094')!;
  assert.equal(known.severity, 'MEDIUM', 'the scanner\'s own');
  assert.deepEqual({ ...known.rating, updatedAt: undefined }, { severity: 'CRITICAL', score: 10, source: 'NVD', summary: 'xz backdoor', updatedAt: undefined });
  await ctx.db.delete(findings).where(eq(findings.vulnId, 'CVE-2024-3094'));
});

test('migrations run once and add the index', async () => {
  assert.equal(migrationRuns, 1);
  await ctx.modules.start().catch(() => undefined);
  const idx = await ctx.db.execute(`SELECT indexname FROM pg_indexes WHERE tablename = 'module_records' AND indexname LIKE 'mod_sample_notes_targetid%'`);
  assert.equal(idx.rows.length, 1);
});

test('a module stores and finds only its own records', async () => {
  await sampleApi.store.put('notes', { targetId, text: 'first' });
  await sampleApi.store.put('notes', { targetId, text: 'keyed v1' }, { key: 'k1' });
  await sampleApi.store.put('notes', { targetId, text: 'keyed v2' }, { key: 'k1' });
  await otherApi.store.put('notes', { targetId, text: 'from other' });
  const mine = await sampleApi.store.find<{ text: string }>('notes', { where: { targetId } });
  assert.deepEqual(mine.map((r) => r.data.text).sort(), ['first', 'keyed v2']);
  assert.equal((await sampleApi.store.get<{ text: string }>('notes', 'k1'))?.data.text, 'keyed v2');
  assert.equal((await otherApi.store.find('notes')).length, 1);
  assert.equal(await sampleApi.store.remove('notes', { key: 'k1' }), 1);
  await assert.rejects(sampleApi.store.find("notes'; drop table users; --"), /lower case/);
  const rows = await ctx.db.select().from(moduleRecords).where(eq(moduleRecords.moduleId, 'sample'));
  assert.equal(rows.length, 1);
});

test('findings land beside the core ones, and a material change reopens an acknowledged one', async () => {
  const f = await sampleApi.findings.report({ targetId, key: 'p1', title: 'Disk errors', severity: 'HIGH', details: { why: 'x' } });
  assert.equal(f.acknowledged, false);
  const [row] = await ctx.db.select().from(findings).where(and(eq(findings.source, 'sample'), eq(findings.vulnId, 'p1')));
  assert.equal(row.title, 'Disk errors');
  await ctx.db.update(findings).set({ ackAt: ctx.clock.now(), ackBy: userId, ackReason: 'known' }).where(eq(findings.id, row.id));
  assert.equal((await sampleApi.findings.report({ targetId, key: 'p1', title: 'Disk errors', severity: 'HIGH', details: {} })).acknowledged, true);
  assert.equal((await sampleApi.findings.report({ targetId, key: 'p1', title: 'Disk errors', severity: 'HIGH', details: {} }, { reopen: true })).acknowledged, false);
  await sampleApi.findings.report({ targetId, key: 'p2', title: 'Other', severity: 'LOW', details: {} });
  assert.equal(await sampleApi.findings.resolveOthers(targetId, ['p2']), 1);
  const open = await sampleApi.findings.list({ targetId, open: true });
  assert.deepEqual(open.map((x) => x.key), ['p2']);
});

test('endpoints: set by the owner, the key injected by the core, never readable, and requests stay on the endpoint', async () => {
  const seen: Array<{ url: string; key: string | undefined }> = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url ?? '', key: req.headers['x-api-key'] as string | undefined });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  try {
    const put = await call('PUT', '/api/v1/modules/sample/endpoints/ai', { url: `http://127.0.0.1:${port}/v1`, secret: 'sk-test-key-123456' });
    assert.equal(put.statusCode, 200, put.body);
    assert.equal(put.body.includes('sk-test'), false);
    const list = await call('GET', '/api/v1/modules/sample/endpoints');
    assert.deepEqual(list.json().endpoints, [{ name: 'ai', url: `http://127.0.0.1:${port}/v1`, hasSecret: true }]);
    const [stored] = await ctx.db.select().from(settings).where(eq(settings.key, 'module:sample:endpoint:ai'));
    assert.equal(JSON.stringify(stored.value).includes('sk-test'), false, 'the key is sealed');

    assert.deepEqual(await sampleApi.http.endpoint('ai'), { name: 'ai', url: `http://127.0.0.1:${port}/v1`, hasSecret: true });
    const res = await sampleApi.http.request('ai', { method: 'POST', path: '/chat', body: '{}', secretHeader: { header: 'x-api-key' } });
    assert.equal(res.status, 200);
    assert.deepEqual(seen.at(-1), { url: '/v1/chat', key: 'sk-test-key-123456' });

    // On an endpoint with a path, any path stays below it; on a bare one, a protocol-relative path would leave: refused.
    await sampleApi.http.request('ai', { path: '//example.org/x' });
    assert.equal(seen.at(-1)!.url, '/v1//example.org/x');
    await call('PUT', '/api/v1/modules/sample/endpoints/bare', { url: `http://127.0.0.1:${port}` });
    await assert.rejects(sampleApi.http.request('bare', { path: '//example.org/x' }), /must stay on/);
    await assert.rejects(sampleApi.http.request('bare', { path: 'relative' }), /must start with/);
    await assert.rejects(sampleApi.http.request('nope', {}), /not set up/);
    const bad = await call('PUT', '/api/v1/modules/sample/endpoints/ai2', { url: 'file:///etc/passwd' });
    assert.equal(bad.statusCode, 400);
  } finally {
    server.close();
  }
});

test('events are namespaced and mailed at once when asked; weekly sections join the weekly mail', async () => {
  await saveMailConfig(ctx, userId, {
    enabled: true, host: 'mail.test', port: 587, security: 'starttls', username: '', password: null, verifyTls: true,
    from: 'homelab@mail.test', to: ['owner@mail.test'], baseUrl: '',
  });
  await sendPendingMail(ctx);
  ctx.mailer.clear();
  await sampleApi.emit({ type: 'high_finding', severity: 'critical', title: 'docker01: disk errors', body: 'Seen 40 times', targetId, mailNow: true });
  await sampleApi.emit({ type: 'note', severity: 'info', title: 'quiet', body: 'weekly only' });
  const rows = await ctx.db.select().from(events).where(eq(events.type, 'sample.high_finding'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mailNow, true);
  await sendPendingMail(ctx);
  assert.deepEqual(ctx.mailer.sent.map((m) => m.subject.replace(/^\[\S+\] /, '')), ['docker01: disk errors']);

  const now = ctx.clock.now();
  const report = await buildWeeklyReport(ctx, new Date(now.getTime() - 7 * 86400_000), now);
  assert.match(report.text, /SAMPLE NOTES \(Sample\)\n- one thing to look at/);
  assert.equal(report.fine, false, 'a module section that needs attention makes the week not fine');
});

test('module jobs run through the engine with the module target view', async () => {
  const { jobId } = await sampleApi.createJob({ type: 'echo', targetId, dryRun: true, userId });
  const { JobRunner } = await import('../jobs/engine');
  await new JobRunner(ctx, { pollScale: 0 }).drain();
  const { jobs, jobLogs } = await import('../db/schema');
  const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
  assert.equal(j.type, 'sample.echo');
  assert.equal(j.status, 'succeeded');
  const logs = await ctx.db.select().from(jobLogs).where(eq(jobLogs.jobId, jobId));
  assert.ok(logs.some((l) => l.message === 'echo for docker01'));
});

test('item 47: what a pending update fixes is kept whole, CVE ids only, and only with the permission', async () => {
  const now = new Date();
  const [u] = await ctx.db.insert(pendingUpdates).values({ targetId, name: 'linux-image-cloud-amd64', newVersion: '6.12.118-1', currentVersion: '6.12.41-1', security: true, firstSeenAt: now, lastSeenAt: now }).returning();
  // A kernel update on the lab fixed 7577 CVEs by Debian's tracker; a cap of 5000 cut it short once.
  const many = Array.from({ length: 8000 }, (_, i) => `CVE-2026-${String(100000 + i)}`);
  const n = await sampleApi.updates.annotate([{ pendingUpdateId: u.id, cves: [...many, 'TEMP-0001-A', 'not a cve'], kev: ['CVE-2026-100007', 'CVE-1999-0001'], source: 'Debian security tracker', fetchedAt: now.toISOString() }]);
  assert.equal(n, 1);
  const [row] = await ctx.db.select().from(updateFixes).where(eq(updateFixes.pendingUpdateId, u.id));
  assert.equal(row.cves.length, 8000);
  assert.deepEqual(row.kev, ['CVE-2026-100007'], 'only CVEs the update fixes can be marked known exploited');
  const pending = (await sampleApi.updates.pending()).find((m) => m.targetId === targetId)!;
  assert.ok(pending.updates.some((x) => x.id === u.id));
  // An empty list takes the statement back.
  await sampleApi.updates.annotate([{ pendingUpdateId: u.id, cves: [], kev: [], source: 'Debian security tracker', fetchedAt: now.toISOString() }]);
  assert.equal((await ctx.db.select().from(updateFixes).where(eq(updateFixes.pendingUpdateId, u.id))).length, 0);
  await assert.rejects(otherApi.updates.annotate([]), ModulePermissionError);
  await assert.rejects(otherApi.updates.pending(), ModulePermissionError);
});
