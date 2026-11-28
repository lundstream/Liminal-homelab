// Item 59c (D-222): every change of a job's or a step's state is conditional on the state it expects, so two writers
// can never both win. The outside review of main 4d22fac said a cancel could overwrite a job the runner had just
// claimed and skip the steps the runner was working on. These tests make each race happen on purpose: one writer's
// read goes through, its write waits at a gate while the other writer runs, then the gate opens. They failed on that code.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, jobs, jobSteps, safetyNets } from '../db/schema';
import { discoverAll } from '../services/inventory';
import { collectAllStates } from '../services/state';
import { getTargetRow, type TargetRow } from '../services/targets';
import { cancelJob, createJob, JobRunner, registerJobType } from './engine';
import { PATCH } from './patch';
import { approveJob } from './planner';

let ctx: TestContext;
let userId: string;
let docker01: TargetRow;
let runner: JobRunner;

// A job type whose first step lets a test act while it runs (another runner taking the job over).
let during: (jobId: string) => Promise<'done' | 'wait' | 'throw'> = async () => 'done';
const secondRan: string[] = [];
registerJobType({
  type: 'test_takeover',
  title: 'Takeover test',
  steps: [
    {
      key: 'first', title: 'First', inDryRun: true, async run(s) {
        const what = await during(s.job.id);
        if (what === 'throw') throw new Error('the first step failed');
        if (what === 'wait') return { kind: 'wait', ms: 60_000, reason: 'a test wait' };
      },
    },
    { key: 'second', title: 'Second', inDryRun: true, async run(s) { secondRan.push(s.job.id); } },
  ],
  finish: () => ({ status: 'succeeded', summary: 'Done' }),
});

// Item 66a (brief continuation 10): a step that saves its notes after another runner took the job over.
const afterSave: string[] = [];
registerJobType({
  type: 'test_lost',
  title: 'Lost job test',
  steps: [{
    key: 'only', title: 'Only', inDryRun: true, async run(s) {
      await s.ctx.db.update(jobs).set({ leaseOwner: 'another-runner', leaseUntil: new Date(s.ctx.clock.now().getTime() + 600_000) }).where(eq(jobs.id, s.job.id));
      s.io.memo.note = 'written by the runner that lost the job';
      await s.io.saveMemo();
      afterSave.push(s.job.id);
    },
  }],
  finish: () => ({ status: 'succeeded', summary: 'Done' }),
});

// Item 62 (the review): a job type whose first step waits at a gate the test opens, and counts how often it ran.
let gateRuns = 0;
let openGate: () => void = () => undefined;
registerJobType({
  type: 'test_gated',
  title: 'Gated test',
  steps: [{ key: 'only', title: 'Only', inDryRun: true, async run() { gateRuns++; await new Promise<void>((r) => { openGate = r; }); } }],
  finish: () => ({ status: 'succeeded', summary: 'Done' }),
});

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  await discoverAll(ctx);
  await collectAllStates(ctx);
  docker01 = await getTargetRow(ctx, docker01.id);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => ctx.close());

beforeEach(async () => {
  await ctx.db.delete(jobs);
  const h = ctx.world.host('docker01');
  h.healthFailsAfterApply = false;
  h.rebootAfterApply = false;
  h.updates = [{ name: 'libz', currentVersion: '1', newVersion: '2', security: true, severity: null }];
  await collectAllStates(ctx);
  during = async () => 'done';
  secondRan.length = 0;
});

const job = async (id: string) => (await ctx.db.select().from(jobs).where(eq(jobs.id, id)))[0];
const steps = async (id: string) => Object.fromEntries((await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, id))).map((s) => [s.key, s.status]));
const patchJob = (opts: { awaitingApproval?: boolean } = {}) =>
  createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve', ...opts });
