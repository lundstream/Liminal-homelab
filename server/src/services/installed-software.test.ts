// Item 49: installs and removals of the software module, run through its schedules as the UI runs
// them, are the app's changes in the installed list; something installed by hand in the same hour is
// not. Also the HTTP routes of the Installed page (read only).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { installedChanges, jobs, users } from '../db/schema';
import { discoverAll } from './inventory';
import { collectTargetState } from './state';
import { getTargetRow, type TargetRow } from './targets';
import { setModuleEnabled } from '../modules/host';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { JobRunner } from '../jobs/engine';
import { software } from '../modules/software';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let runner: JobRunner;
let docker01: TargetRow;
let app01: TargetRow;

before(async () => {
  ctx = await createTestContext({}, [], [software]);
  seedDemoWorld(ctx.world);
  ctx.world.host('docker01').installed = { bash: '5.2.37-2+b10' };
  ctx.world.host('app01', 'windows').installed = { 'Microsoft Edge': '142.0.3595.94' };
  ctx.world.host('app01').installedInfo = { 'Microsoft Edge': { publisher: 'Microsoft Corporation', arch: 'x86' } };
  const boot = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await boot.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  await boot.close();
  const [{ id: userId }] = await ctx.db.select({ id: users.id }).from(users);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  app01 = await addFakeTarget(ctx, userId, 'windows', 'app01');
  await discoverAll(ctx);
  await setModuleEnabled(ctx, userId, 'software', true);
  await ctx.modules.start();
  app = await buildApp(ctx, { logger: false });
  runner = new JobRunner(ctx, { pollScale: 0 });
  // The baseline.
  for (const t of [docker01, app01]) await collectTargetState(ctx, await getTargetRow(ctx, t.id));
});
after(async () => {
  await app?.close();
  await ctx.close();
});

const call = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

async function finish(jobId: string) {
  for (let i = 0; i < 20; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
    if (j.status !== 'waiting') return j;
    ctx.clock.advance(2 * 60_000);
  }
  throw new Error('the job did not finish');
}

/** As the UI does it: preview, save the schedule (its dry run runs), then run it now. */
async function runPackage(itemId: string, target: TargetRow, op: 'install' | 'uninstall') {
  const what = { kind: 'software.package', itemId, version: 1, op };
  const p = (await call('POST', '/api/v1/schedules/preview', { what, targeting: { kind: 'targets', ids: [target.id] }, timing: { kind: 'manual' } })).json();
  const res = await call('POST', '/api/v1/schedules', {
    name: `${op}-${Math.random().toString(36).slice(2, 8)}`, what, targeting: { kind: 'targets', ids: [target.id] }, timing: { kind: 'manual' },
    confirmedTargetIds: p.resolution.included.map((t: { id: string }) => t.id),
  });
  assert.equal(res.statusCode, 200, res.body);
  const s = res.json().schedule;
  await finish(s.lastRun.targets[0].jobId);
  const r = (await call('POST', `/api/v1/schedules/${s.id}/run`)).json();
  const j = await finish(r.jobs[0].id);
  assert.equal(j.status, 'succeeded', j.summary ?? '');
  return j;
}

const changesOf = async (t: TargetRow) => (await ctx.db.select().from(installedChanges).where(eq(installedChanges.targetId, t.id))).sort((a, b) => a.id - b.id);
const collect = async (t: TargetRow) => {
  ctx.clock.advance(30 * 60_000);
  await collectTargetState(ctx, await getTargetRow(ctx, t.id));
};

test('an apt install and its removal by the software module are the app\'s; a package added by hand in the same hour is not', async () => {
  const add = await call('POST', '/api/v1/modules/software/packages', { name: 'htop', source: 'system', spec: { packageName: 'htop' } });
  assert.equal(add.statusCode, 200, add.body);
  const id = add.json().package.id;
  const job = await runPackage(id, docker01, 'install');
  // The machine's owner installs tmux by hand meanwhile: apt would say it is new, like a dependency of htop would be.
  ctx.world.host('docker01').installed.tmux = '3.5a-3';
  // ...but an upgrade by hand of something else is not an install's.
  ctx.world.host('docker01').installed.bash = '5.2.37-2+b11';
  await collect(docker01);
  let c = await changesOf(docker01);
  assert.deepEqual(c.map((x) => [x.change, x.name, x.byApp, x.why, x.jobId === job.id]), [
    ['changed', 'bash', false, null, false],
    ['added', 'htop', true, 'install of htop', true],
    ['added', 'tmux', true, 'installed with htop', true],
  ]);
  const rm = await runPackage(id, docker01, 'uninstall');
  await collect(docker01);
  c = (await changesOf(docker01)).slice(3);
  assert.deepEqual(c.map((x) => [x.change, x.name, x.byApp, x.why, x.jobId === rm.id]), [['removed', 'htop', true, 'removal of htop', true]]);
});

test('a winget install is the app\'s by the entry it leaves; a program installed by hand in the same hour is outside the app', async () => {
  const add = await call('POST', '/api/v1/modules/software/packages', { name: 'Firefox', source: 'winget', spec: { wingetId: 'Mozilla.Firefox' } });
  assert.equal(add.statusCode, 200, add.body);
  const job = await runPackage(add.json().package.id, app01, 'install');
  assert.equal(ctx.world.host('app01').installed['Mozilla.Firefox'], '145.0.1');
  ctx.world.host('app01').installed['VLC media player'] = '3.0.21';
  ctx.world.host('app01').installedInfo['VLC media player'] = { publisher: 'VideoLAN' };
  await collect(app01);
  const c = await changesOf(app01);
  assert.deepEqual(c.map((x) => [x.name, x.change, x.byApp, x.why, x.jobId === job.id]), [
    ['Mozilla Firefox (x64 en-US)', 'added', true, 'install of Firefox', true],
    ['VLC media player', 'added', false, null, false],
  ]);
  const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, job.id));
  assert.deepEqual(j.memo.touches, { kind: 'winget', op: 'install', name: 'Mozilla.Firefox', version: null });
});

test('the Installed page\'s routes: read only, and what they say', async () => {
  const ov = (await call('GET', '/api/v1/installed')).json();
  assert.equal(ov.machines.find((m: { name: string }) => m.name === 'app01').source, 'registry');
  assert.match(ov.sources.registry, /not read: per-user installs .* and what winget reports/);
  const s = (await call('GET', '/api/v1/installed/search?q=firefox')).json();
  assert.deepEqual(s.groups.map((g: { name: string }) => g.name), ['Mozilla Firefox (x64 en-US)']);
  const d = (await call('GET', `/api/v1/installed/package?name=${encodeURIComponent('Microsoft Edge')}`)).json();
  assert.equal(d.group.entries[0].arch, 'x86');
  const out = (await call('GET', '/api/v1/installed/changes?outside=true&days=7')).json();
  assert.deepEqual(out.changes.map((x: { name: string }) => x.name).sort(), ['VLC media player', 'bash']);
  const mine = (await call('GET', `/api/v1/targets/${docker01.id}/installed?q=tm`)).json();
  assert.deepEqual(mine.packages.map((p: { name: string }) => p.name), ['tmux']);
  assert.equal((await call('GET', '/api/v1/installed/differ')).statusCode, 200);
  assert.equal((await call('GET', '/api/v1/installed/search')).statusCode, 400, 'q is required');
  assert.equal((await call('GET', '/api/v1/installed/changes?days=0')).statusCode, 400);
  // Signed out: nothing.
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/installed' })).statusCode, 401);
});
