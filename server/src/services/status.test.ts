// Item 11: the overview's verdict. "On plan" only when nothing needs the owner;
// each problem shows up once, with where to look, and goes away when it is solved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { inventoryItems, jobs, rings, safetyNets, users } from '../db/schema';
import { cleanupSafetyNets } from '../jobs/planner';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { createJob, JobRunner } from '../jobs/engine';
import { PATCH } from '../jobs/patch';
import { discoverAll } from './inventory';
import { collectAllStates } from './state';
import { setContainerExclusion, setContainerRings, setTargetRing } from './rings';
import { saveMailConfig } from './mail';
import { computeStatus } from './status';
import type { TargetRow } from './targets';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId: string;
let docker01: TargetRow;
let runner: JobRunner;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => {
  await app.close();
  await ctx.close();
});

const call = (method: 'GET' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });
const keys = async () => (await computeStatus(ctx)).items.map((i) => i.key);
async function signInAgain() {
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-liminal': '1' }, payload: { username: 'owner', password: 'correct horse battery' } });
  assert.equal(res.statusCode, 200);
  cookie = String(res.headers['set-cookie']).split(';')[0];
}

async function runToEnd(id: string) {
  for (let i = 0; i < 30; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
    if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.status)) return j;
    ctx.clock.advance(61_000);
  }
  throw new Error('job did not finish');
}

test('an empty install has nothing to report', async () => {
  const s = await computeStatus(ctx);
  assert.equal(s.onPlan, true);
  assert.deepEqual(s.items, []);
  assert.equal(s.facts.targets, 0);
});

test('a new homelab lists what is missing: rings, mail', async () => {
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);
  await collectAllStates(ctx);
  const s = await computeStatus(ctx);
  assert.equal(s.onPlan, false);
  const k = s.items.map((i) => i.key);
  assert.ok(k.includes('no_ring'), k.join());
  assert.ok(k.includes('mail'), k.join());
  assert.equal(k.includes('no_safety_net'), false, 'docker01 is linked to its VM');
  assert.equal(s.items.find((i) => i.key === 'no_ring')!.link, '/rings');
  assert.equal(s.facts.targets, 3);
  assert.ok(s.facts.containers >= 3);
});

test('when everything has a ring, mail works and nothing failed, the homelab is on plan', async () => {
  const [testRing] = await ctx.db.select().from(rings).where(eq(rings.name, 'Test'));
  await setTargetRing(ctx, userId, docker01.id, testRing.id);
  const containers = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.kind, 'container'));
  const own = containers.filter((c) => !c.data.self);
  await setContainerRings(ctx, userId, own.slice(1).map((c) => c.id), testRing.id);
  await setContainerExclusion(ctx, userId, own[0].id, true, 'built locally, never pulled');
  await saveMailConfig(ctx, userId, {
    enabled: true, host: 'mail.test', port: 587, security: 'starttls', username: '', password: null, verifyTls: true,
    from: 'homelab@mail.test', to: ['owner@mail.test'], baseUrl: '',
  });
  // No findings and nothing pending, so nothing is overdue either.
  for (const h of ctx.world.hosts.values()) {
    h.updates = [];
    for (const c of h.containers) c.digest = ctx.world.registry.get(`${c.image}`) ?? c.digest;
  }
  ctx.world.registry.clear();
  await collectAllStates(ctx);
  const s = await computeStatus(ctx);
  assert.deepEqual(s.items.map((i) => `${i.key}: ${i.title}`), []);
  assert.equal(s.onPlan, true);
  assert.ok(s.facts.upToDate >= 1);

  const res = await call('GET', '/api/v1/status');
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status.onPlan, true);
});

