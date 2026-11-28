// Item 63 (brief continuation 10): the second outside review (ChatGPT, reading main b7083fc without running it) said
// that a job could change a machine without its safety net after a restart at the wrong moment, run outside the window
// it was planned for, roll back over the wrong guest, or lose its record when its machine was deleted. Each test here
// makes the reported case happen; they failed on b7083fc.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { healthChecks, inventoryItems, jobs, jobSteps, pendingUpdates, safetyNets, targets, users } from '../db/schema';
import { discoverAll, forgetItem, linkTargetToGuest } from '../services/inventory';
import { collectAllStates } from '../services/state';
import { deleteTarget, getTargetRow, updateTarget, type TargetRow } from '../services/targets';
import { createZone, moveTarget } from '../services/zones';
import { moveCredential, updateCredential } from '../services/credentials';
import { createRing, setContainerRings, setTargetRing } from '../services/rings';
import { createJob, JobRunner } from './engine';
import { PATCH } from './patch';
import { CONTAINER_UPDATE } from './container';
import { registerActionJobType } from './action';
import { approveJob, WINDOW_RING } from './planner';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { containerHealth } from '../providers/docker-update';
import type { DockerApi } from '../transport/docker-api';
import type { JobIO } from '../providers/types';

let ctx: TestContext;
let userId: string;
let pve: TargetRow;
let docker01: TargetRow;
let host: TargetRow;
let runner: JobRunner;
let app: FastifyInstance;
let cookie = '';

// The core's chain for scripts and installs, with an action of its own (a script that changes nothing on the fake).
const TEST_ACTION = 'test_action_c10';
registerActionJobType({
  type: TEST_ACTION, title: 'Test action',
  resolve: async () => ({ kind: 'script', language: 'sh', name: 'noop', version: 1, body: 'true', params: [], expectedExitCodes: [0], timeoutSeconds: 60 }),
});

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  [{ id: userId }] = await ctx.db.select({ id: users.id }).from(users);
  pve = await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  host = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  ctx.clock.set(new Date(2026, 10, 21, 12, 0));
  await discoverAll(ctx);
  await collectAllStates(ctx);
  docker01 = await getTargetRow(ctx, docker01.id);
  host = await getTargetRow(ctx, host.id);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => {
  await app.close();
  await ctx.close();
});

beforeEach(async () => {
  await ctx.db.delete(jobs);
  await ctx.db.delete(healthChecks);
  await ctx.db.delete(pendingUpdates); // versions held back by an earlier test's rollback
  ctx.world.calls.splice(0);
  const h = ctx.world.host('docker01');
  h.healthFailsAfterApply = false;
  h.rebootAfterApply = false;
  h.applyFails = null;
  h.broken = false;
  h.reachable = true;
  h.updates = [{ name: 'libz', currentVersion: '1', newVersion: '2', security: true, severity: null }];
  const g = guest('docker01');
  delete g.createFails;
  g.snapshotCapable = true;
  ctx.world.backupOk = true;
  ctx.clock.set(new Date(2026, 10, 21, 12, 0));
  await ctx.db.update(targets).set({ guestLinkManual: false }).where(eq(targets.id, docker01.id));
  await discoverAll(ctx);
  await collectAllStates(ctx);
  docker01 = await getTargetRow(ctx, docker01.id);
});

const guest = (name: string) => ctx.world.cluster.guests.find((g) => g.name === name)!;
const job = async (id: string) => (await ctx.db.select().from(jobs).where(eq(jobs.id, id)))[0];
const steps = async (id: string) => Object.fromEntries((await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, id))).map((s) => [s.key, s.status]));
const applied = () => ctx.world.calls.filter((c) => c.startsWith('linux:applyUpdates:docker01')).length;
const patchJob = (opts: { notAfter?: Date | null } = {}) =>
  createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve', ...opts });
/** Signs in at the test clock's time (the tests move it by days, past a session's idle time), then calls. */
async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-liminal': '1' }, payload: { username: 'owner', password: 'correct horse battery' } });
  assert.equal(res.statusCode, 200, res.body);
  cookie = String(res.headers['set-cookie']).split(';')[0];
  return app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });
}

async function runToEnd(id: string, r: JobRunner = runner) {
  for (let i = 0; i < 40; i++) {
    await r.drain();
    const j = await job(id);
    if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.status)) return j;
    ctx.clock.advance(31_000);
  }
  throw new Error('did not finish');
}

