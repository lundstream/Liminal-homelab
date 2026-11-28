// Item 37: the Status page. Every machine and container, one state each, and why, taken only from
// what the app already has: connection tests, state collection, discovery, the job history and the
// planner. Problems first; each reason links to the job that explains it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { jobs, rings, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { createJob, JobRunner } from '../jobs/engine';
import { PATCH } from '../jobs/patch';
import { discoverAll } from './inventory';
import { collectAllStates } from './state';
import { setTargetRing } from './rings';
import { machineStatus, type MachineRow } from './machine-status';
import type { TargetRow } from './targets';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId: string;
let runner: JobRunner;
let pve: TargetRow;
let docker01: TargetRow;
let dc01: TargetRow;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
  runner = new JobRunner(ctx, { pollScale: 0 });
  pve = await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  dc01 = await addFakeTarget(ctx, userId, 'windows', 'app01', 'app01');
  await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);
  await collectAllStates(ctx);
});
after(async () => {
  await app.close();
  await ctx.close();
});

async function runToEnd(id: string) {
  for (let i = 0; i < 30; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
    if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.status)) return j;
    ctx.clock.advance(61_000);
  }
  throw new Error('job did not finish');
}
const row = async (name: string): Promise<MachineRow> => {
  const r = (await machineStatus(ctx)).rows.find((x) => x.name === name);
  assert.ok(r, `no row ${name}`);
  return r!;
};

