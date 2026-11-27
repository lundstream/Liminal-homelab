// Item 44 (D-206): the demo. What only the environment turns on, the database it refuses, the story
// it tells, what a visitor may and may not do, and that it reaches nothing outside itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import dns from 'node:dns';
import childProcess from 'node:child_process';
import { spawn } from 'node:child_process';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { createTestContext, TEST_DATABASE_URL, type TestContext } from '../test/helpers';
import { loadConfig } from '../config';
import { buildApp } from '../http/app';
import { createProviderRegistry, type ProviderRegistry } from '../providers/registry';
import { seedDemoHome, demoPacing } from '../providers/fake/demo-home';
import { createExecutorRegistry } from '../executors/registry';
import { CoreExecutor } from '../executors/core';
import { events, jobs, pendingUpdates, targets, users } from '../db/schema';
import { getState } from '../services/settings';
import { computeStatus } from '../services/status';
import { selfState } from '../services/self-state';
import { JobRunner, TERMINAL } from '../jobs/engine';
import { PATCH } from '../jobs/patch';
import type { AppContext } from '../context';
import { DEMO_PASSWORD, DEMO_USER, prepareDemoDatabase, refuseDemoDatabase, seedDemo } from './seed';
import { DEMO_ACTION_REFUSED, DEMO_LOCKOUT_REFUSED, demoAllowList, demoAllows } from './policy';
import crypto from 'node:crypto';
import { DEMO_REFUSED, databaseEndpoint, installNetworkGuard } from './guard';
import { DemoScanner } from './scanner';
import { DEFAULTS as SETTING_DEFAULTS } from '../services/settings';
import { certificateEndpoints, certificateOverview, checkCertificates } from '../services/certificates';
import { machineStatus } from '../services/machine-status';

let ctx: TestContext;
let live: AppContext & { clock: TestContext['clock'] };
let registry: ProviderRegistry;
let app: FastifyInstance;
let cookie = '';
// What the database checks said before the demo made its story (the tests share one database).
const early: {
  fresh?: string; real?: Error; notMarked?: boolean; usersLeft?: number; unfinished?: Error; other?: Error; otherTables?: string[]; migrationsBefore?: number; migrationsAfter?: number;
} = {};

const emptyDatabase = (c: TestContext) => c.db.$client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE;');
const tablesOf = async (c: TestContext) => (await c.db.$client.query<{ t: string }>(
  `SELECT table_schema || '.' || table_name AS t FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`,
)).rows.map((r) => r.t);

before(async () => {
  ctx = await createTestContext({ demo: true, devFakes: false });
  // Another program's database (one table of its own): refused, and no table of the app's added to it.
  await emptyDatabase(ctx);
  await ctx.db.$client.query('CREATE TABLE public.other_app (x int)');
  early.other = await prepareDemoDatabase(ctx.db).then(() => undefined, (e: Error) => e);
  early.otherTables = await tablesOf(ctx);
  // An empty database: the demo migrates it and uses it.
  await emptyDatabase(ctx);
  early.fresh = await prepareDemoDatabase(ctx.db);
  // A real installation whose setup never finished (the schema, no user yet): refused, not migrated again.
  early.migrationsBefore = Number((await ctx.db.$client.query('SELECT count(*) AS n FROM drizzle.__drizzle_migrations')).rows[0].n);
  await ctx.db.$client.query('DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations)');
  early.unfinished = await prepareDemoDatabase(ctx.db).then(() => undefined, (e: Error) => e);
  early.migrationsAfter = Number((await ctx.db.$client.query('SELECT count(*) AS n FROM drizzle.__drizzle_migrations')).rows[0].n);
  await emptyDatabase(ctx);
  await prepareDemoDatabase(ctx.db);
  // And one with a user.
  const [owner] = await ctx.db.insert(users).values({ username: 'owner', passwordHash: 'x' }).returning();
  early.real = await prepareDemoDatabase(ctx.db).then(() => undefined, (e: Error) => e);
  early.usersLeft = (await ctx.db.select().from(users)).length;
  early.notMarked = await refuseDemoDatabase(ctx.db).then(() => true, () => false);
  await ctx.db.delete(users).where(eq(users.id, owner.id));
  registry = createProviderRegistry({ fakes: 'demo' });
  seedDemoHome(registry.world!);
  await seedDemo(ctx, registry, ctx.clock.now());
  demoPacing(registry.world!, 0);
  live = { ...ctx, executors: createExecutorRegistry(ctx.db, [new CoreExecutor(ctx, registry)]), scanner: new DemoScanner() } as typeof live;
  app = await buildApp(live, { logger: false });
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-liminal': '1' }, payload: { username: DEMO_USER, password: DEMO_PASSWORD } });
  assert.equal(res.statusCode, 200, res.body);
  cookie = String(res.headers['set-cookie']).split(';')[0];
});
after(async () => {
  await app.close();
  await ctx.close();
});