test('a rollback needs attention until a later job of the same kind succeeds', async () => {
  const h = ctx.world.host('docker01');
  h.updates = [{ name: 'libfoo', currentVersion: '1.0', newVersion: '2.0', security: false, severity: null }];
  h.healthFailsAfterApply = true;
  await collectAllStates(ctx);
  const j = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  assert.equal((await runToEnd(j.id)).status, 'rolled_back');
  let s = await computeStatus(ctx);
  const item = s.items.find((i) => i.key === 'rolled_back')!;
  // Item 60a: it passed its check again, so the machine is healthy: said first, and a warning, not a red line.
  assert.equal(item.severity, 'warning');
  assert.match(item.title, /^1 machine healthy again after an update was rolled back this week$/);
  assert.equal(item.link, `/jobs/${j.id}`);
  assert.match(item.detail, /docker01/);
  assert.ok(s.items.some((i) => i.key === 'held'), 'the version is held');
  assert.equal(s.items.some((i) => i.key === 'rolled_back_unhealthy'), false);

  // A second rollback of the same machine names it once, with how often (found on the lab, item 45).
  h.updates = [{ name: 'libfoo', currentVersion: '1.0', newVersion: '2.1', security: false, severity: null }];
  await collectAllStates(ctx);
  const again = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  assert.equal((await runToEnd(again.id)).status, 'rolled_back');
  s = await computeStatus(ctx);
  assert.match(s.items.find((i) => i.key === 'rolled_back')!.detail, /^docker01 \(2 times\)\. /);

  h.healthFailsAfterApply = false;
  h.updates = [{ name: 'libfoo', currentVersion: '1.0', newVersion: '3.0', security: false, severity: null }];
  await collectAllStates(ctx);
  const ok = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  assert.equal((await runToEnd(ok.id)).status, 'succeeded');
  s = await computeStatus(ctx);
  assert.equal(s.items.some((i) => i.key === 'rolled_back'), false);
  assert.equal(s.facts.lastJob?.status, 'succeeded');
});

test('a safety-net snapshot the cleanup cannot delete is in the verdict until it is gone (item 29, D-177)', async () => {
  // The successful job of the test above left a snapshot kept 24 hours.
  const [net] = (await ctx.db.select().from(safetyNets).where(and(isNull(safetyNets.deletedAt), eq(safetyNets.kind, 'snapshot'))))
    .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime());
  assert.ok(net, 'a snapshot from the successful job');
  const guest = ctx.world.guest(net.vmid)!;
  guest.deleteFails = `VM ${net.vmid} is locked (backup)`;
  ctx.clock.advance(25 * 3600_000);
  await signInAgain(); // the session did not survive a day on the fake clock
  const r = await cleanupSafetyNets(ctx);
  assert.ok(r.failed >= 1);
  let item = (await computeStatus(ctx)).items.find((i) => i.key === 'safety_net_delete');
  assert.ok(item, 'a failed deletion is in the verdict, not only in the log');
  assert.equal(item.severity, 'warning');
  assert.match(item.title, /1 safety-net snapshot could not be deleted/);
  assert.match(item.detail, new RegExp(`${net.ref} of docker01 \\(VM ${net.vmid} on pve\\): VM ${net.vmid} is locked \\(backup\\)\\. The app tries again`));
  assert.equal(item.link, `/jobs/${net.jobId}`);
  const page = await call('GET', `/api/v1/jobs/${net.jobId}`);
  assert.equal(page.json().safetyNet.deleteError, `VM ${net.vmid} is locked (backup)`, 'the job page says why');

  // The cause goes away: the next cleanup deletes it and the line goes with it.
  delete guest.deleteFails;
  await cleanupSafetyNets(ctx);
  item = (await computeStatus(ctx)).items.find((i) => i.key === 'safety_net_delete');
  assert.equal(item, undefined);
  assert.equal((await call('GET', `/api/v1/jobs/${net.jobId}`)).json().safetyNet.deleteError, null);
});

test('an unreachable target and a job waiting for approval show up', async () => {
  await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'policy', createdBy: null, awaitingApproval: true, nodeKey: 'pve:pve' });
  ctx.world.host('docker01').reachable = false;
  await collectAllStates(ctx);
  ctx.clock.advance(5 * 3600_000);
  await collectAllStates(ctx);
  const k = await keys();
  assert.ok(k.includes('approval'), k.join());
  assert.ok(k.includes('unreachable'), k.join());
  ctx.world.host('docker01').reachable = true;
});

test('general settings: read, save, and a readable refusal out of range', async () => {
  const get = await call('GET', '/api/v1/settings/general');
  assert.equal(get.statusCode, 200);
  assert.equal(get.json().values['patch.snapshotRetentionHours'], 24);
  const put = await call('PUT', '/api/v1/settings/general', { 'patch.snapshotRetentionHours': 48, 'patch.backupStorage': 'pbs-main' });
  assert.equal(put.statusCode, 200, put.body);
  assert.equal(put.json().values['patch.snapshotRetentionHours'], 48);
  assert.equal(put.json().values['patch.backupStorage'], 'pbs-main');
  const bad = await call('PUT', '/api/v1/settings/general', { 'jobs.maxConcurrent': 50 });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error, /^Jobs at the same time: enter a number from 1 to 8$/);
  const badStorage = await call('PUT', '/api/v1/settings/general', { 'patch.backupStorage': 'rm -rf /' });
  assert.equal(badStorage.statusCode, 400);
});