async function runToEnd(id: string) {
  for (let i = 0; i < 30; i++) {
    await runner.drain();
    const j = await job(id);
    if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.status)) return j;
    ctx.clock.advance(31_000);
  }
  throw new Error('did not finish');
}

/**
 * A context whose writes (updates and transactions) wait at a gate after its reads went through: the stale read of a
 * race, made on purpose. `atGate` resolves when the first write reaches the gate; `release` opens it.
 */
function heldWrites(base: TestContext) {
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const atGate = new Promise<void>((r) => { reached = r; });
  const wrap = <T extends object>(b: T): T => new Proxy(b, {
    get(t, p, recv) {
      const v = Reflect.get(t, p, recv);
      if (p === 'then') {
        return (ok: (x: unknown) => unknown, bad: (e: unknown) => unknown) => {
          reached();
          return gate.then(() => (t as unknown as PromiseLike<unknown>).then(ok, bad));
        };
      }
      if (typeof v === 'function') {
        return (...a: unknown[]) => {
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
      if (p === 'update') return (table: unknown) => wrap((t.update as (x: unknown) => object)(table));
      if (p === 'transaction') {
        return async (fn: unknown) => {
          reached();
          await gate;
          return (t.transaction as (f: unknown) => Promise<unknown>).call(t, fn);
        };
      }
      return Reflect.get(t, p, recv);
    },
  });
  return { ctx: { ...base, db } as TestContext, release, atGate };
}

test('a cancel read before the claim and written after it loses: the job runs its chain to the end', async () => {
  ctx.world.host('docker01').rebootAfterApply = true;
  const j = await patchJob();
  const held = heldWrites(ctx);
  const cancelling = cancelJob(held.ctx, j.id).then(() => null, (e: Error) => e);
  await held.atGate;
  // Meanwhile the runner claims it: preflight, the snapshot, the updates, then it waits for the reboot.
  await runner.drain();
  assert.equal((await job(j.id)).status, 'waiting');
  assert.equal((await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, j.id))).length, 1, 'the snapshot was taken');
  held.release();
  const err = await cancelling;
  assert.ok(err, 'the cancel must lose');
  assert.match(err.message, /already started, so it was not cancelled: it runs its chain to the end/);
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'succeeded', done.summary ?? '');
  const st = await steps(j.id);
  assert.equal(st.health, 'succeeded', 'the health check ran');
});

test('a cancel that loses after the snapshot leaves a known end: a failing check still rolls back', async () => {
  const h = ctx.world.host('docker01');
  h.rebootAfterApply = true;
  h.healthFailsAfterApply = true;
  const j = await patchJob();
  const held = heldWrites(ctx);
  const cancelling = cancelJob(held.ctx, j.id).then(() => null, (e: Error) => e);
  await held.atGate;
  await runner.drain();
  held.release();
  assert.ok(await cancelling, 'the cancel must lose');
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'rolled_back', done.summary ?? '');
  const st = await steps(j.id);
  assert.equal(st.rollback, 'succeeded');
  assert.match(String(done.summary), /rolled back/i);
});

test('a cancel that comes first wins, and the runner starts nothing', async () => {
  const j = await patchJob();
  await cancelJob(ctx, j.id);
  await runner.drain();
  const after = await job(j.id);
  assert.equal(after.status, 'cancelled');
  assert.equal(after.startedAt, null);
  assert.ok(Object.values(await steps(j.id)).every((s) => s === 'skipped'));
});

test('an approval read before a cancel and written after it loses: the cancelled job stays cancelled', async () => {
  const j = await patchJob({ awaitingApproval: true });
  const held = heldWrites(ctx);
  const approving = approveJob(held.ctx, userId, j.id, true).then(() => null, (e: Error) => e);
  await held.atGate;
  await cancelJob(ctx, j.id);
  held.release();
  const err = await approving;
  assert.ok(err, 'the approval must lose');
  assert.match(err.message, /not waiting for approval/);
  await runner.drain();
  const after = await job(j.id);
  assert.equal(after.status, 'cancelled');
  assert.equal(after.startedAt, null, 'nothing ran');
});

