// Item 57: the public demo. The flag that turns it on, the narrowed allow-list row by row against the
// demo's, the reads it hides, the limits on sign-ins and job starts and the cap on jobs at once, the
// forwarded address trusted from the edge alone, the banner's reset time, the timer and its clean exit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, TEST_DATABASE_URL, type TestContext } from '../test/helpers';
import { loadConfig, type PublicDemoConfig } from '../config';
import { buildApp } from '../http/app';
import { createProviderRegistry } from '../providers/registry';
import { demoPacing, seedDemoHome } from '../providers/fake/demo-home';
import { createExecutorRegistry } from '../executors/registry';
import { CoreExecutor } from '../executors/core';
import { jobs, pendingUpdates, settings, targets } from '../db/schema';
import { JobRunner, createJob } from '../jobs/engine';
import type { AppContext } from '../context';
import { DEMO_PASSWORD, DEMO_USER, prepareDemoDatabase, seedDemo } from './seed';
import { DEMO_ACTION_REFUSED, PUBLIC_DEMO_HIDDEN, PUBLIC_DEMO_REFUSED, demoAllowList, demoRefusal, publicDemoAllowList, publicDemoHiddenReads } from './policy';
import { DemoScanner } from './scanner';
import { PUBLIC_DEMO_LIMITS, addressKey, publicDemoInfo, scheduleReset, watchDemoDatabase } from './public';

const EDGE = '10.231.57.10';
const PUBLIC: PublicDemoConfig = { resetMinutes: 120, edgeAddress: EDGE };

let ctx: TestContext;
let live: AppContext & { clock: TestContext['clock'] };
let app: FastifyInstance;
let plain: FastifyInstance;

before(async () => {
  ctx = await createTestContext({ demo: true, devFakes: false, publicDemo: PUBLIC });
  await ctx.db.$client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE;');
  await prepareDemoDatabase(ctx.db);
  const registry = createProviderRegistry({ fakes: 'demo' });
  seedDemoHome(registry.world!);
  await seedDemo(ctx, registry, ctx.clock.now());
  demoPacing(registry.world!, 0);
  live = { ...ctx, executors: createExecutorRegistry(ctx.db, [new CoreExecutor(ctx, registry)]), scanner: new DemoScanner() } as typeof live;
  app = await buildApp(live, { logger: false });
  // The same pretend home as the demo on a visitor's own computer, for the rows that differ.
  plain = await buildApp({ ...live, cfg: { ...live.cfg, publicDemo: null } }, { logger: false });
});
after(async () => {
  await app.close();
  await plain.close();
  await ctx.close();
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** A visitor behind the edge: the edge names the visitor's address in X-Forwarded-For. */
function visitor(address: string, on: () => FastifyInstance = () => app, from = EDGE) {
  let cookie = '';
  const headers = () => ({ cookie, 'x-liminal': '1', 'x-forwarded-for': address });
  return {
    async signIn(password = DEMO_PASSWORD) {
      const res = await on().inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress: from, headers: headers(), payload: { username: DEMO_USER, password } });
      if (res.statusCode === 200) cookie = String(res.headers['set-cookie']).split(';')[0];
      return res;
    },
    call(method: Method, url: string, payload?: unknown) {
      return on().inject({ method, url, remoteAddress: from, headers: headers(), payload: payload as object });
    },
  };
}
const targetId = async (name: string) => (await live.db.select().from(targets).where(eq(targets.name, name)))[0].id;
const ZERO = '00000000-0000-4000-8000-000000000000';
const running = async () => (await live.db.select().from(jobs).where(inArray(jobs.status, ['queued', 'running', 'waiting']))).length;
const runner = () => new JobRunner(live, { pollScale: 0, waitScale: 0.1 });
async function drainAll() {
  const r = runner();
  for (let i = 0; i < 200; i++) {
    await r.drain();
    if (!(await running())) return;
    live.clock.advance(7_000);
  }
  throw new Error('jobs did not finish');
}