/** Drives until the job waits (for its reboot), then returns. */
async function runUntilWaiting(id: string) {
  for (let i = 0; i < 10; i++) {
    await runner.drain();
    if ((await job(id)).status === 'waiting') return;
  }
  const j = await job(id);
  throw new Error(`the job never waited: ${j.status}, ${j.summary}`);
}

/**
 * A context whose process "dies" at a chosen moment: once `diesWhen` (asked after every statement and transaction it
 * ran has finished) says so, every later call to its database throws, as nothing more is written by a process that is
 * gone. What had been written stays, as it would after a power cut.
 */
function dyingWhen(base: TestContext, diesWhen: () => Promise<boolean>) {
  let dead = false;
  const died = () => new Error('the process died here');
  const after = async <T>(p: PromiseLike<T>): Promise<T> => {
    const v = await p;
    if (!dead && (await diesWhen())) dead = true;
    return v;
  };
  const wrap = <T extends object>(b: T): T => new Proxy(b, {
    get(t, p, recv) {
      const v = Reflect.get(t, p, recv);
      if (p === 'then') {
        return (ok: (x: unknown) => unknown, bad: (e: unknown) => unknown) =>
          (dead ? Promise.reject(died()) : after(t as unknown as PromiseLike<unknown>)).then(ok, bad);
      }
      if (typeof v === 'function') {
        return (...a: unknown[]) => {
          if (dead) throw died();
          const out = (v as (...x: unknown[]) => unknown).apply(t, a);
          if (out === t) return recv;
          return out && typeof out === 'object' ? wrap(out as object) : out;
        };
      }
      return v;
    },
  });
  const db = new Proxy(base.db, {
    get(t, p, recv) {
      if (p === 'select' || p === 'update' || p === 'insert' || p === 'delete') {
        return (...a: unknown[]) => {
          if (dead) throw died();
          return wrap((t[p] as (...x: unknown[]) => object).apply(t, a));
        };
      }
      if (p === 'transaction' || p === 'execute') {
        return async (arg: unknown) => {
          if (dead) throw died();
          return after((t[p] as (x: unknown) => Promise<unknown>).call(t, arg));
        };
      }
      return Reflect.get(t, p, recv);
    },
  });
  return { ctx: { ...base, db } as TestContext, isDead: () => dead, kill: () => { dead = true; } };
}

/** Runs a first runner until it dies, then a second one after the first one's lease ran out; the job's end. */
async function dieThenTakeOver(id: string, diesWhen: () => Promise<boolean>, laterMs = 6 * 60_000) {
  const dying = dyingWhen(ctx, diesWhen);
  await new JobRunner(dying.ctx, { pollScale: 0 }).drain().catch(() => undefined);
  assert.ok(dying.isDead(), 'the first runner died where the test asked');
  ctx.clock.advance(laterMs);
  return runToEnd(id, new JobRunner(ctx, { pollScale: 0 }));
}

// ---- a. a failed step and its consequence in one transaction; the last guard -------------------------------------

test('63a: the snapshot fails and the runner dies right after saving the step: the next runner never installs', async () => {
  guest('docker01').createFails = 'VM 101 is locked (backup)';
  const j = await patchJob();
  const end = await dieThenTakeOver(j.id, async () => (await steps(j.id)).safety_net === 'failed');
  assert.equal(applied(), 0, 'the package manager never ran');
  assert.ok(['failed', 'stopped'].includes(end.status), `${end.status}: ${end.summary}`);
  assert.equal((await steps(j.id)).apply, 'skipped');
});

test('63a: the install fails and the runner dies right after saving the step: the rollback still happens', async () => {
  ctx.world.host('docker01').applyFails = 'dpkg: error processing package libz (--configure)';
  const j = await patchJob();
  const end = await dieThenTakeOver(j.id, async () => (await steps(j.id)).apply === 'failed');
  assert.equal(end.status, 'rolled_back', `${end.status}: ${end.summary}`);
  assert.equal((await steps(j.id)).rollback, 'succeeded');
  assert.match(String(end.memo.applyError), /dpkg: error processing package libz/);
});

/** Marks a job's safety-net step as given state, as an interrupted older runner could leave it, with the job queued. */
async function brokenNet(id: string, status: 'failed' | 'skipped') {
  await ctx.db.update(jobSteps).set({ status }).where(and(eq(jobSteps.jobId, id), eq(jobSteps.key, 'safety_net')));
}