test('two cancels at once: one wins, the other is told the job has ended', async () => {
  const j = await patchJob();
  const results = await Promise.allSettled([cancelJob(ctx, j.id), cancelJob(ctx, j.id)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
  assert.match(String(lost.reason.message), /already ended \(cancelled\)/);
});

async function takeoverJob() {
  return createJob(ctx, { type: 'test_takeover', target: docker01, dryRun: false, trigger: 'manual', createdBy: userId });
}
const takeOver = async (jobId: string) => {
  await ctx.db.update(jobs).set({ leaseOwner: 'another-runner', leaseUntil: new Date(ctx.clock.now().getTime() + 600_000) }).where(eq(jobs.id, jobId));
};

test('a runner that lost its job during a step never writes the step\'s end or goes on', async () => {
  const j = await takeoverJob();
  during = async (id) => { await takeOver(id); return 'done'; };
  await runner.drain();
  const after = await job(j.id);
  assert.equal(after.leaseOwner, 'another-runner', 'the other runner keeps the job');
  assert.equal(after.status, 'running');
  assert.equal((await steps(j.id)).first, 'running', 'the step\'s end is the holder\'s to write');
  assert.deepEqual(secondRan, [], 'the next step did not run');
});

test('a runner that lost its job never sets it waiting, which would clear the other runner\'s lease', async () => {
  const j = await takeoverJob();
  during = async (id) => { await takeOver(id); return 'wait'; };
  await runner.drain();
  const after = await job(j.id);
  assert.equal(after.status, 'running');
  assert.equal(after.leaseOwner, 'another-runner');
});

test('a runner that lost its job never fails it or raises its event', async () => {
  const j = await takeoverJob();
  during = async (id) => { await takeOver(id); return 'throw'; };
  await runner.drain();
  const after = await job(j.id);
  assert.equal(after.status, 'running', 'not failed by the runner that lost it');
  assert.equal(after.leaseOwner, 'another-runner');
  assert.equal((await ctx.db.select().from(events).where(and(eq(events.jobId, j.id), eq(events.type, 'job_failed')))).length, 0);
});

test('item 66a: a runner that finds, when it saves a step\'s notes, that it lost the job stops driving it there', async () => {
  const j = await createJob(ctx, { type: 'test_lost', target: docker01, dryRun: false, trigger: 'manual', createdBy: userId });
  await runner.drain();
  assert.deepEqual(afterSave, [], 'the step did not go on after its notes could not be saved');
  const after = await job(j.id);
  assert.equal(after.leaseOwner, 'another-runner');
  assert.equal(after.status, 'running');
  assert.equal(after.memo.note, undefined, 'nothing was written over the other runner\'s job');
});

test('item 62: a runner never claims again a job it is still driving, when its lease ran out during a step', async () => {
  gateRuns = 0;
  const j = await createJob(ctx, { type: 'test_gated', target: docker01, dryRun: false, trigger: 'manual', createdBy: userId });
  await runner.tick();
  for (let i = 0; i < 200 && gateRuns < 1; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(gateRuns, 1, 'the step started');
  // The step is still in flight when its lease runs out (the database away for minutes, the clock stepping forward).
  ctx.clock.advance(6 * 60_000);
  await runner.tick();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(gateRuns, 1, 'the same runner did not start the step a second time');
  openGate();
  await runner.drain();
  assert.equal((await job(j.id)).status, 'succeeded');
  assert.equal(gateRuns, 1);
});

test('a job that expires before its window skips its steps with it', async () => {
  const j = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, notAfter: new Date(ctx.clock.now().getTime() - 60_000) });
  await runner.tick();
  assert.equal((await job(j.id)).status, 'cancelled');
  assert.ok(Object.values(await steps(j.id)).every((s) => s === 'skipped'));
});