test('the flag: only LIMINAL_PUBLIC_DEMO=1 together with LIMINAL_DEMO=1, and nothing else is read as off', () => {
  const base = { NODE_ENV: 'production' };
  assert.throws(() => loadConfig({ ...base, LIMINAL_PUBLIC_DEMO: '1' }), /only valid together with LIMINAL_DEMO=1/);
  assert.throws(() => loadConfig({ ...base, LIMINAL_DEMO: '0', LIMINAL_PUBLIC_DEMO: '1' }), /only valid together with LIMINAL_DEMO=1/);
  assert.deepEqual(loadConfig({ ...base, LIMINAL_DEMO: '1', LIMINAL_PUBLIC_DEMO: '1' }).publicDemo, { resetMinutes: 120, edgeAddress: null });
  assert.equal(loadConfig({ ...base, LIMINAL_DEMO: '1' }).publicDemo, null, 'the plain demo');
  assert.equal(loadConfig(base).publicDemo, null, 'a normal installation');
  for (const v of ['true', '0', 'yes', ' 1']) assert.throws(() => loadConfig({ ...base, LIMINAL_DEMO: '1', LIMINAL_PUBLIC_DEMO: v }), /must be 1 or not set/, v);
  const on = { ...base, LIMINAL_DEMO: '1', LIMINAL_PUBLIC_DEMO: '1' };
  assert.equal(loadConfig({ ...on, LIMINAL_PUBLIC_DEMO_RESET_MINUTES: '30' }).publicDemo?.resetMinutes, 30);
  assert.equal(loadConfig({ ...on, LIMINAL_PUBLIC_DEMO_RESET_MINUTES: '0.1' }).publicDemo?.resetMinutes, 0.1);
  for (const v of ['0', '0.05', '1441', 'abc', '-5', '1e3', '2h']) assert.throws(() => loadConfig({ ...on, LIMINAL_PUBLIC_DEMO_RESET_MINUTES: v }), /from 0.1 to 1440/, v);
  assert.equal(loadConfig({ ...on, LIMINAL_PUBLIC_DEMO_EDGE: '10.231.57.10' }).publicDemo?.edgeAddress, '10.231.57.10');
  for (const v of ['edge', '10.0.0.0/24', '10.0.0.1,10.0.0.2']) assert.throws(() => loadConfig({ ...on, LIMINAL_PUBLIC_DEMO_EDGE: v }), /one IP address/, v);
  // Its settings without the flag are a mistake, not a quiet no-op.
  assert.throws(() => loadConfig({ ...base, LIMINAL_DEMO: '1', LIMINAL_PUBLIC_DEMO_RESET_MINUTES: '30' }), /only apply with LIMINAL_PUBLIC_DEMO=1/);
  assert.throws(() => loadConfig({ ...base, LIMINAL_PUBLIC_DEMO_EDGE: '10.0.0.1' }), /only apply with LIMINAL_PUBLIC_DEMO=1/);
});

/**
 * Every entry of the demo's allow-list, and what the public variant does with it. A new entry in the
 * demo's list fails this test until it has a row here.
 */