test('every machine and container has a row; guests that are not targets are listed, templates are not', async () => {
  const s = await machineStatus(ctx);
  const names = s.rows.map((r) => `${r.kind}:${r.name}`);
  for (const n of ['proxmox:pve', 'linux:docker01', 'windows:app01', 'docker:docker01 containers', 'vm:pbs', 'vm:dc01', 'vm:liminal']) assert.ok(names.includes(n), `${n} in ${names.join()}`);
  assert.ok(s.rows.some((r) => r.kind === 'container'), 'the containers of docker01');
  assert.ok(!names.some((n) => n.includes('debian-template')), 'a template is not a machine');
  const d = await row('docker01');
  assert.equal(d.state, 'ok');
  assert.equal(d.where, 'VM 101 on pve');
  assert.equal(d.link, `/machines/${docker01.id}`);
  assert.match(d.reasons[0].text, /Not in a ring/);
  const pbs = await row('pbs');
  assert.equal(pbs.state, 'listed');
  assert.match(pbs.reasons[0].text, /Running in Proxmox; not added under Machines/);
  assert.equal((await row('pve')).state, 'ok');

  const res = await app.inject({ method: 'GET', url: '/api/v1/status/machines', headers: { cookie } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().rows.length, s.rows.length);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/status/machines' })).statusCode, 401, 'behind the sign-in');
});

test('a rollback after a failed health check names the check and the job, and the held versions', async () => {
  const h = ctx.world.host('docker01');
  h.updates = [{ name: 'libfoo', currentVersion: '1.0', newVersion: '2.0', security: false, severity: null }];
  h.healthFailsAfterApply = true;
  await collectAllStates(ctx);
  const j = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  assert.equal((await runToEnd(j.id)).status, 'rolled_back');
  const d = await row('docker01');
  // Item 60a: the rollback passed its check again, so the machine is healthy, and that is said first; what the last
  // job did comes after, with the job to open, and never decides the row.
  assert.equal(d.state, 'ok');
  assert.equal(d.label, 'Healthy');
  assert.equal(d.jobId, j.id, 'the job that explains it, still one click away');
  assert.notEqual(d.reasons[0].about, 'last-job', 'the health now first');
  const rb = d.reasons.find((r) => r.label === 'Rolled back')!;
  assert.equal(rb.about, 'last-job');
  assert.match(rb.text, /^Rolled back by Patch: docker01 after the health check failed: Services: Not running any more: nginx\.service; healthy again$/, 'the whole reason is kept');
  // Item 60b: one short sentence in plain words, without the check's detail.
  assert.equal(rb.short, 'An update was rolled back after the health check failed; it passed its check again');
  assert.ok(rb.at, 'with the time it happened');
  const held = d.reasons.find((r) => r.label === 'Held back')!;
  assert.equal(held.about, 'last-job');
  assert.match(held.text, /1 version held back after a rollback \(libfoo\)/);
  assert.ok(d.reasons.indexOf(rb) > d.reasons.findIndex((r) => r.about !== 'last-job'), 'the last job after the health now');
  const s = await machineStatus(ctx);
  assert.equal(s.counts.problem, 0, 'a machine healthy again is not a problem');
  // The overview says the same, health first: a warning, not a red line.
  const { computeStatus } = await import('./status');
  const item = (await computeStatus(ctx)).items.find((i) => i.key === 'rolled_back')!;
  assert.equal(item.severity, 'warning');
  assert.match(item.title, /^1 machine healthy again after an update was rolled back this week$/);
});

test('a job running now says so, with the job; a job waiting for approval needs a look', async () => {
  const h = ctx.world.host('app01');
  h.updates = [{ name: 'KB5068861', currentVersion: null, newVersion: 'KB5068861', security: true, severity: 'Critical' }];
  await collectAllStates(ctx);
  const j = await createJob(ctx, { type: PATCH, target: dc01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  let a = await row('app01');
  assert.equal(a.state, 'busy');
  assert.equal(a.label, 'Being patched');
  assert.equal(a.jobId, j.id);
  assert.match(a.reasons[0].text, /^Being patched now: Patch: app01 \(queued\)$/);
  await ctx.db.update(jobs).set({ status: 'awaiting_approval' }).where(eq(jobs.id, j.id));
  a = await row('app01');
  assert.equal(a.state, 'attention');
  assert.match(a.reasons[0].text, /waits for your approval/);
  await ctx.db.update(jobs).set({ status: 'cancelled', finishedAt: ctx.clock.now() }).where(eq(jobs.id, j.id));
  assert.equal((await row('app01')).state, 'ok', 'a cancelled job is no reason');
});

test('a guest stopped in Proxmox, and a node whose API does not answer', async () => {
  ctx.world.cluster.guests.find((g) => g.vmid === 103)!.status = 'stopped';
  await discoverAll(ctx);
  const a = await row('app01');
  assert.equal(a.state, 'down');
  assert.equal(a.label, 'Stopped');
  assert.match(a.reasons[0].text, /^Stopped in Proxmox \(the guest is stopped\)$/);
  ctx.world.cluster.guests.find((g) => g.vmid === 103)!.status = 'running';
  await discoverAll(ctx);
  assert.equal((await row('app01')).state, 'ok');

  // The node stops answering; after the unreachable setting (4 h) it is down. This node has an SSH
  // key, so its state collection tells (an inventory-only node: its discovery, D-179).
  ctx.world.host('pve').reachable = false;
  await discoverAll(ctx);
  await collectAllStates(ctx);
  assert.equal((await row('pve')).state, 'attention', 'one failed discovery is not yet an outage');
  ctx.clock.advance(5 * 3600_000);
  await discoverAll(ctx);
  await collectAllStates(ctx);
  const p = await row('pve');
  assert.equal(p.state, 'down');
  assert.match(p.reasons[0].text, /^Its API does not answer/);
  const d = await row('app01');
  assert.ok(d.reasons.some((r) => r.label === 'Node unreachable' && /Its Proxmox node pve does not answer/.test(r.text)), JSON.stringify(d.reasons));
  ctx.world.host('pve').reachable = true;
  await discoverAll(ctx);
  await collectAllStates(ctx);
  assert.equal((await row('pve')).state, 'ok');
  assert.ok(!(await row('app01')).reasons.some((r) => r.label === 'Node unreachable'));
});

test('answers, but a named health check still fails after the rollback', async () => {
  const at = ctx.clock.now();
  const [j] = await ctx.db.insert(jobs).values({
    type: PATCH, status: 'rolled_back', targetId: dc01.id, zoneId: dc01.zoneId, executor: 'core', trigger: 'manual',
    summary: 'Rolled back after a failed health check; still unhealthy after rollback', createdAt: at, startedAt: at, finishedAt: at,
    memo: {
      unhealthy: true, rolledBack: true,
      health: { ok: false, checks: [{ name: 'Reachable', ok: true, detail: 'ssh' }, { name: 'tcp check', ok: false, detail: 'port 443 refused' }] },
      recheck: { ok: false, checks: [{ name: 'Reachable', ok: true, detail: 'ssh' }, { name: 'tcp check', ok: false, detail: 'port 443 refused' }] },
    },
  }).returning();
  const a = await row('app01');
  assert.equal(a.state, 'problem');
  assert.equal(a.label, 'Check failing');
  assert.equal(a.jobId, j.id);
  assert.match(a.reasons[0].text, /^Answers, but its health check still fails after the rollback by Patch: app01: tcp check: port 443 refused$/);
  // Item 60a: not healthy, and that is said first, as the machine's state; short, with the whole text kept.
  assert.equal(a.reasons[0].about, undefined);
  assert.equal(a.reasons[0].short, 'Its health check still fails after a rollback');
  const { computeStatus } = await import('./status');
  const bad = (await computeStatus(ctx)).items.find((i) => i.key === 'rolled_back_unhealthy')!;
  assert.equal(bad.severity, 'critical');
  assert.match(bad.title, /^1 machine not healthy after a rollback$/);
  assert.match(bad.detail, /^app01\. /);
  // Item 62: a script that failed and was rolled back did not "fail to install" (found on the lab's wall view).
  await ctx.db.insert(jobs).values({
    type: 'script', status: 'rolled_back', targetId: docker01.id, zoneId: docker01.zoneId, executor: 'core', trigger: 'schedule',
    summary: 'Rolled back: it exited with 1, expected 0', createdAt: at, startedAt: at, finishedAt: at,
    memo: { applyError: 'It exited with 1, expected 0', rolledBack: true, recheck: { ok: true, checks: [] } },
  });
  const scripted = (await row('docker01')).reasons.find((r) => r.about === 'last-job' && /script/i.test(r.short ?? ''))!;
  assert.equal(scripted.short, 'A script was rolled back after it failed; it passed its check again');
  // Older than a week, it is history.
  ctx.clock.advance(8 * 86400_000);
  await collectAllStates(ctx);
  assert.notEqual((await row('app01')).label, 'Check failing');
});

test('past the patch deadline, and a container that is not running', async () => {
  const [ring] = await ctx.db.select().from(rings).where(eq(rings.name, 'Test'));
  await ctx.db.update(rings).set({ deadlineDays: 1 }).where(eq(rings.id, ring.id));
  await setTargetRing(ctx, userId, dc01.id, ring.id);
  ctx.clock.advance(3 * 86400_000);
  await collectAllStates(ctx);
  const a = await row('app01');
  assert.equal(a.state, 'attention');
  assert.equal(a.label, 'Past deadline');

  const c = ctx.world.host('docker01').containers.find((x) => !x.labels?.['homelab.liminal.self'])!;
  c.state = 'exited';
  await discoverAll(ctx);
  const cr = await row(c.name);
  assert.equal(cr.kind, 'container');
  assert.equal(cr.state, 'down');
  assert.equal(cr.label, 'Not running');
  assert.equal(cr.where, 'on docker01 containers');
  const s = await machineStatus(ctx);
  assert.equal(s.rows[0].state, 'down', 'down comes first');
});
