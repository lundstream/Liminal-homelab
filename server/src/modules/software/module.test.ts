// The software installation module (item 16.3) on the fake homelab, through its
// routes and the core's schedules: off adds nothing; a package installs once, a
// second run does nothing and says so, removal, a failing install rolled back by the
// safety chain, an install by a library script with a detection rule, validation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../../test/helpers';
import { addFakeTarget } from '../../test/fixtures';
import { seedDemoWorld } from '../../providers/fake/world';
import { events, jobs, users } from '../../db/schema';
import { discoverAll } from '../../services/inventory';
import { setModuleEnabled } from '../host';
import { buildApp } from '../../http/app';
import { ensureSetupToken } from '../../auth/sessions';
import { JobRunner } from '../../jobs/engine';
import { workKinds } from '../../jobs/work';
import { createScript } from '../../services/scripts';
import { software } from '.';
import type { TargetRow } from '../../services/targets';

let ctx: TestContext;
let off: FastifyInstance;
let app: FastifyInstance;
let cookie = '';
let userId: string;
let runner: JobRunner;
let docker01: TargetRow;
let app01: TargetRow;

before(async () => {
  ctx = await createTestContext({}, [], [software]);
  seedDemoWorld(ctx.world);
  off = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await off.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  [{ id: userId }] = await ctx.db.select({ id: users.id }).from(users);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  app01 = await addFakeTarget(ctx, userId, 'windows', 'app01');
  await discoverAll(ctx);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => {
  await off.close();
  await app?.close();
  await ctx.close();
});

const call = (a: FastifyInstance, method: 'GET' | 'POST', url: string, payload?: unknown) =>
  a.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

async function finish(jobId: string) {
  for (let i = 0; i < 20; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
    if (j.status !== 'waiting') return j;
    ctx.clock.advance(2 * 60_000);
  }
  throw new Error('the job did not finish');
}

/** Pick targets and a schedule, as the UI does after "Add a package": preview, save, the dry run, then run now. */
async function installOn(itemId: string, version: number, target: TargetRow, op: 'install' | 'uninstall' = 'install') {
  const what = { kind: 'software.package', itemId, version, op };
  const p = (await call(app, 'POST', '/api/v1/schedules/preview', { what, targeting: { kind: 'targets', ids: [target.id] }, timing: { kind: 'manual' } })).json();
  const res = await call(app, 'POST', '/api/v1/schedules', {
    name: `${op}-${Math.random().toString(36).slice(2, 8)}`, what, targeting: { kind: 'targets', ids: [target.id] }, timing: { kind: 'manual' },
    confirmedTargetIds: p.resolution.included.map((t: { id: string }) => t.id),
  });
  assert.equal(res.statusCode, 200, res.body);
  const s = res.json().schedule;
  const dry = await finish(s.lastRun.targets[0].jobId);
  const run = async () => {
    const r = (await call(app, 'POST', `/api/v1/schedules/${s.id}/run`)).json();
    return finish(r.jobs[0].id);
  };
  return { s, dry, run, preview: p };
}

const snapshots = () => ctx.world.calls.filter((c) => c.startsWith('hv:createSnapshot')).length;

test('switched off, the module adds no routes and nothing to schedule', async () => {
  assert.equal((await call(off, 'GET', '/api/v1/modules/software/packages')).statusCode, 404);
  assert.equal(workKinds().some((k) => k.kind === 'software.package'), false);
  assert.equal((await call(off, 'POST', '/api/v1/modules/software/files')).statusCode, 404);
  // Switched on and started: its routes, its page and its kind of work exist.
  await setModuleEnabled(ctx, userId, 'software', true);
  await ctx.modules.start();
  app = await buildApp(ctx, { logger: false });
  assert.equal((await call(app, 'GET', '/api/v1/modules/software/packages')).statusCode, 200);
  assert.ok(workKinds().some((k) => k.kind === 'software.package'));
  const info = (await ctx.modules.info()).find((m) => m.manifest.id === 'software')!;
  assert.deepEqual(info.manifest.permissions, ['targets.act', 'files.store']);
  assert.deepEqual(info.pages, [{ path: '', title: 'Software', nav: true, group: 'patching' }]);
});

test('a distribution package: installed once, a second run does nothing and says so, then removed', async () => {
  const add = await call(app, 'POST', '/api/v1/modules/software/packages', { name: 'htop', source: 'system', spec: { packageName: 'htop' } });
  assert.equal(add.statusCode, 200, add.body);
  const id = add.json().package.id;
  const { dry, run, preview } = await installOn(id, 1, docker01);
  assert.match(preview.work.summary, /htop .* with apt or dnf, as root; "already installed" from the package database/);
  assert.equal(dry.status, 'succeeded');
  const plan = dry.plan as Record<string, any>;
  assert.match(plan.action.command, /apt-get install -y -q .* htop$/);
  assert.equal(plan.state, 'htop is not installed');

  const before = snapshots();
  const first = await run();
  assert.equal(first.status, 'succeeded', first.summary ?? '');
  assert.match(first.summary ?? '', /^Installed htop in 1 s; healthy$/);
  assert.equal(snapshots(), before + 1);
  assert.equal(ctx.world.host('docker01').installed.htop, '3.4.1-5');

  // Again: nothing to do, said plainly, and no snapshot taken for nothing.
  const second = await run();
  assert.equal(second.status, 'succeeded');
  assert.equal(second.summary, 'Already installed: htop 3.4.1-5 is installed; nothing to do');
  assert.equal(snapshots(), before + 1);

  // Removal through its own schedule.
  const rm = await installOn(id, 1, docker01, 'uninstall');
  const removed = await rm.run();
  assert.match(removed.summary ?? '', /^Removed htop in 1 s; healthy$/);
  assert.equal(ctx.world.host('docker01').installed.htop, undefined);
  const again = await rm.run();
  assert.equal(again.summary, 'Not installed: htop is not installed; nothing to remove');
});

test('an install that fails is rolled back by the safety chain, and the owner is told', async () => {
  const add = await call(app, 'POST', '/api/v1/modules/software/packages', { name: 'no-such-tool', source: 'system', spec: { packageName: 'no-such-tool' } });
  const { dry, run } = await installOn(add.json().package.id, 1, docker01);
  // The dry run warns that the package lists do not know it, but a real run refreshes them first.
  assert.equal(dry.status, 'succeeded');
  assert.ok(((dry.plan as Record<string, any>).checks as Array<{ name: string; warning?: boolean }>).some((c) => c.name === 'In the package lists' && c.warning));
  const job = await run();
  assert.equal(job.status, 'rolled_back');
  assert.match(job.summary ?? '', /^Rolled back after apt-get exited with 100 while installing no-such-tool: E: Unable to locate package no-such-tool; healthy again$/);
  const [ev] = await ctx.db.select().from(events).where(eq(events.jobId, job.id));
  assert.equal(ev.type, 'rollback_performed');
  assert.match(ev.title, /docker01: install of no-such-tool rolled back/);
});

test('an install that breaks the machine is rolled back, and the package is gone again', async () => {
  const add = await call(app, 'POST', '/api/v1/modules/software/packages', { name: 'sl', source: 'system', spec: { packageName: 'sl' } });
  const h = ctx.world.host('docker01');
  h.healthFailsAfterApply = true;
  try {
    const { run } = await installOn(add.json().package.id, 1, docker01);
    const job = await run();
    assert.equal(job.status, 'rolled_back');
    assert.match(job.summary ?? '', /after a failed health check; healthy again/);
    assert.equal(h.installed.sl, undefined, 'the snapshot rollback took the package away again');
  } finally {
    h.healthFailsAfterApply = false;
    h.broken = false;
  }
});

test('an install by a library script, with a detection rule: the second run does nothing', async () => {
  const { script } = await createScript(ctx, userId, { name: 'install-sl', language: 'sh', body: 'apt-get install -y sl' });
  const add = await call(app, 'POST', '/api/v1/modules/software/packages', {
    name: 'sl by script', source: 'script', spec: { scriptId: script.id, scriptVersion: 1, detection: { kind: 'file', path: '/usr/games/sl' } },
  });
  assert.equal(add.statusCode, 200, add.body);
  const { run, preview } = await installOn(add.json().package.id, 1, docker01);
  assert.deepEqual(preview.work.ops, ['install']);
  const first = await run();
  assert.equal(first.status, 'succeeded', first.summary ?? '');
  assert.match(first.summary ?? '', /install-sl v1 exited 0/);
  const second = await run();
  assert.equal(second.summary, 'Already installed: /usr/games/sl exists; nothing to do');
});

test('a new version is added beside the old one, which stays as it was', async () => {
  const add = await call(app, 'POST', '/api/v1/modules/software/packages', { name: 'tree', source: 'system', spec: { packageName: 'tree' } });
  const id = add.json().package.id;
  const v2 = await call(app, 'POST', `/api/v1/modules/software/packages/${id}/versions`, { spec: { packageName: 'tree', packageVersion: '2.2.1-1' }, note: 'pinned' });
  assert.equal(v2.json().version, 2);
  const list = (await call(app, 'GET', '/api/v1/modules/software/packages')).json().packages;
  const tree = list.find((p: { id: string }) => p.id === id);
  assert.deepEqual(tree.versions.map((v: { version: number }) => v.version), [2, 1]);
  assert.equal(tree.versions[1].spec.packageVersion, null);
  const work = (await call(app, 'GET', '/api/v1/work')).json().kinds.find((k: { kind: string }) => k.kind === 'software.package');
  assert.ok(work.items.some((i: { name: string; versions: unknown[] }) => i.name === 'tree' && i.versions.length === 2));
});

test('the form says what is wrong', async () => {
  const bad = async (body: unknown, re: RegExp) => {
    const r = await call(app, 'POST', '/api/v1/modules/software/packages', body);
    assert.equal(r.statusCode, 400, r.body);
    assert.match(r.json().error, re);
  };
  await bad({ name: 'x', source: 'system', spec: { packageName: 'rm -rf /' } }, /package name is the name apt or dnf knows/);
  await bad({ name: 'x', source: 'winget', spec: { wingetId: 'not an id' } }, /winget id is like/);
  await bad({ name: 'x', source: 'script', spec: { scriptId: 'nope', scriptVersion: 1 } }, /Pick a script from the library/);
  await bad({ name: 'x', source: 'script', spec: { scriptId: '00000000-0000-4000-8000-000000000000', scriptVersion: 1, detection: { kind: 'registry', key: 'HKLM\\X' } } }, /Registry rules are for Windows/);
  await bad({ name: 'x', source: 'zip', spec: { fileId: '00000000-0000-4000-8000-000000000000', installCommand: 'setup.exe /S' } }, /uploaded file was not found/);
  const dup = await call(app, 'POST', '/api/v1/modules/software/packages', { name: 'HTOP', source: 'system', spec: { packageName: 'htop' } });
  assert.equal(dup.statusCode, 409);
  void app01;
});