const NARROWED: Array<[string, 'kept' | 'refused', string]> = [
  ['POST /api/v1/auth/login', 'kept', 'signing in, limited per address'],
  ['POST /api/v1/auth/logout', 'kept', 'signing out'],
  ['POST /api/v1/jobs', 'kept', 'Dry run, Patch now, a container update of a container the pretend host has; limited'],
  ['POST /api/v1/jobs/:id/approve', 'kept', 'approving the job that waits; limited as a job start'],
  ['POST /api/v1/jobs/:id/cancel', 'refused', 'one visitor would stop another visitor\'s job; a job ends by itself in about a minute'],
  ['POST /api/v1/targets/:id/test', 'kept', 'reads the pretend machine'],
  ['POST /api/v1/targets/:id/preflight', 'kept', 'reads the pretend machine'],
  ['POST /api/v1/targets/:id/collect', 'kept', 'reads the pretend machine'],
  ['POST /api/v1/targets/:id/helper', 'kept', 'a job on a pretend Windows machine; limited as a job start'],
  ['POST /api/v1/inventory/discover', 'kept', 'reads the pretend Proxmox node and Docker host'],
  ['POST /api/v1/inventory/:id/acknowledge', 'refused', 'changes what the next visitor sees as new, and replays nothing'],
  ['DELETE /api/v1/inventory/:id', 'refused', 'removes part of the pretend home for the next visitor'],
  ['POST /api/v1/findings/scan', 'kept', 'the pretend image scan'],
  ['POST /api/v1/findings/:id/acknowledge', 'refused', 'keeps a reason the visitor typed'],
  ['POST /api/v1/findings/:id/unacknowledge', 'refused', 'undoes the story for the next visitor, and pairs with the one above'],
  ['POST /api/v1/rings', 'refused', 'keeps a ring name and description the visitor typed'],
  ['PATCH /api/v1/rings/:id', 'refused', 'ring edits: names and windows typed'],
  ['DELETE /api/v1/rings/:id', 'refused', 'rearranges the story for the next visitor'],
  ['PUT /api/v1/targets/:id/ring', 'refused', 'rearranges the story for the next visitor'],
  ['PUT /api/v1/targets/:id/exclusion', 'refused', 'keeps a reason the visitor typed'],
  ['PUT /api/v1/containers/ring', 'refused', 'rearranges the story for the next visitor'],
  ['PUT /api/v1/containers/:id/exclusion', 'refused', 'keeps a reason the visitor typed'],
  ['DELETE /api/v1/pending-updates/:id/hold', 'kept', 'offering a held version again: the next job tries it and rolls back again'],
  ['POST /api/v1/targets/:id/health-checks', 'refused', 'keeps a command or an address the visitor typed'],
  ['DELETE /api/v1/health-checks/:id', 'refused', 'would take away the check that makes web-lab fail for the next visitor'],
  ['POST /api/v1/scripts', 'refused', 'keeps a script the visitor typed, for others to run'],
  ['PATCH /api/v1/scripts/:id', 'refused', 'keeps a name and description the visitor typed'],
  ['POST /api/v1/scripts/:id/versions', 'refused', 'keeps a script version the visitor typed'],
  ['POST /api/v1/schedules/preview', 'refused', 'only reads, but there is nothing to save it into'],
  ['POST /api/v1/schedules', 'refused', 'keeps a name the visitor typed, and runs scripts'],
  ['PUT /api/v1/schedules/:id', 'refused', 'keeps a name the visitor typed'],
  ['DELETE /api/v1/schedules/:id', 'refused', 'there is no schedule a visitor could add'],
  ['POST /api/v1/schedules/:id/pause', 'refused', 'there is no schedule a visitor could add'],
  ['POST /api/v1/schedules/:id/resume', 'refused', 'there is no schedule a visitor could add'],
  ['POST /api/v1/schedules/:id/run', 'refused', 'there is no schedule a visitor could add'],
  ['POST /api/v1/portals', 'refused', 'keeps a link and a name typed by one visitor and opened by the next'],
  ['PUT /api/v1/portals/:id', 'refused', 'the same, edited'],
  ['DELETE /api/v1/portals/:id', 'refused', 'there is no portal a visitor could add'],
  ['PUT /api/v1/portals-wall', 'refused', 'there is no portal a visitor could add'],
  ['POST /api/v1/modules/software/packages', 'refused', 'keeps package names a visitor typed'],
  ['POST /api/v1/modules/software/packages/:id/versions', 'refused', 'the same'],
  ['POST /api/v1/modules/software/packages/:id/archive', 'refused', 'the same'],
  ['POST /api/v1/modules/software/files', 'refused', 'keeps a file a visitor uploaded'],
];

test('the public allow-list is the demo\'s, narrowed: every entry has a row, and only the kept ones are on it', () => {
  assert.deepEqual(NARROWED.map((r) => r[0]).sort(), demoAllowList().sort(), 'one row for each entry of the demo\'s list');
  const kept = NARROWED.filter((r) => r[1] === 'kept').map((r) => r[0]).sort();
  assert.deepEqual(publicDemoAllowList().sort(), kept);
  for (const k of publicDemoAllowList()) assert.ok(demoAllowList().includes(k), `${k} is on the demo's list too`);
  for (const [entry, verdict] of NARROWED) {
    const [method, route] = entry.split(' ');
    assert.equal(demoRefusal(method, route, false), null, `${entry} is allowed in the plain demo`);
    assert.equal(demoRefusal(method, route, true), verdict === 'kept' ? null : PUBLIC_DEMO_REFUSED, entry);
  }
  // What the plain demo refuses stays refused, with its own message.
  assert.equal(demoRefusal('POST', '/api/v1/auth/password', true), DEMO_ACTION_REFUSED);
  assert.equal(demoRefusal('POST', undefined, true), DEMO_ACTION_REFUSED);
});