test('63a: the last guard: a patch whose safety net is not recorded never reaches the package manager', async () => {
  for (const status of ['failed', 'skipped'] as const) {
    await ctx.db.delete(jobs);
    ctx.world.calls.splice(0);
    const j = await patchJob();
    await brokenNet(j.id, status);
    const end = await runToEnd(j.id);
    assert.equal(applied(), 0, `the package manager never ran (safety net ${status})`);
    assert.equal(end.status, 'stopped', `${end.status}: ${end.summary}`);
    assert.match(String(end.summary), /no verified safety net/i);
  }
});

test('63a: the last guard holds for the chain of scripts and installs, and for a container update', async () => {
  const j = await createJob(ctx, { type: TEST_ACTION, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  await brokenNet(j.id, 'skipped');
  const end = await runToEnd(j.id);
  assert.equal(ctx.world.calls.filter((c) => c.startsWith('linux:runAction:docker01')).length, 0, 'the script never ran');
  assert.equal(end.status, 'stopped', `${end.status}: ${end.summary}`);

  ctx.world.registry.set(ctx.world.host('docker01').containers[0].image, 'sha256:newer-c10');
  const name = ctx.world.host('docker01').containers[0].name;
  const c = await createJob(ctx, { type: CONTAINER_UPDATE, target: host, subject: name, dryRun: false, trigger: 'manual', createdBy: userId, params: { container: name }, nodeKey: `docker:${host.id}` });
  await brokenNet(c.id, 'skipped');
  const cend = await runToEnd(c.id);
  assert.equal(ctx.world.calls.filter((x) => x === `docker:applyUpdates:${name}`).length, 0, 'the container was not updated');
  assert.equal(cend.status, 'stopped', `${cend.status}: ${cend.summary}`);
});

test('63a: a script approved to run without a safety net still runs (the deliberate exception stays)', async () => {
  const j = await createJob(ctx, { type: TEST_ACTION, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve', params: { safetyNet: false } });
  const end = await runToEnd(j.id);
  assert.equal(end.status, 'succeeded', `${end.status}: ${end.summary}`);
  assert.equal(ctx.world.calls.filter((c) => c.startsWith('linux:runAction:docker01')).length > 0, true);
});

test('66a, written down (docs/known-limitations.md 1): a runner that dies after issuing a reboot is followed by a second reboot', async () => {
  ctx.world.host('docker01').rebootAfterApply = true;
  const j = await patchJob();
  const dying = dyingWhen(ctx, async () => false);
  const { executor } = await ctx.executors.forZone(docker01.zoneId);
  const original = executor.reboot.bind(executor);
  // The process dies right after the reboot was sent, before the step's notes say so.
  executor.reboot = async (...a: Parameters<typeof executor.reboot>) => {
    await original(...a);
    dying.kill();
  };
  try {
    await new JobRunner(dying.ctx, { pollScale: 0 }).drain().catch(() => undefined);
  } finally {
    executor.reboot = original;
  }
  assert.ok(dying.isDead());
  ctx.clock.advance(6 * 60_000);
  const end = await runToEnd(j.id, new JobRunner(ctx, { pollScale: 0 }));
  assert.equal(end.status, 'succeeded', `${end.status}: ${end.summary}`);
  assert.equal(ctx.world.calls.filter((c) => c === 'linux:reboot:docker01').length, 2, 'the machine was rebooted twice: this is the limitation');
});

// ---- b. a manual container update "in the next window" --------------------------------------------------------------

test('63b: a container updated "in the next window" by the API waits for its ring\'s window, with both bounds', async () => {
  const c = ctx.world.host('docker01').containers[0];
  ctx.world.registry.set(c.image, 'sha256:newer-c10b');
  await collectAllStates(ctx);
  const ring = await createRing(ctx, userId, { name: 'C10 containers on Sundays', delayDays: 0, deadlineDays: 30, mode: 'automatic', window: { days: [0], start: '02:00', durationMinutes: 120 } });
  const [item] = await ctx.db.select().from(inventoryItems).where(and(eq(inventoryItems.kind, 'container'), eq(inventoryItems.name, c.name)));
  await setContainerRings(ctx, userId, [item.id], ring.id);
  ctx.clock.set(new Date(2026, 10, 25, 10, 0)); // a Wednesday
  const r = await call('POST', '/api/v1/jobs', { type: CONTAINER_UPDATE, targetIds: [host.id], containers: [c.name], dryRun: false, when: 'window' });
  assert.equal(r.statusCode, 200, r.body);
  const j = await job(r.json().jobs[0].jobId);
  assert.deepEqual(j.runAfter, new Date(2026, 10, 29, 2, 0), 'the next Sunday window');
  assert.deepEqual(j.notAfter, new Date(2026, 10, 29, 4, 0));
  assert.equal(j.params[WINDOW_RING], ring.id);
  await runner.drain();
  assert.equal((await job(j.id)).startedAt, null, 'nothing ran on Wednesday');
  await setContainerRings(ctx, userId, [item.id], null);
});

test('63b: a container in no ring "in the next window" is refused, and no job of the batch is made', async () => {
  const [a, b] = ctx.world.host('docker01').containers;
  const ring = await createRing(ctx, userId, { name: 'C10 one container', delayDays: 0, deadlineDays: 30, mode: 'automatic', window: { days: [0], start: '02:00', durationMinutes: 120 } });
  const [item] = await ctx.db.select().from(inventoryItems).where(and(eq(inventoryItems.kind, 'container'), eq(inventoryItems.name, a.name)));
  await setContainerRings(ctx, userId, [item.id], ring.id);
  const r = await call('POST', '/api/v1/jobs', { type: CONTAINER_UPDATE, targetIds: [host.id], containers: [a.name, b.name], dryRun: false, when: 'window' });
  assert.equal(r.statusCode, 400, r.body);
  assert.match(r.body, /no maintenance window/);
  assert.equal((await ctx.db.select().from(jobs).where(eq(jobs.targetId, host.id))).length, 0, 'no job was made');
  await setContainerRings(ctx, userId, [item.id], null);
});

// ---- c. the window, checked again right before the first change --------------------------------------------------

test('63c: a job claimed a minute before its window closes does not start installing after it closed', async () => {
  const { executor } = await ctx.executors.forZone(docker01.zoneId);
  const original = executor.preflight.bind(executor);
  // The preflight takes two minutes, as a slow one can.
  executor.preflight = async (...a: Parameters<typeof executor.preflight>) => {
    ctx.clock.advance(2 * 60_000);
    return original(...a);
  };
  try {
    const j = await patchJob({ notAfter: new Date(ctx.clock.now().getTime() + 60_000) });
    const end = await runToEnd(j.id);
    assert.equal(applied(), 0, 'nothing was installed after the window closed');
    assert.equal(end.status, 'cancelled', `${end.status}: ${end.summary}`);
    assert.match(String(end.summary), /window closed .*before anything was changed/i);
  } finally {
    executor.preflight = original;
  }
});

test('63c: a job resumed the next day after a restart does not begin to change its machine', async () => {
  const j = await patchJob({ notAfter: new Date(ctx.clock.now().getTime() + 60 * 60_000) });
  const end = await dieThenTakeOver(j.id, async () => (await steps(j.id)).preflight === 'succeeded', 24 * 3600_000);
  assert.equal(applied(), 0, 'nothing was installed the next day');
  assert.equal(end.status, 'cancelled', `${end.status}: ${end.summary}`);
});

test('63c: once the change is under way the job finishes its chain, rollback included, after the window', async () => {
  const h = ctx.world.host('docker01');
  h.rebootAfterApply = true;
  h.healthFailsAfterApply = true;
  const j = await patchJob({ notAfter: new Date(ctx.clock.now().getTime() + 60_000) });
  const end = await runToEnd(j.id);
  assert.equal(applied(), 1);
  assert.equal(end.status, 'rolled_back', `${end.status}: ${end.summary}`);
  assert.match(String(end.summary), /after its maintenance window closed/);
});

// ---- d. the rollback acts on the guest the safety net was taken of -------------------------------------------------

const itemOf = async (name: string) => (await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.name, name)))[0];

test('63d: a machine with an active job cannot be linked to another guest, moved, or given another connection', async () => {
  ctx.world.host('docker01').rebootAfterApply = true;
  const j = await patchJob();
  await runUntilWaiting(j.id);
  const other = await itemOf('liminal');
  await assert.rejects(linkTargetToGuest(ctx, userId, docker01.id, other.id), /active job/);
  const zone = await createZone(ctx, userId, { name: 'C10 elsewhere' });
  await assert.rejects(moveTarget(ctx, userId, docker01.id, { zoneId: zone.id }), /active job/);
  await assert.rejects(updateTarget(ctx, userId, docker01.id, { address: 'fake:app01' }), /active job/);
  await updateTarget(ctx, userId, docker01.id, { name: 'docker01' }); // the name is no connection
  assert.equal((await getTargetRow(ctx, docker01.id)).guestItemId, docker01.guestItemId, 'still linked to its own guest');
  // Discovery leaves the link of a machine with an active job alone too.
  const own = guest('docker01');
  const ips = own.ips;
  own.ips = [];
  guest('liminal').ips = [...guest('liminal').ips, ...ips];
  await discoverAll(ctx);
  assert.equal((await getTargetRow(ctx, docker01.id)).guestItemId, docker01.guestItemId, 'discovery did not relink it');
  guest('liminal').ips = guest('liminal').ips.filter((ip) => !ips.includes(ip));
  own.ips = ips;
  await runToEnd(j.id);
});

test('item 67 (the review): a machine\'s credential cannot be moved to another zone or replaced under its active job', async () => {
  ctx.world.host('docker01').rebootAfterApply = true;
  const j = await patchJob();
  await runUntilWaiting(j.id);
  const credId = docker01.credentialId!;
  const zone = await createZone(ctx, userId, { name: 'C10 review elsewhere' });
  await assert.rejects(moveCredential(ctx, userId, credId, zone.id), /active job/);
  await assert.rejects(updateCredential(ctx, userId, credId, { username: 'someone-else' }), /active job/);
  await assert.rejects(updateCredential(ctx, userId, credId, { generate: true }), /active job/);
  await updateCredential(ctx, userId, credId, { name: 'test key' }); // a name is no connection
  assert.equal((await getTargetRow(ctx, docker01.id)).credentialId, credId, 'the machine keeps its key');
  const end = await runToEnd(j.id);
  assert.equal(end.status, 'succeeded', `${end.status}: ${end.summary}`);
});

test('63d: when the link changed under a job anyway, the rollback refuses instead of restoring over another guest', async () => {
  const g = guest('docker01');
  g.snapshotCapable = false; // a backup is the safety net
  const h = ctx.world.host('docker01');
  h.rebootAfterApply = true;
  h.healthFailsAfterApply = true;
  const j = await patchJob();
  await runUntilWaiting(j.id);
  const [net] = await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, j.id));
  assert.equal(net.vmid, 101);
  // Not through the app (it refuses now): the row changes under the job, as an older version let it.
  await ctx.db.update(targets).set({ guestItemId: (await itemOf('liminal')).id, guestLinkManual: true }).where(eq(targets.id, docker01.id));
  const end = await runToEnd(j.id);
  const vmid104 = guest('liminal').vmid;
  assert.equal(ctx.world.calls.filter((c) => c.startsWith(`hv:restoreBackup:${vmid104}:`)).length, 0, 'nothing was restored over the other guest');
  assert.equal(end.status, 'failed', `${end.status}: ${end.summary}`);
  assert.match(String(end.error), /taken of VM 101 .*now linked to VM 104/);
});