const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });
const target = async (name: string) => (await live.db.select().from(targets).where(eq(targets.name, name)))[0];

test('only the process environment turns the demo on; no setting can', () => {
  assert.equal(loadConfig({ NODE_ENV: 'production', LIMINAL_DEMO: '1' }).demo, true);
  assert.equal(loadConfig({ NODE_ENV: 'production' }).demo, false);
  assert.equal(loadConfig({ NODE_ENV: 'production', LIMINAL_DEMO: 'true' }).demo, false, 'only the exact value 1');
  const devBoth = loadConfig({ NODE_ENV: 'development', LIMINAL_DEMO: '1', LIMINAL_DEV_FAKES: '1' });
  assert.equal(devBoth.devFakes, false, 'the demo has fakes of its own, never by address beside real providers');
  // No setting in the database names the demo: the UI has nothing to switch.
  assert.deepEqual(Object.keys(SETTING_DEFAULTS).filter((k) => /demo/i.test(k)), []);
});

test('the demo refuses a database that holds a real installation, and a normal start refuses the demo\'s', async () => {
  assert.equal(early.fresh, 'fresh', 'an empty database is fine');
  assert.match(String(early.real?.message), /holds a real installation/);
  assert.equal(early.usersLeft, 1, 'nothing was removed');
  // Found by the review in item 51: refused before any migration, so a refused database keeps its schema.
  assert.match(String(early.unfinished?.message), /holds a real installation/, 'an installation without a user is not empty');
  assert.equal(early.migrationsAfter, (early.migrationsBefore ?? 0) - 1, 'the missing migration was not applied');
  assert.match(String(early.other?.message), /another program's tables/);
  assert.deepEqual(early.otherTables, ['public.other_app'], 'another program\'s database got no table of the app');
  assert.equal(early.notMarked, true, 'a normal start accepts a database the demo never made');
  // This test's database was made by the demo: a normal start refuses it.
  assert.ok(await getState(ctx, 'demo.database'));
  await assert.rejects(refuseDemoDatabase(ctx.db), /made by the demo/);
});

test('the history tells the story: good patches, a rollback, held versions, an approval, a missed deadline', async () => {
  const all = await live.db.select().from(jobs);
  const of = async (name: string) => {
    const id = (await target(name)).id;
    return all.filter((j) => j.targetId === id).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  };
  const real = (js: typeof all) => js.filter((j) => !j.dryRun);
  assert.deepEqual(real(await of('files01')).map((j) => j.status), ['succeeded']);
  assert.deepEqual(real(await of('docker01')).map((j) => j.status), ['succeeded']);
  assert.deepEqual(real(await of('dns01')).map((j) => j.status), ['succeeded']);
  const git = real(await of('git01'));
  assert.deepEqual(git.map((j) => j.status), ['rolled_back']);
  assert.match(String(git[0].summary), /failed health check; healthy again/);
  const held = await live.db.select().from(pendingUpdates).where(eq(pendingUpdates.targetId, (await target('git01')).id));
  assert.ok(held.length > 0 && held.every((u) => u.heldAt), 'the rolled-back versions are held back');
  const containers = real(await of('docker01 containers'));
  assert.deepEqual(containers.map((j) => `${j.subject} ${j.status}`), ['nginx-proxy succeeded']);
  const dc = (await of('dc01')).filter((j) => !j.dryRun).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  assert.deepEqual(dc.map((j) => j.status), ['succeeded', 'awaiting_approval'], 'one approved and done, one waiting now');
  // The history is in the past, by the story's clock.
  const files = real(await of('files01'))[0];
  assert.ok(ctx.clock.now().getTime() - files.createdAt.getTime() > 15 * 86400_000);
  assert.ok(all.every((j) => j.createdAt.getTime() <= ctx.clock.now().getTime()));
  // The overview names what the story left for the owner.
  const status = JSON.stringify(await computeStatus(live));
  assert.match(status, /approval/i);
  assert.match(status, /deadline/i);
  assert.match(status, /rolled back/i);
  assert.ok((await live.db.select().from(events).where(eq(events.type, 'rollback_performed'))).length >= 1);
  // Nothing it cannot do is asked of the visitor: no mail to set up, no scan of its own image promised.
  assert.doesNotMatch(status, /Mail is not set up/);
  const self = await selfState(live);
  assert.match(self.verdict.headline, /Not in the demo/);
  // Item 60: the pretend home shows the changes. git01 passed its check after the rollback: healthy first, the
  // rollback after it, in one short sentence with the whole text kept.
  const gitRow = (await machineStatus(live)).rows.find((r) => r.name === 'git01')!;
  assert.equal(gitRow.state, 'ok');
  const rb = gitRow.reasons.find((r) => r.label === 'Rolled back')!;
  assert.equal(rb.about, 'last-job');
  assert.ok(rb.short && rb.short.length < rb.text.length, 'a short sentence, the whole text kept');
  // Two made-up certificates as if read from addresses the owner added; the demo itself reads none.
  const certs = (await certificateOverview(live)).certificates.filter((c) => c.source === 'manual');
  assert.deepEqual(certs.map((c) => c.name).sort(), ['NAS', 'Reverse proxy']);
  assert.ok(certs.every((c) => c.cert && c.ok), 'each with its certificate');
  assert.equal(certs.find((c) => c.name === 'NAS')!.stage, 'expiring', 'one that expires soon, for the warning');
});

test('item 49: the Installed page has the story too: lists, versions that differ, the app\'s changes and changes outside it', async () => {
  const ov = (await call('GET', '/api/v1/installed')).json();
  const m = (name: string) => ov.machines.find((x: { name: string }) => x.name === name);
  for (const name of ['pve', 'docker01', 'files01', 'git01', 'web-lab', 'dns01']) assert.ok(m(name).count > 40, `${name} has a list`);
  for (const name of ['dc01', 'app01']) assert.ok(m(name).count >= 6, `${name} has a list`);
  assert.equal(m('dc01').source, 'registry');
  assert.match(m('docker01 containers').none, /Docker host/);
  // The last collection saw Edge update itself on dc01: outside the app.
  assert.equal(m('dc01').lastOutside, 1);
  const outside = (await call('GET', '/api/v1/installed/changes?outside=true')).json().changes;
  const names = outside.map((c: { targetName: string; name: string }) => `${c.targetName} ${c.name}`);
  for (const n of ['files01 htop', 'dns01 tcpdump', 'app01 Mozilla Firefox (x64 en-US)', 'dc01 Microsoft Edge']) assert.ok(names.includes(n), `${n} is outside the app`);
  // The history's patches and git01's rollback are the app's, each with its job.
  const app = (await call('GET', '/api/v1/installed/changes')).json().changes.filter((c: { byApp: boolean }) => c.byApp);
  assert.ok(app.some((c: { targetName: string; name: string; why: string; jobId: string }) => c.targetName === 'files01' && c.name === 'samba' && c.why === 'patch' && c.jobId));
  assert.ok(app.every((c: { jobId: string | null }) => c.jobId));
  assert.ok(!outside.some((c: { name: string }) => ['samba', 'libc6', 'unbound', 'git'].includes(c.name)), 'nothing the app did is counted as outside');
  const differ = (await call('GET', '/api/v1/installed/differ')).json();
  assert.ok(differ.groups.some((g: { name: string }) => g.name === 'libssl3t64'), 'patched and unpatched machines differ');
  const ssh = (await call('GET', '/api/v1/installed/package?name=libssl3t64')).json();
  assert.ok(ssh.group.entries.some((e: { pending: unknown }) => e.pending), 'a machine still waits for its update');
});

test('a visitor\'s Patch now on web-lab fails its check and rolls back; docker01 patches cleanly', async () => {
  const runner = new JobRunner(live, { pollScale: 0, waitScale: 0.1 });
  const run = async (name: string) => {
    const res = await call('POST', '/api/v1/jobs', { type: PATCH, targetIds: [(await target(name)).id], dryRun: false });
    assert.equal(res.statusCode, 200, res.body);
    const id = res.json().jobs[0].jobId as string;
    for (let i = 0; i < 80; i++) {
      await runner.drain();
      const [j] = await live.db.select().from(jobs).where(eq(jobs.id, id));
      if (TERMINAL.includes(j.status)) return j;
      live.clock.advance(7_000);
    }
    throw new Error('did not finish');
  };
  const lab = await run('web-lab');
  assert.equal(lab.status, 'rolled_back', lab.summary ?? '');
  const ok = await run('docker01');
  assert.equal(ok.status, 'succeeded', ok.summary ?? '');
  // Item 49: the visitor's patch shows on the Installed page as the app's, with its job.
  const changes = (await call('GET', `/api/v1/installed/changes?targetId=${(await target('docker01')).id}&days=1`)).json().changes;
  const mine = changes.filter((c: { jobId: string | null }) => c.jobId === ok.id);
  assert.deepEqual(mine.map((c: { name: string; byApp: boolean; why: string }) => `${c.name} ${c.byApp} ${c.why}`).sort(), ['curl true patch', 'libcurl4t64 true patch']);
});

test('the demo cannot be pointed at a real machine: connections, mail, models, channels and backups are refused', async () => {
  const refused: Array<[Parameters<typeof call>[0], string, unknown]> = [
    ['POST', '/api/v1/targets', { name: 'real', kind: 'linux', address: '192.168.1.20', port: 22, newKey: { username: 'liminal' } }],
    ['PATCH', `/api/v1/targets/${(await target('web-lab')).id}`, { address: '192.168.1.20' }],
    ['POST', '/api/v1/credentials', { name: 'k', kind: 'ssh_key', username: 'root', generate: true }],
    ['POST', '/api/v1/trust', { kind: 'ssh', host: '192.168.1.20', port: 22, fingerprint: 'SHA256:x' }],
    ['PUT', '/api/v1/settings/mail', { host: 'smtp.example.com' }],
    ['POST', '/api/v1/settings/mail/test', {}],
    ['PUT', '/api/v1/settings/llm', { kind: 'ollama', url: 'http://192.168.1.100:11434', model: 'x', contextSize: 4096, maxTokens: 500 }],
    ['POST', '/api/v1/channels', { kind: 'ntfy', url: 'https://ntfy.sh/x' }],
    ['PUT', '/api/v1/backups', { host: '192.168.1.11' }],
    // Item 50: an address added by hand would be connected to; Check now and the days too.
    ['POST', '/api/v1/certificates/manual', { host: '192.168.1.20', port: 443 }],
    ['POST', '/api/v1/certificates/check', {}],
    ['PUT', '/api/v1/certificates/settings', { warnDays: 30 }],
    ['PUT', '/api/v1/modules/vuln-watch/enabled', { enabled: true }],
    ['PUT', '/api/v1/modules/vuln-watch/endpoints/nvd', { url: 'https://services.nvd.nist.gov/' }],
    ['POST', '/api/v1/system/restart', {}],
    ['POST', '/api/v1/auth/password', { currentPassword: DEMO_PASSWORD, newPassword: 'a much longer password' }],
    ['PUT', '/api/v1/settings/general', {}],
  ];
  for (const [method, url, body] of refused) {
    const res = await call(method, url, body);
    assert.equal(res.statusCode, 403, `${method} ${url}: ${res.body}`);
    assert.equal(res.json().error, DEMO_ACTION_REFUSED);
  }
  // The service refuses a real address too, whatever calls it.
  const { createTarget } = await import('../services/targets');
  const [u] = await live.db.select().from(users);
  await assert.rejects(createTarget(live, u.id, { name: 'x', kind: 'linux', address: '10.0.0.9', newKey: { username: 'liminal' } }), /cannot be pointed at a real machine/);
  // Item 50: the pretend home has no certificate to read: its node is fake:, no backup server, no TLS. Item 60f: the
  // only endpoints are the two made-up addresses of the seed, and a check reads nothing: their results stay as seeded.
  assert.deepEqual((await certificateEndpoints(live)).map((e) => `${e.source} ${e.key}`).sort(), ['manual nas.home.arpa:5001', 'manual proxy.home.arpa:443']);
  const before = JSON.stringify((await call('GET', '/api/v1/certificates')).json().certificates);
  await checkCertificates(live);
  assert.equal(JSON.stringify((await call('GET', '/api/v1/certificates')).json().certificates), before, 'nothing was read');
  // Looking around and the allowed actions work.
  assert.equal((await call('GET', '/api/v1/settings/general')).statusCode, 200);
  assert.equal((await call('POST', `/api/v1/targets/${(await target('files01')).id}/preflight`)).statusCode, 200);
});

test('a visitor can make a script and schedule it on a pretend machine, as the form does: preview, then save', async () => {
  const sc = await call('POST', '/api/v1/scripts', { name: 'demo-hello', language: 'sh', body: 'echo hello', expectedExitCodes: [0], timeoutSeconds: 60 });
  assert.equal(sc.statusCode, 200, sc.body);
  const what = { kind: 'script', itemId: sc.json().id, version: 1, op: 'run' };
  const targeting = { kind: 'targets', ids: [(await target('files01')).id] };
  const p = await call('POST', '/api/v1/schedules/preview', { what, targeting, timing: { kind: 'manual' } });
  assert.equal(p.statusCode, 200, p.body);
  const ids = p.json().resolution.included.map((t: { id: string }) => t.id);
  assert.equal(ids.length, 1);
  const s = await call('POST', '/api/v1/schedules', { name: 'demo hello', what, targeting, timing: { kind: 'manual' }, confirmedTargetIds: ids });
  assert.equal(s.statusCode, 200, s.body);
  const listed = (await call('GET', '/api/v1/schedules')).json();
  assert.ok((listed.schedules ?? listed).some((x: { name: string }) => x.name === 'demo hello'));
});

test('every route on the allow-list exists, and the sign-in page names the demo account', async () => {
  for (const entry of demoAllowList()) {
    const [method, url] = entry.split(' ');
    // Module routes exist only while their module is loaded; the rest are core routes.
    if (url.startsWith('/api/v1/modules/')) continue;
    assert.ok(app.hasRoute({ method: method as 'POST', url }), `${entry} is not a route`);
  }
  assert.equal(demoAllows('GET', '/api/v1/targets'), true);
  assert.equal(demoAllows('POST', '/api/v1/targets'), false);
  assert.equal(demoAllows('POST', undefined), false);
  const state = (await app.inject({ method: 'GET', url: '/api/v1/auth/state' })).json();
  assert.deepEqual(state.demo, { username: DEMO_USER, password: DEMO_PASSWORD });
});

test('outside a demo, nothing changes: no demo label, the routes are not filtered', async () => {
  const normal = { ...live, cfg: { ...live.cfg, demo: false } };
  const a = await buildApp(normal, { logger: false });
  try {
    const state = (await a.inject({ method: 'GET', url: '/api/v1/auth/state' })).json();
    assert.equal(state.demo, null);
    // The same session's request is not filtered: a bad body gets the route's own answer, not the demo's.
    const res = await a.inject({ method: 'PUT', url: '/api/v1/settings/mail', headers: { cookie, 'x-liminal': '1' }, payload: {} });
    assert.notEqual(res.json().error, DEMO_ACTION_REFUSED);
  } finally {
    await a.close();
  }
});

test('the network guard lets only the database through: sockets, fetch, DNS and programs are refused', async () => {
  const restore = installNetworkGuard([databaseEndpoint(TEST_DATABASE_URL)]);
  try {
    const sock = await new Promise<Error>((resolve) => {
      const s = net.connect(9, '127.0.0.1');
      s.on('error', resolve);
      s.on('connect', () => resolve(new Error('connected')));
    });
    assert.match(sock.message, new RegExp(DEMO_REFUSED));
    // fetch (port 9 is on fetch's own list of blocked ports, so another one), over http and https.
    for (const url of ['http://127.0.0.1:9999/', 'https://example.com/']) {
      await assert.rejects(fetch(url), (e: Error & { cause?: Error }) => new RegExp(DEMO_REFUSED).test(String(e.cause?.message)), url);
    }
    const lookup = await new Promise<Error | null>((resolve) => dns.lookup('example.com', (e) => resolve(e)));
    assert.match(String(lookup?.message), /DNS lookup of example.com/);
    await assert.rejects(dns.promises.lookup('example.com'), /DNS lookup of example.com/);
    // The resolver family asks DNS servers by itself (found by the review in item 51): refused in every form.
    const viaCallback = await new Promise<Error | null>((resolve) => dns.resolve4('example.com', (e) => resolve(e)));
    assert.match(String(viaCallback?.message), /DNS resolve4 of example.com/);
    await assert.rejects(dns.promises.resolveMx('example.com'), /DNS resolveMx of example.com/);
    await assert.rejects(new dns.promises.Resolver().resolveTxt('example.com'), /DNS resolveTxt of example.com/);
    const viaResolver = await new Promise<Error | null>((resolve) => new dns.Resolver().resolve('example.com', (e) => resolve(e)));
    assert.match(String(viaResolver?.message), new RegExp(DEMO_REFUSED));
    const service = await new Promise<Error | null>((resolve) => dns.lookupService('192.0.2.1', 22, (e) => resolve(e)));
    assert.match(String(service?.message), /DNS lookupService/);
    assert.throws(() => childProcess.spawn('trivy', ['--version']), /starting a program/);
    assert.throws(() => spawn('ssh', ['host']), /starting a program/, 'named imports see the guard too');
    // The app still listens on all addresses (found when the demo first started: 0.0.0.0 goes through lookup).
    const srv = net.createServer();
    await new Promise<void>((resolve, reject) => { srv.once('error', reject); srv.listen(0, '0.0.0.0', () => resolve()); });
    await new Promise((r) => srv.close(r));
    await dns.promises.lookup('127.0.0.1');
    // A new connection to the database still opens through it.
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    assert.equal((await client.query('select 1 as one')).rows[0].one, 1);
    await client.end();
  } finally {
    restore();
  }
  // Removed, everything works as before (tests only; the demo never removes it).
  const back = await new Promise<string>((resolve) => {
    const s = net.connect(9, '127.0.0.1');
    s.on('error', (e: NodeJS.ErrnoException) => resolve(String(e.code)));
    s.on('connect', () => { s.destroy(); resolve('connected'); });
  });
  assert.notEqual(back, 'EDEMO');
});

test('item 55: a visitor sees the second factor (off), the sessions and the sign-in log, but nothing that locks others out, and no other visitor\'s address, browser or typed name', async () => {
  // Another visitor, from elsewhere, with a browser of their own; and someone who typed a name of their own.
  const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
  const login = (ip: string, username: string, password: string) =>
    app.inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress: ip, headers: { 'x-liminal': '1', 'user-agent': firefox }, payload: { username, password } });
  assert.equal((await login('198.51.100.20', 'Someone.Private@example.com', 'my real password')).statusCode, 401);
  const other = await login('198.51.100.20', DEMO_USER, DEMO_PASSWORD);
  assert.equal(other.statusCode, 200, other.body);
  const otherCookie = String(other.headers['set-cookie']).split(';')[0];

  const state = await call('GET', '/api/v1/auth/second-factor');
  assert.equal(state.statusCode, 200);
  assert.equal(state.json().enabled, false);
  for (const [method, url, body] of [
    ['POST', '/api/v1/auth/second-factor/setup', {}],
    ['POST', '/api/v1/auth/second-factor/enable', { code: '123456' }],
    ['POST', '/api/v1/auth/second-factor/recovery-codes', {}],
    ['DELETE', '/api/v1/auth/second-factor', undefined],
    ['POST', '/api/v1/auth/step-up', { code: '123456' }],
    ['POST', '/api/v1/auth/sessions/end-others', {}],
    ['DELETE', `/api/v1/auth/sessions/${crypto.randomUUID()}`, undefined],
  ] as const) {
    const res = await call(method, url, body);
    assert.equal(res.statusCode, 403, `${method} ${url}: ${res.body}`);
    assert.equal(res.json().error, DEMO_LOCKOUT_REFUSED);
  }
  // Still signed in, both of them.
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/auth/state', headers: { cookie: otherCookie } })).json().user.username, DEMO_USER);

  const list = (await call('GET', '/api/v1/auth/sessions')).json().sessions as Array<{ current: boolean; hidden: boolean; ip: string | null; browser: string | null }>;
  assert.ok(list.length >= 2);
  const mine = list.filter((s) => s.current);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].hidden, false);
  assert.ok(mine[0].ip, 'a visitor sees their own address');
  const others = list.filter((s) => !s.current);
  assert.ok(others.length >= 1 && others.every((s) => s.hidden && s.ip === null && s.browser === null));
  const page = (await call('GET', '/api/v1/auth/sign-ins?limit=200')).json().entries as Array<{ mine: boolean; hidden: boolean; ip: string | null; browser: string | null; username: string | null; result: string }>;
  assert.ok(page.some((e) => e.mine && !e.hidden && e.ip), 'the visitor\'s own sign-in, as it is');
  const theirs = page.filter((e) => !e.mine);
  assert.ok(theirs.length >= 2 && theirs.every((e) => e.hidden && e.ip === null && e.browser === null));
  assert.ok(theirs.some((e) => e.result === 'unknown_user' && e.username === null), 'a name someone typed is not shown to others');
  assert.ok(theirs.some((e) => e.result === 'success' && e.username === DEMO_USER), 'the demo account\'s name is');
  assert.doesNotMatch(JSON.stringify(page), /198\.51\.100\.20|Someone\.Private|Firefox/);
  // The audit log shows no address and no typed name either.
  const audit = JSON.stringify((await call('GET', '/api/v1/audit?action=auth.&limit=500')).json().entries);
  assert.doesNotMatch(audit, /198\.51\.100\.20|127\.0\.0\.1|Someone\.Private/);
  // The password is printed on the sign-in page: failures never delay the demo account for everyone.
  for (let i = 0; i < 12; i++) assert.equal((await login(`198.51.101.${i}`, DEMO_USER, 'wrong')).statusCode, 401);
  assert.equal((await login('198.51.102.1', DEMO_USER, DEMO_PASSWORD)).statusCode, 200);
});

// Last: it empties this file's database.
test('a reset empties the demo\'s database before a new story', async () => {
  assert.ok((await ctx.db.select().from(jobs)).length > 5);
  assert.equal(await prepareDemoDatabase(ctx.db), 'reset');
  assert.equal((await ctx.db.select().from(jobs)).length, 0);
  assert.equal((await ctx.db.select().from(users)).length, 0);
  // And the next story is the same story.
  const reg = createProviderRegistry({ fakes: 'demo' });
  seedDemoHome(reg.world!);
  await seedDemo(ctx, reg, ctx.clock.now());
  assert.ok((await ctx.db.select().from(jobs)).length > 5);
});