test('every refused row is refused by the public demo\'s app, and the plain demo does not refuse it', async () => {
  const v = visitor('192.0.2.10');
  assert.equal((await v.signIn()).statusCode, 200);
  const p = visitor('192.0.2.10', () => plain);
  assert.equal((await p.signIn()).statusCode, 200);
  for (const [entry, verdict] of NARROWED) {
    if (verdict === 'kept') continue;
    const [method, route] = entry.split(' ');
    // Module routes exist only while their module is loaded, and none is in the demo.
    if (route.startsWith('/api/v1/modules/')) continue;
    const url = route.replace(/:id/g, ZERO);
    const res = await v.call(method as Method, url, method === 'DELETE' ? undefined : {});
    assert.equal(res.statusCode, 403, `${entry}: ${res.body}`);
    assert.equal(res.json().error, PUBLIC_DEMO_REFUSED, entry);
    const res2 = await p.call(method as Method, url, method === 'DELETE' ? undefined : {});
    assert.notEqual(res2.json().error, PUBLIC_DEMO_REFUSED, `${entry} in the plain demo`);
    assert.notEqual(res2.json().error, DEMO_ACTION_REFUSED, `${entry} in the plain demo`);
  }
  // A visitor cannot change the password, add a connection, a secret, a channel or reach outside.
  const always: Array<[Method, string, unknown]> = [
    ['POST', '/api/v1/auth/password', { currentPassword: DEMO_PASSWORD, newPassword: 'a much longer password' }],
    ['POST', '/api/v1/targets', { name: 'real', kind: 'linux', address: '192.168.1.20', port: 22, newKey: { username: 'liminal' } }],
    ['POST', '/api/v1/credentials', { name: 'k', kind: 'ssh_key', username: 'root', generate: true }],
    ['POST', '/api/v1/trust', { kind: 'ssh', host: '192.168.1.20', port: 22, fingerprint: 'SHA256:x' }],
    ['POST', '/api/v1/channels', { kind: 'ntfy', name: 'x', url: 'https://ntfy.sh/x' }],
    ['PUT', '/api/v1/settings/mail', { host: 'smtp.example.com' }],
    ['PUT', '/api/v1/modules/vuln-watch/enabled', { enabled: true }],
    ['POST', '/api/v1/system/restart', {}],
    ['PUT', '/api/v1/settings/general', {}],
  ];
  for (const [method, url, body] of always) {
    const res = await v.call(method, url, body);
    assert.equal(res.statusCode, 403, `${method} ${url}`);
    assert.equal(res.json().error, DEMO_ACTION_REFUSED, `${method} ${url}`);
  }
});

/** Every read route the app registers, reviewed: shown in the public demo, or hidden (policy.ts). */
const READS_SHOWN = [
  // What the app and the pretend home made; nothing in them was typed by a visitor (container names
  // are checked, every text field a visitor could fill is refused above).
  '/', '/api/*', '/api/v1/health', '/api/v1/auth/state', '/api/v1/activity', '/api/v1/backups', '/api/v1/certificates',
  '/api/v1/channels', '/api/v1/credentials', '/api/v1/events', '/api/v1/findings', '/api/v1/installed', '/api/v1/installed/changes',
  '/api/v1/installed/differ', '/api/v1/installed/package', '/api/v1/installed/search', '/api/v1/inventory', '/api/v1/inventory/guests',
  '/api/v1/jobs', '/api/v1/jobs/:id', '/api/v1/jobs/:id/log.txt', '/api/v1/modules', '/api/v1/modules/:id/endpoints',
  '/api/v1/notify/weekly-preview', '/api/v1/onboarding', '/api/v1/overview/cards', '/api/v1/policy', '/api/v1/portals', '/api/v1/rings',
  '/api/v1/schedules', '/api/v1/schedules/:id', '/api/v1/scripts', '/api/v1/self', '/api/v1/settings/general', '/api/v1/settings/llm',
  '/api/v1/settings/llm/usage', '/api/v1/settings/mail', '/api/v1/settings/notify', '/api/v1/state', '/api/v1/status',
  '/api/v1/status/machines', '/api/v1/targets', '/api/v1/targets/:id', '/api/v1/targets/:id/health-checks', '/api/v1/targets/:id/installed',
  '/api/v1/targets/:id/updates', '/api/v1/trust', '/api/v1/update-fixes', '/api/v1/windows-helper', '/api/v1/work', '/api/v1/zones',
  // Items 53 to 56: a machine's page, the search, the plan, last night, the second factor's state (on or off) and the
  // app's own update (none in a demo); all made by the app from the pretend home.
  '/api/v1/machines/:id', '/api/v1/search', '/api/v1/plan', '/api/v1/last-night', '/api/v1/auth/second-factor', '/api/v1/self/update',
];