// ---- e. no deletion under an active job -------------------------------------------------------------------------

test('63e: a machine, its Proxmox node and its guest cannot be removed while a job for it is active', async () => {
  ctx.world.host('docker01').rebootAfterApply = true;
  const j = await patchJob();
  await runUntilWaiting(j.id);
  await assert.rejects(deleteTarget(ctx, userId, docker01.id), /active job/);
  await assert.rejects(deleteTarget(ctx, userId, pve.id), /active job/);
  const r = await call('DELETE', `/api/v1/targets/${docker01.id}`);
  assert.equal(r.statusCode, 409, r.body);
  // A guest that vanished from the inventory is not forgotten while its machine's job is active.
  const item = await itemOf('docker01');
  await ctx.db.update(inventoryItems).set({ vanishedAt: ctx.clock.now() }).where(eq(inventoryItems.id, item.id));
  await assert.rejects(forgetItem(ctx, userId, item.id), /active job/);
  await ctx.db.update(inventoryItems).set({ vanishedAt: null }).where(eq(inventoryItems.id, item.id));
  assert.ok(await job(j.id), 'the job is still there');
  assert.equal((await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, j.id))).length, 1, 'and its safety net record');
  await runToEnd(j.id);
});

test('63e: a job made while the machine is being deleted is never removed with it (no gap between check and delete)', async () => {
  const victim = await addFakeTarget(ctx, userId, 'linux', 'web-lab', 'c10-victim');
  const client = await ctx.db.$client.connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO jobs (type, status, dry_run, target_id, subject, zone_id, executor, trigger, params) VALUES ('patch', 'queued', false, $1, '', $2, 'core', 'manual', '{}')`, [victim.id, victim.zoneId]);
    const deleting = deleteTarget(ctx, userId, victim.id).then(() => null, (e: Error) => e);
    await new Promise((r) => setTimeout(r, 300));
    await client.query('COMMIT');
    const err = await deleting;
    assert.ok(err, 'the deletion was refused');
    assert.match(err.message, /active job/);
    assert.equal((await ctx.db.select().from(jobs).where(eq(jobs.targetId, victim.id))).length, 1, 'the job is still there');
  } finally {
    client.release();
  }
});

// ---- f. a command check on a container ----------------------------------------------------------------------------

test('63f: the container health check does not run command checks, so a command check on a container is refused', async () => {
  const stub = {
    connect: async () => undefined,
    json: async () => ({ State: { Running: true, Status: 'running', RestartCount: 0 }, RestartCount: 0 }),
    raw: async () => ({ status: 200, body: Buffer.alloc(0) }),
  } as unknown as DockerApi;
  const io = { memo: {}, log: async () => undefined } as unknown as JobIO;
  const res = await containerHealth(stub, 'docker01', 'web', [{ id: 'x', kind: 'command', command: 'false', expectExit: 0 }], io);
  assert.equal(res.ok, true, 'the check for containers leaves command checks out: so they must never be accepted for one');
  const name = ctx.world.host('docker01').containers[0].name;
  const r = await call('POST', `/api/v1/targets/${host.id}/health-checks`, { kind: 'command', subject: name, config: { command: 'false', expectExit: 0 } });
  assert.equal(r.statusCode, 400, r.body);
  assert.match(r.body, /HTTP or TCP check/);
});

test('63f: a container job with a command check saved earlier stops at its preflight, before anything changes', async () => {
  const c = ctx.world.host('docker01').containers[0];
  ctx.world.registry.set(c.image, 'sha256:newer-c10f');
  await ctx.db.insert(healthChecks).values({ targetId: host.id, subject: c.name, kind: 'command', config: { command: 'false', expectExit: 0 }, createdBy: userId });
  const j = await createJob(ctx, { type: CONTAINER_UPDATE, target: host, subject: c.name, dryRun: false, trigger: 'manual', createdBy: userId, params: { container: c.name }, nodeKey: `docker:${host.id}` });
  const end = await runToEnd(j.id);
  assert.equal(ctx.world.calls.filter((x) => x === `docker:applyUpdates:${c.name}`).length, 0, 'not updated');
  assert.equal(end.status, 'stopped', `${end.status}: ${end.summary}`);
  assert.match(String(end.summary), /command check/i);
});

// ---- g. approval of a job whose ring is not known -----------------------------------------------------------------

test('63g: a waiting job without the ring it was planned in is not approved for "the next window"', async () => {
  const ring = await createRing(ctx, userId, { name: 'C10 ring of today', delayDays: 0, deadlineDays: 30, mode: 'approve', window: { days: [0], start: '02:00', durationMinutes: 120 } });
  await setTargetRing(ctx, userId, docker01.id, ring.id);
  // A job made by the planner before the ring was stored on jobs (b7083fc and earlier for some paths).
  const [j] = await ctx.db.insert(jobs).values({
    type: PATCH, status: 'awaiting_approval', dryRun: false, targetId: docker01.id, subject: '', zoneId: docker01.zoneId, executor: 'core', trigger: 'policy',
    params: { ring: 'An older ring' },
  }).returning();
  await assert.rejects(approveJob(ctx, userId, j.id, false), /planned again|plan it again/i);
  assert.equal((await job(j.id)).status, 'awaiting_approval');
  await approveJob(ctx, userId, j.id, true);
  assert.equal((await job(j.id)).status, 'queued', 'approving it to run now still works');
  await setTargetRing(ctx, userId, docker01.id, null);
});