test('every read route is reviewed for the public demo; the audit log, with addresses and typed names, is hidden', async () => {
  const reads = [...new Set((app.publicDemoRoutes ?? []).filter((r) => r.startsWith('GET ')).map((r) => r.slice(4)))].sort();
  assert.ok(reads.length > 40, 'the routes were seen');
  const reviewed = new Set([...READS_SHOWN, ...publicDemoHiddenReads()]);
  const unreviewed = reads.filter((r) => !reviewed.has(r));
  assert.deepEqual(unreviewed, [], 'a new read route: decide whether the public demo shows it (READS_SHOWN) or hides it (policy.ts PUBLIC_HIDDEN_READS); anything that shows a visitor\'s address, user agent or typed text must be hidden');
  const v = visitor('192.0.2.11');
  await v.signIn();
  const hidden = await v.call('GET', '/api/v1/audit');
  assert.equal(hidden.statusCode, 403);
  assert.equal(hidden.json().error, PUBLIC_DEMO_HIDDEN);
  assert.equal((await v.call('GET', '/api/v1/audit?action=auth.')).statusCode, 403, 'with a query too');
  const p = visitor('192.0.2.11', () => plain);
  await p.signIn();
  assert.equal((await p.call('GET', '/api/v1/audit')).statusCode, 200, 'the plain demo shows it');
  assert.equal((await v.call('GET', '/api/v1/status')).statusCode, 200, 'other reads are shown');
});

test('what stays allowed works: preflight, collect, discover, scan, offer again, Dry run, Patch now, approve, the helper', async () => {
  await drainAll();
  const v = visitor('198.51.100.1');
  assert.equal((await v.signIn()).statusCode, 200);
  const files01 = await targetId('files01');
  for (const [method, url, body] of [
    ['POST', `/api/v1/targets/${files01}/test`, undefined],
    ['POST', `/api/v1/targets/${files01}/preflight`, undefined],
    ['POST', `/api/v1/targets/${files01}/collect`, undefined],
    ['POST', '/api/v1/inventory/discover', {}],
    ['POST', '/api/v1/findings/scan', undefined],
  ] as Array<[Method, string, unknown]>) {
    const res = await v.call(method, url, body);
    assert.equal(res.statusCode, 200, `${method} ${url}: ${res.body}`);
  }
  const [held] = await live.db.select().from(pendingUpdates).where(and(eq(pendingUpdates.targetId, await targetId('git01')), isNotNull(pendingUpdates.heldAt)));
  assert.ok(held, 'git01 has a held version');
  assert.equal((await v.call('DELETE', `/api/v1/pending-updates/${held.id}/hold`)).statusCode, 200, 'offer again');
  const dry = await v.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [files01], dryRun: true });
  assert.equal(dry.statusCode, 200, dry.body);
  const now = await v.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [await targetId('web-lab')], dryRun: false });
  assert.equal(now.statusCode, 200, now.body);
  const [waiting] = await live.db.select().from(jobs).where(eq(jobs.status, 'awaiting_approval'));
  assert.ok(waiting, 'the story leaves a job waiting for approval');
  assert.equal((await v.call('POST', `/api/v1/jobs/${waiting.id}/approve`, { runNow: true })).statusCode, 200);
  assert.equal((await v.call('POST', `/api/v1/targets/${await targetId('app01')}/helper`)).statusCode, 200);
  assert.equal(await running(), 4);
});

test('at most 4 jobs at once for everyone, said clearly; when they end, a new one starts', async () => {
  assert.equal(await running(), PUBLIC_DEMO_LIMITS.jobsAtOnce, 'left by the test above');
  const other = visitor('198.51.100.2');
  await other.signIn();
  const res = await other.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [await targetId('docker01')], dryRun: true });
  assert.equal(res.statusCode, 429);
  assert.match(res.json().error, /at most 4 jobs at once for all its visitors, and 4 are running now/);
  assert.ok(Number(res.headers['retry-after']) > 0);
  await drainAll();
  const again = await other.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [await targetId('docker01')], dryRun: true });
  assert.equal(again.statusCode, 200, again.body);
  // One request for more jobs than are free is refused whole.
  await drainAll();
  const many = await other.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: await Promise.all(['files01', 'docker01', 'git01', 'web-lab', 'dns01'].map(targetId)), dryRun: true });
  assert.equal(many.statusCode, 429, many.body);
  assert.equal(await running(), 0, 'nothing of it was started');
});

test('item 58: a job for the next window is refused, and a queued job that is not due holds no place', async () => {
  await drainAll();
  const v = visitor('198.51.100.9');
  await v.signIn();
  const ids = await Promise.all(['files01', 'docker01', 'git01', 'dns01'].map(targetId));
  // Found by the review: four jobs for the next window held all four places past the reset.
  const later = await v.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: ids, dryRun: true, when: 'window' });
  assert.equal(later.statusCode, 403, later.body);
  assert.match(later.json().error, /runs jobs now only/);
  assert.equal(await running(), 0, 'nothing was queued');
  // Four queued jobs that are not due (as an approval for its window leaves them) do not count.
  const future = new Date(live.clock.now().getTime() + 6 * 3600_000);
  for (const id of ids) {
    const [t] = await live.db.select().from(targets).where(eq(targets.id, id));
    await createJob(live, { type: 'patch', target: t, dryRun: true, trigger: 'manual', createdBy: null, runAfter: future });
  }
  const now = await v.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [await targetId('web-lab')], dryRun: true });
  assert.equal(now.statusCode, 200, now.body);
  await live.db.update(jobs).set({ status: 'cancelled' }).where(and(inArray(jobs.targetId, ids), eq(jobs.status, 'queued')));
  await drainAll();
});

test('at most 10 job starts per address in 10 minutes; another address is not affected; the window ends', async () => {
  await drainAll();
  const v = visitor('198.51.100.3');
  await v.signIn();
  const names = ['files01', 'docker01', 'git01', 'dns01'];
  let started = 0;
  while (started < PUBLIC_DEMO_LIMITS.jobStarts.max) {
    for (const n of names.slice(0, Math.min(4, PUBLIC_DEMO_LIMITS.jobStarts.max - started))) {
      const res = await v.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [await targetId(n)], dryRun: true });
      assert.equal(res.statusCode, 200, res.body);
      started++;
    }
    await drainAll();
  }
  const over = await v.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [await targetId('files01')], dryRun: true });
  assert.equal(over.statusCode, 429);
  assert.match(over.json().error, /at most 10 jobs from one address in 10 minutes\. Try again in \d+ minutes?/);
  // A refused request is not counted, and a conflict is not counted either.
  const other = visitor('198.51.100.4');
  await other.signIn();
  assert.equal((await other.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [await targetId('files01')], dryRun: true })).statusCode, 200);
  assert.equal((await other.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [await targetId('files01')], dryRun: true })).statusCode, 409);
  await drainAll();
  live.clock.advance(PUBLIC_DEMO_LIMITS.jobStarts.windowMs);
  assert.equal((await v.call('POST', '/api/v1/jobs', { type: 'patch', targetIds: [await targetId('files01')], dryRun: true })).statusCode, 200, 'a new window');
  await drainAll();
});

test('a container update names only a container the pretend host has: a visitor\'s text never becomes a job\'s subject', async () => {
  await drainAll();
  const v = visitor('198.51.100.5');
  await v.signIn();
  const host = await targetId('docker01 containers');
  const bad = await v.call('POST', '/api/v1/jobs', { type: 'container_update', targetIds: [host], containers: ['visit example.com for a prize'], dryRun: true });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error, /only the containers its pretend Docker host has/);
  assert.equal((await live.db.select().from(jobs).where(eq(jobs.subject, 'visit example.com for a prize'))).length, 0);
  const mixed = await v.call('POST', '/api/v1/jobs', { type: 'container_update', targetIds: [host], containers: ['nginx-proxy', 'x'], dryRun: true });
  assert.equal(mixed.statusCode, 400, 'one unknown name refuses the whole request');
  const ok = await v.call('POST', '/api/v1/jobs', { type: 'container_update', targetIds: [host], containers: ['homeassistant'], dryRun: true });
  assert.equal(ok.statusCode, 200, ok.body);
  // The plain demo keeps its behaviour (a job for any name, which then fails).
  const p = visitor('198.51.100.5', () => plain);
  await p.signIn();
  await drainAll();
  assert.equal((await p.call('POST', '/api/v1/jobs', { type: 'container_update', targetIds: [host], containers: ['not-there'], dryRun: true })).statusCode, 200);
  await drainAll();
});

test('sign-ins: at most 10 per address in 10 minutes, and wrong passwords cannot lock the shared account for others', async () => {
  const v = visitor('203.0.113.1');
  for (let i = 0; i < PUBLIC_DEMO_LIMITS.signIns.max; i++) assert.equal((await v.signIn()).statusCode, 200, `sign-in ${i + 1}`);
  const over = await v.signIn();
  assert.equal(over.statusCode, 429);
  assert.match(over.json().error, /Too many sign-ins from your address: the public demo allows 10 in 10 minutes/);
  // Fifteen wrong passwords for the one account, from three addresses (the plain rule is 10 per user name).
  for (const a of ['203.0.113.2', '203.0.113.3', '203.0.113.4']) {
    for (let i = 0; i < 5; i++) assert.equal((await visitor(a).signIn('wrong')).statusCode, 401);
    assert.equal((await visitor(a).signIn()).statusCode, 429, `${a} is limited after its own 5 failures`);
  }
  assert.equal((await visitor('203.0.113.5').signIn()).statusCode, 200, 'a new visitor still signs in');
  live.clock.advance(PUBLIC_DEMO_LIMITS.signIns.windowMs + 15 * 60_000);
});

test('X-Forwarded-For is trusted from the edge\'s address alone', async () => {
  // From another address on the network, the header is ignored: the limit counts that address.
  const sneaky = '10.231.57.99';
  for (let i = 0; i < 5; i++) await visitor('198.18.0.1', () => app, sneaky).signIn('wrong');
  assert.equal((await visitor('198.18.0.2', () => app, sneaky).signIn()).statusCode, 429, 'another claimed address does not help: the socket\'s address is limited');
  assert.equal((await visitor('198.18.0.1').signIn()).statusCode, 200, 'the claimed address was never counted');
  // Through the edge, two visitors are two addresses.
  for (let i = 0; i < 5; i++) await visitor('198.18.0.3').signIn('wrong');
  assert.equal((await visitor('198.18.0.3').signIn()).statusCode, 429);
  assert.equal((await visitor('198.18.0.4').signIn()).statusCode, 200);
  // Without an edge address the header is nobody's.
  const noEdge = await buildApp({ ...live, cfg: { ...live.cfg, publicDemo: { resetMinutes: 120, edgeAddress: null } } }, { logger: false });
  try {
    for (let i = 0; i < 5; i++) await visitor('198.18.0.5', () => noEdge).signIn('wrong');
    assert.equal((await visitor('198.18.0.6', () => noEdge).signIn()).statusCode, 429, 'every request counts for the edge\'s own address');
  } finally {
    await noEdge.close();
  }
  live.clock.advance(16 * 60_000);
});

test('every other change counts too: at most 120 per address in 10 minutes', async () => {
  const v = visitor('192.0.2.40');
  await v.signIn();
  const url = `/api/v1/pending-updates/${ZERO}/hold`;
  for (let i = 0; i < PUBLIC_DEMO_LIMITS.actions.max; i++) {
    const res = await v.call('DELETE', url);
    assert.notEqual(res.statusCode, 429, `action ${i + 1}`);
  }
  const over = await v.call('DELETE', url);
  assert.equal(over.statusCode, 429);
  assert.match(over.json().error, /at most 120 actions from one address in 10 minutes/);
  const other = visitor('192.0.2.41');
  await other.signIn();
  assert.notEqual((await other.call('DELETE', url)).statusCode, 429, 'another address');
  assert.equal((await v.call('GET', '/api/v1/status')).statusCode, 200, 'reading is not an action');
  live.clock.advance(PUBLIC_DEMO_LIMITS.actions.windowMs);
  assert.notEqual((await v.call('DELETE', url)).statusCode, 429, 'a new window');
});

test('a percent-escaped path meets the same policy: hidden stays hidden, refused stays refused', async () => {
  const v = visitor('192.0.2.30');
  assert.equal((await v.signIn()).statusCode, 200);
  const hidden = await v.call('GET', '/%61pi/v1/audit');
  assert.equal(hidden.statusCode, 403, hidden.body.slice(0, 120));
  assert.equal(hidden.json().error, PUBLIC_DEMO_HIDDEN);
  const ring = await v.call('POST', '/%61pi/v1/rings', { name: 'x' });
  assert.equal(ring.json().error, PUBLIC_DEMO_REFUSED);
  const pw = await v.call('POST', '/api/v1/auth/%70assword', { currentPassword: DEMO_PASSWORD, newPassword: 'a much longer password' });
  assert.equal(pw.json().error, DEMO_ACTION_REFUSED);
  assert.equal((await visitor('192.0.2.31').call('GET', '/%61pi/v1/jobs')).statusCode, 401, 'and no session, no read');
});

test('addresses: IPv4 as it is, IPv6 by its /64', () => {
  assert.equal(addressKey('192.0.2.1'), '192.0.2.1');
  assert.equal(addressKey('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(addressKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:db8:1:2:ffff::1'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:0db8:0001:0002::'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.notEqual(addressKey('2001:db8:1:3::1'), addressKey('2001:db8:1:2::1'));
});

test('the banner learns when the demo starts again; the timer calls the reset once', async () => {
  const v = visitor('192.0.2.20');
  const before1 = (await app.inject({ method: 'GET', url: '/api/v1/auth/state' })).json();
  assert.deepEqual(before1.demo, { username: DEMO_USER, password: DEMO_PASSWORD, public: { resetMinutes: 120, resetsAt: null } });
  const plainState = (await plain.inject({ method: 'GET', url: '/api/v1/auth/state' })).json();
  assert.deepEqual(plainState.demo, { username: DEMO_USER, password: DEMO_PASSWORD }, 'the plain demo\'s state is unchanged');
  let calls = 0;
  const t0 = new Date();
  const timer = scheduleReset(80, () => calls++, t0);
  assert.equal(timer.resetsAt.getTime(), t0.getTime() + 80);
  assert.equal(publicDemoInfo(live.cfg)?.resetsAt, timer.resetsAt.toISOString());
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/auth/state' })).json().demo.public.resetsAt, timer.resetsAt.toISOString());
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls, 1, 'called once, after its time');
  timer.cancel();
  assert.equal(publicDemoInfo(live.cfg)?.resetsAt, null);
  assert.equal(publicDemoInfo({ ...live.cfg, publicDemo: null }), null, 'nothing outside the public demo');
  void v;
});

test('the watch: a database emptied or replaced under the app, or one it cannot read, makes it start again', async () => {
  const marker = (await live.db.select().from(settings).where(eq(settings.key, 'state:demo.database')))[0];
  const seededAt = (marker.value as { seededAt: string }).seededAt;
  const reasons: string[] = [];
  const stop = watchDemoDatabase(live, seededAt, (why) => reasons.push(why), 20);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(reasons, [], 'its own story: nothing to do');
  await live.db.update(settings).set({ value: { seededAt: 'another story' } }).where(eq(settings.key, 'state:demo.database'));
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(reasons, ['the demo database was emptied or replaced'], 'once');
  stop();
  await live.db.update(settings).set({ value: marker.value }).where(eq(settings.key, 'state:demo.database'));
  const broken = { db: { select: () => { throw new Error('connection terminated'); } } } as unknown as Pick<AppContext, 'db'>;
  const lost: string[] = [];
  const stop2 = watchDemoDatabase(broken, seededAt, (why) => lost.push(why), 20);
  await new Promise((r) => setTimeout(r, 200));
  stop2();
  assert.deepEqual(lost, ['the demo database cannot be read'], 'after three failed reads, once');
  // A new, empty database (the db container started again): no settings table, at the first read.
  const empty = { db: { select: () => { throw Object.assign(new Error('relation "settings" does not exist'), { code: '42P01' }); } } } as unknown as Pick<AppContext, 'db'>;
  const fresh: string[] = [];
  const stop3 = watchDemoDatabase(empty, seededAt, (why) => fresh.push(why), 1000);
  await new Promise((r) => setTimeout(r, 1300));
  stop3();
  assert.deepEqual(fresh, ['the demo database was emptied or replaced'], 'at once, not after three reads');
  // And for real: the tables gone under the app.
  const real: string[] = [];
  const stop4 = watchDemoDatabase(live, seededAt, (why) => real.push(why), 20);
  await live.db.$client.query('ALTER TABLE settings RENAME TO settings_away');
  await new Promise((r) => setTimeout(r, 120));
  stop4();
  await live.db.$client.query('ALTER TABLE settings_away RENAME TO settings');
  assert.deepEqual(real, ['the demo database was emptied or replaced']);
});

// Last: the child process empties this file's database and plays the story again.
test('the real app, started as the public demo, exits cleanly (code 0) when its timer ends', { timeout: 120_000 }, async () => {
  const serverDir = path.join(import.meta.dirname, '..', '..');
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: serverDir,
    env: {
      ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '0', DATABASE_URL: TEST_DATABASE_URL,
      LIMINAL_DEMO: '1', LIMINAL_PUBLIC_DEMO: '1', LIMINAL_PUBLIC_DEMO_RESET_MINUTES: '0.1', LIMINAL_DISABLE_BACKGROUND: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const started = Date.now();
  const code = await new Promise<number | null>((resolve) => child.on('exit', (c) => resolve(c)));
  assert.equal(code, 0, out.slice(-2000));
  assert.match(out, /demo ready/);
  assert.match(out, /PUBLIC DEMO/);
  assert.match(out, /received the public demo's reset \(every 0\.1 minutes\), shutting down/);
  assert.ok(Date.now() - started >= 6_000, 'not before its time');
});
