// The scheduler (item 16.1) on the fake clock and the fake homelab: every kind of
// schedule, the installation's time zone and both daylight-saving transitions,
// missed runs, no overlap, one job per machine, target resolution and the rule that
// a machine the owner did not see waits for approval. A test kind of work stands in
// for scripts and packages, so only the scheduler is under test here.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, inArray } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, jobs, rings, scheduleRuns, schedules, targets } from '../db/schema';
import { discoverAll } from './inventory';
import { createRing, setTargetExclusion, setTargetRing } from './rings';
import { approveJob, WINDOW_RING } from '../jobs/planner';
import { getTargetRow, updateTarget, type TargetRow } from './targets';
import { createJob, JobRunner, registerJobType } from '../jobs/engine';
import { registerWorkKind, WorkError } from '../jobs/work';
import { PATCH } from '../jobs/patch';
import {
  confirmScheduledMachine, createSchedule, previewSchedule, resolveTargets, runScheduleNow, scheduleHistory, scheduleTick,
  scheduleView, setSchedulePaused, updateSchedule, type ScheduleInput,
} from './schedules';
import type { Timing } from '../policy/timing';
import { nextWindowStart } from '../policy/policy';

let ctx: TestContext;
let userId: string;
let runner: JobRunner;
let docker01: TargetRow;
let dc01: TargetRow;
let app01: TargetRow;
let lab: TargetRow;
let pve: TargetRow;
const ran: Array<{ target: string; dryRun: boolean; params: Record<string, unknown> }> = [];

registerJobType({
  type: 'test_work',
  title: 'Test work',
  steps: [
    { key: 'preflight', title: 'Preflight', inDryRun: true, async run() {} },
    {
      key: 'apply', title: 'Run', async run(s) {
        ran.push({ target: s.target.name, dryRun: s.job.dryRun, params: s.job.params });
      },
    },
  ],
  finish: (_m, job) => ({ status: 'succeeded', summary: job.dryRun ? 'Dry run' : 'Ran' }),
});

registerWorkKind({
  kind: 'test',
  title: 'Test work',
  jobType: 'test_work',
  async list() {
    return [{ itemId: 'item', name: 'item', description: '', platforms: ['linux', 'windows'], ops: ['run'], versions: [{ version: 1, label: 'v1', createdAt: '' }, { version: 2, label: 'v2', createdAt: '' }] }];
  },
  async describe(_c, what) {
    if (what.itemId !== 'item' && what.itemId !== 'linux-only') throw new WorkError(`No item ${what.itemId}`);
    if (what.version > 2) throw new WorkError(`No version ${what.version}`);
    return {
      label: `Test ${what.itemId}, version ${what.version}`, name: what.itemId, version: what.version,
      platforms: what.itemId === 'linux-only' ? ['linux'] : ['linux', 'windows'],
      params: [
        { name: 'greeting', description: '', default: 'hello', secret: false, required: false, hasDefault: true },
        { name: 'token', description: '', default: null, secret: true, required: false, hasDefault: false },
      ],
      summary: 'a test', ops: ['run'], notes: [],
    };
  },
  async forTarget() {
    return { params: { test: true }, stepTitles: { apply: 'Run the test item' } };
  },
});

before(async () => {
  ctx = await createTestContext({ timeZone: 'Europe/Stockholm' });
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  pve = await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  dc01 = await addFakeTarget(ctx, userId, 'windows', 'dc01');
  app01 = await addFakeTarget(ctx, userId, 'windows', 'app01');
  lab = await addFakeTarget(ctx, userId, 'linux', 'lab-unlinked');
  await discoverAll(ctx);
  docker01 = await getTargetRow(ctx, docker01.id);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => ctx.close());

beforeEach(async () => {
  ran.length = 0;
  // Each test starts without schedules or jobs.
  await ctx.db.delete(schedules);
  await ctx.db.delete(jobs);
  await ctx.db.delete(events);
  ctx.clock.set('2026-11-16T10:00:00Z');
});

const input = (over: Partial<ScheduleInput> & { timing: Timing }): ScheduleInput => ({
  name: `s-${Math.random().toString(36).slice(2, 8)}`,
  what: { kind: 'test', itemId: 'item', version: 1, op: 'run' },
  targeting: { kind: 'targets', ids: [docker01.id] },
  confirmedTargetIds: [docker01.id],
  ...over,
});

/** Saves a schedule with the machine list the preview shows, as the UI does. */
async function save(over: Partial<ScheduleInput> & { timing: Timing }) {
  const i = input(over);
  if (!over.confirmedTargetIds) {
    const p = await previewSchedule(ctx, { what: i.what, targeting: i.targeting, timing: i.timing });
    i.confirmedTargetIds = p.resolution.included.map((t) => t.id);
  }
  return createSchedule(ctx, userId, i);
}

const jobsOf = (scheduleId: string) => ctx.db.select().from(jobs).where(eq(jobs.scheduleId, scheduleId));
const runsOf = (scheduleId: string) => ctx.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, scheduleId));
const reload = async (id: string) => (await ctx.db.select().from(schedules).where(eq(schedules.id, id)))[0];

test('every new schedule starts with a dry run; the next run is real where the dry run succeeded', async () => {
  const s = await save({ timing: { kind: 'daily', time: '03:00' }, targeting: { kind: 'targets', ids: [docker01.id, dc01.id] } });
  const first = await jobsOf(s.id);
  assert.equal(first.length, 2);
  assert.ok(first.every((j) => j.dryRun && j.trigger === 'schedule' && j.status === 'queued'));
  // The step says what it does.
  await runner.drain();
  assert.deepEqual(ran.map((r) => r.dryRun), []);
  assert.equal((await jobsOf(s.id)).filter((j) => j.status === 'succeeded').length, 2);

  // 03:00 in Stockholm on 17 November is 02:00 UTC.
  const row = await reload(s.id);
  assert.equal(row.nextRunAt?.toISOString(), '2026-11-17T02:00:00.000Z');
  ctx.clock.set('2026-11-17T02:00:20Z');
  assert.equal(await scheduleTick(ctx), 1);
  const second = (await jobsOf(s.id)).filter((j) => !j.dryRun);
  assert.equal(second.length, 2);
  await runner.drain();
  assert.deepEqual(ran.map((r) => r.target).sort(), ['dc01', 'docker01']);
  assert.ok(ran.every((r) => !r.dryRun && r.params.pin === 'test:item:v1:run:' + String(r.params.pin).split(':').pop()));
  assert.equal((await reload(s.id)).nextRunAt?.toISOString(), '2026-11-18T02:00:00.000Z');
});

test('a machine without a successful dry run of this version gets a dry run, and the run says so', async () => {
  const s = await save({ timing: { kind: 'manual' } });
  // The dry run after saving is cancelled before it ran: no successful dry run yet.
  await ctx.db.update(jobs).set({ status: 'cancelled' }).where(eq(jobs.scheduleId, s.id));
  const r = await runScheduleNow(ctx, userId, s.id);
  assert.equal(r.jobs.length, 1);
  assert.equal(r.jobs[0].dryRun, true);
  assert.match(r.run.targets[0].note ?? '', /dry run first/);
  await runner.drain();
  const again = await runScheduleNow(ctx, userId, s.id);
  assert.equal(again.jobs[0].dryRun, false);
});

test('moving the pinned version starts a dry run again', async () => {
  const s = await save({ timing: { kind: 'manual' } });
  await runner.drain();
  const v1 = await runScheduleNow(ctx, userId, s.id);
  assert.equal(v1.jobs[0].dryRun, false);
  await runner.drain();
  const i = input({ name: s.name, timing: { kind: 'manual' }, what: { kind: 'test', itemId: 'item', version: 2, op: 'run' } });
  await updateSchedule(ctx, userId, s.id, i);
  const latest = (await jobsOf(s.id)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.dryRun ? -1 : 1));
  assert.ok(latest.some((j) => j.dryRun && String(j.params.pin).includes(':v2:')));
  await runner.drain();
  const v2 = await runScheduleNow(ctx, userId, s.id);
  assert.equal(v2.jobs[0].dryRun, false);
  assert.match(String(v2.jobs[0].params.pin), /:v2:/);
});

test('changed plain parameters count as a new version: dry run first', async () => {
  const s = await save({ timing: { kind: 'manual' } });
  await runner.drain();
  await updateSchedule(ctx, userId, s.id, input({ name: s.name, timing: { kind: 'manual' }, what: { kind: 'test', itemId: 'item', version: 1, op: 'run', params: { greeting: 'hi' } } }));
  const dry = (await jobsOf(s.id)).filter((j) => j.dryRun && j.status === 'queued');
  assert.equal(dry.length, 1);
});

test('spring forward: a daily 02:30 runs once, when the clock jumps, and is not skipped', async () => {
  const s = await save({ timing: { kind: 'daily', time: '02:30' } });
  await runner.drain();
  ctx.clock.set('2026-03-28T23:00:00Z');
  await setSchedulePaused(ctx, userId, s.id, true);
  await setSchedulePaused(ctx, userId, s.id, false);
  // 29 March 2026: 02:30 does not exist in Stockholm; the run is at 03:00 CEST (01:00 UTC).
  assert.equal((await reload(s.id)).nextRunAt?.toISOString(), '2026-03-29T01:00:00.000Z');
  ctx.clock.set('2026-03-29T01:00:05Z');
  assert.equal(await scheduleTick(ctx), 1);
  ctx.clock.set('2026-03-29T01:30:00Z');
  assert.equal(await scheduleTick(ctx), 0);
  assert.equal((await reload(s.id)).nextRunAt?.toISOString(), '2026-03-30T00:30:00.000Z');
  const real = (await runsOf(s.id)).filter((r) => r.kind === 'scheduled');
  assert.equal(real.length, 1);
});

test('fall back: a daily 02:30 runs at the first 02:30 only, never twice', async () => {
  const s = await save({ timing: { kind: 'daily', time: '02:30' } });
  await runner.drain();
  ctx.clock.set('2026-10-24T12:00:00Z');
  await setSchedulePaused(ctx, userId, s.id, true);
  await setSchedulePaused(ctx, userId, s.id, false);
  assert.equal((await reload(s.id)).nextRunAt?.toISOString(), '2026-10-25T00:30:00.000Z');
  ctx.clock.set('2026-10-25T00:30:10Z');
  assert.equal(await scheduleTick(ctx), 1);
  await runner.drain();
  // An hour later the wall clock shows 02:30 again (CET): nothing runs.
  ctx.clock.set('2026-10-25T01:30:10Z');
  assert.equal(await scheduleTick(ctx), 0);
  assert.equal((await reload(s.id)).nextRunAt?.toISOString(), '2026-10-26T01:30:00.000Z');
  assert.equal((await runsOf(s.id)).filter((r) => r.kind === 'scheduled').length, 1);
});

test('weekly, monthly, cron and once compute their next run in the installation time zone', async () => {
  // Monday 16 November 2026, 11:00 in Stockholm.
  const weekly = await save({ timing: { kind: 'weekly', days: [3, 5], time: '06:30' } });
  assert.equal((await reload(weekly.id)).nextRunAt?.toISOString(), '2026-11-18T05:30:00.000Z');
  const monthly = await save({ timing: { kind: 'monthly', day: 'last', time: '22:00' } });
  assert.equal((await reload(monthly.id)).nextRunAt?.toISOString(), '2026-11-30T21:00:00.000Z');
  const cron = await save({ timing: { kind: 'cron', expr: '15 */6 * * *' } });
  assert.equal((await reload(cron.id)).nextRunAt?.toISOString(), '2026-11-16T11:15:00.000Z');
  const once = await save({ timing: { kind: 'once', at: '2026-11-20T04:00' } });
  assert.equal((await reload(once.id)).nextRunAt?.toISOString(), '2026-11-20T03:00:00.000Z');
  await runner.drain();
  ctx.clock.set('2026-11-20T03:00:30Z');
  await scheduleTick(ctx);
  const done = await reload(once.id);
  assert.equal(done.nextRunAt, null);
  const view = await scheduleView(ctx, done);
  assert.equal(view.finished, true);
  await assert.rejects(save({ timing: { kind: 'once', at: '2026-11-01T04:00' } }), /already passed/);
  const manual = await save({ timing: { kind: 'manual' } });
  assert.equal((await reload(manual.id)).nextRunAt, null);
});

test('missed runs while the app was down are skipped and reported, never caught up', async () => {
  const s = await save({ timing: { kind: 'daily', time: '03:00' } });
  await runner.drain();
  // The app was stopped from the 16th to the 19th at 10:00: runs on the 17th, 18th and 19th were missed.
  ctx.clock.set('2026-11-19T09:00:00Z');
  assert.equal(await scheduleTick(ctx), 0);
  const runs = await runsOf(s.id);
  const missed = runs.filter((r) => r.kind === 'missed');
  assert.equal(missed.length, 1);
  assert.match(missed[0].summary, /2026-11-17 03:00, 2026-11-18 03:00, 2026-11-19 03:00 \(Europe\/Stockholm\)/);
  assert.equal(runs.filter((r) => r.kind === 'scheduled').length, 0);
  assert.equal((await jobsOf(s.id)).filter((j) => !j.dryRun).length, 0);
  const [ev] = await ctx.db.select().from(events).where(eq(events.type, 'schedule_missed'));
  assert.match(ev.title, /missed 3 runs/);
  assert.match(ev.body, /skipped, not caught up/);
  assert.equal((await reload(s.id)).nextRunAt?.toISOString(), '2026-11-20T02:00:00.000Z');
});

test('"run once when back" runs once for all missed runs', async () => {
  const s = await save({ timing: { kind: 'daily', time: '03:00' }, missedPolicy: 'run_once' });
  await runner.drain();
  ctx.clock.set('2026-11-19T09:00:00Z');
  assert.equal(await scheduleTick(ctx), 1);
  const real = (await jobsOf(s.id)).filter((j) => !j.dryRun);
  assert.equal(real.length, 1);
  const runs = await runsOf(s.id);
  assert.match(runs.find((r) => r.kind === 'scheduled')!.summary, /run once now for the 3 missed runs/);
  const [ev] = await ctx.db.select().from(events).where(eq(events.type, 'schedule_missed'));
  assert.match(ev.body, /runs once now instead/);
});

test('a late tick within the grace period still runs, and the earlier misses are counted', async () => {
  const s = await save({ timing: { kind: 'cron', expr: '0 * * * *' } });
  await runner.drain();
  // Saved at 11:00 local: 12:00 local was missed; 13:00 local (12:00 UTC) is 5 minutes ago and still runs.
  ctx.clock.set('2026-11-16T12:05:00Z');
  assert.equal(await scheduleTick(ctx), 1);
  const runs = await runsOf(s.id);
  assert.match(runs.find((r) => r.kind === 'missed')!.summary, /running: 2026-11-16 12:00 \(Europe\/Stockholm\)$/);
  assert.equal(runs.find((r) => r.kind === 'scheduled')!.scheduledFor?.toISOString(), '2026-11-16T12:00:00.000Z');
  assert.equal(runs.filter((r) => r.kind === 'scheduled').length, 1);
});

test('a schedule never overlaps itself', async () => {
  const s = await save({ timing: { kind: 'cron', expr: '*/5 * * * *' } });
  await runner.drain();
  ctx.clock.set('2026-11-16T10:05:01Z');
  assert.equal(await scheduleTick(ctx), 1);
  // The job of that run has not run yet when the next run time comes.
  ctx.clock.set('2026-11-16T10:10:01Z');
  await scheduleTick(ctx);
  const runs = await runsOf(s.id);
  const skipped = runs.filter((r) => r.kind === 'skipped');
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].summary, /previous run still has 1 job queued or running/);
  assert.equal((await jobsOf(s.id)).filter((j) => !j.dryRun).length, 1);
});

test('one job at a time per machine: a busy machine is left out of the run, with the reason', async () => {
  const s = await save({ timing: { kind: 'manual' }, targeting: { kind: 'targets', ids: [docker01.id, dc01.id] } });
  await runner.drain();
  await createJob(ctx, { type: PATCH, target: docker01, dryRun: true, trigger: 'manual', createdBy: userId });
  const r = await runScheduleNow(ctx, userId, s.id);
  assert.equal(r.jobs.length, 1);
  assert.equal(r.jobs[0].targetId, dc01.id);
  assert.match(r.run.targets.find((t) => t.targetId === docker01.id)!.note ?? '', /another job is active on this machine \(patch, queued\)/);
  await ctx.db.delete(jobs).where(eq(jobs.type, PATCH));
});

test('the runner never starts two jobs on one machine at the same time', async () => {
  const a = await createJob(ctx, { type: 'test_work', target: docker01, dryRun: false, trigger: 'manual', createdBy: userId });
  await ctx.db.update(jobs).set({ status: 'waiting', startedAt: ctx.clock.now(), runAfter: new Date(ctx.clock.now().getTime() + 3600_000) }).where(eq(jobs.id, a.id));
  const b = await createJob(ctx, { type: 'test_work', target: docker01, dryRun: false, trigger: 'manual', createdBy: userId });
  await runner.drain();
  const [after] = await ctx.db.select().from(jobs).where(eq(jobs.id, b.id));
  assert.equal(after.status, 'queued');
  await ctx.db.update(jobs).set({ status: 'succeeded' }).where(eq(jobs.id, a.id));
  await runner.drain();
  const [done] = await ctx.db.select().from(jobs).where(eq(jobs.id, b.id));
  assert.equal(done.status, 'succeeded');
});

test('target resolution: machines, ring, tag (own and Proxmox), zone, OS type; excluded and unsuitable left out', async () => {
  const [standard] = await ctx.db.select().from(rings).where(eq(rings.name, 'Standard'));
  await setTargetRing(ctx, userId, docker01.id, standard.id);
  await setTargetRing(ctx, userId, dc01.id, standard.id);
  await setTargetExclusion(ctx, userId, dc01.id, true, 'lab freeze');
  const ring = await resolveTargets(ctx, { kind: 'ring', ringId: standard.id }, ['linux', 'windows']);
  assert.deepEqual(ring.included.map((t) => t.name), ['docker01']);
  assert.match(ring.left.find((l) => l.name === 'dc01')!.reason, /excluded from automatic work \(lab freeze\); name it on its own/);
  // Named on its own, the excluded machine is included.
  const named = await resolveTargets(ctx, { kind: 'targets', ids: [dc01.id, pve.id] }, ['linux', 'windows']);
  assert.deepEqual(named.included.map((t) => t.name), ['dc01']);
  assert.match(named.left[0].reason, /a Proxmox node: scripts and installs run on Linux and Windows targets/);
  await setTargetExclusion(ctx, userId, dc01.id, false);

  await updateTarget(ctx, userId, lab.id, { settings: { tags: ['web'] } });
  const g = ctx.world.cluster.guests.find((x) => x.name === 'app01')!;
  g.tags = ['web', 'prod'];
  await discoverAll(ctx);
  const tag = await resolveTargets(ctx, { kind: 'tag', tag: 'WEB' }, ['linux', 'windows']);
  assert.deepEqual(tag.included.map((t) => `${t.name}: ${t.via}`), ['app01: tag WEB, from Proxmox', 'lab-unlinked: tag WEB']);
  const linuxOnly = await resolveTargets(ctx, { kind: 'tag', tag: 'web' }, ['linux']);
  assert.deepEqual(linuxOnly.included.map((t) => t.name), ['lab-unlinked']);
  assert.match(linuxOnly.left[0].reason, /Windows: this runs on Linux only/);

  const os = await resolveTargets(ctx, { kind: 'os', os: 'windows' }, ['linux', 'windows']);
  assert.deepEqual(os.included.map((t) => t.name), ['app01', 'dc01']);
  const zone = await resolveTargets(ctx, { kind: 'zone', zoneId: docker01.zoneId }, ['linux', 'windows']);
  assert.deepEqual(zone.included.map((t) => t.name), ['app01', 'dc01', 'docker01', 'lab-unlinked']);
  g.tags = [];
  await updateTarget(ctx, userId, lab.id, { settings: { tags: [] } });
});

test('saving needs exactly the machine list the owner saw', async () => {
  const i = input({ timing: { kind: 'manual' }, targeting: { kind: 'os', os: 'windows' }, confirmedTargetIds: [dc01.id] });
  await assert.rejects(createSchedule(ctx, userId, i), (err: Error & { status?: number; details?: { resolution: { included: Array<{ name: string }> } } }) => {
    assert.equal(err.status, 409);
    assert.match(err.message, /have changed since you looked/);
    assert.deepEqual(err.details?.resolution.included.map((t) => t.name), ['app01', 'dc01']);
    return true;
  });
});

test('a machine that joins later waits for approval; approving confirms it for the schedule', async () => {
  await updateTarget(ctx, userId, docker01.id, { settings: { tags: ['nightly'] } });
  const s = await save({ timing: { kind: 'manual' }, targeting: { kind: 'tag', tag: 'nightly' } });
  await runner.drain();
  // Later the owner tags a second machine.
  await updateTarget(ctx, userId, dc01.id, { settings: { tags: ['nightly'] } });
  const r = await runScheduleNow(ctx, userId, s.id);
  const newJob = r.jobs.find((j) => j.targetId === dc01.id)!;
  assert.equal(newJob.status, 'awaiting_approval');
  assert.match(String(newJob.params.approvalReason), /not among the machines you confirmed/);
  assert.equal(r.jobs.find((j) => j.targetId === docker01.id)!.status, 'queued');
  const [ev] = await ctx.db.select().from(events).where(and(eq(events.type, 'approval_needed'), eq(events.jobId, newJob.id)));
  assert.match(ev.title, /dc01: scheduled item waits for your approval/);
  await confirmScheduledMachine(ctx, userId, newJob);
  assert.ok((await reload(s.id)).confirmedTargetIds.includes(dc01.id));
  await updateTarget(ctx, userId, docker01.id, { settings: { tags: [] } });
  await updateTarget(ctx, userId, dc01.id, { settings: { tags: [] } });
});

test('a machine without a snapshot path waits for approval unless the schedule allows it', async () => {
  const s = await save({ timing: { kind: 'manual' }, targeting: { kind: 'targets', ids: [lab.id] } });
  const [dry] = await jobsOf(s.id);
  // The dry run changes nothing, so it runs without approval.
  assert.equal(dry.status, 'queued');
  await runner.drain();
  const r = await runScheduleNow(ctx, userId, s.id);
  assert.equal(r.jobs[0].status, 'awaiting_approval');
  assert.match(String(r.jobs[0].params.approvalReason), /no snapshot path \(not linked to a Proxmox guest\)/);
  await ctx.db.update(jobs).set({ status: 'cancelled' }).where(eq(jobs.id, r.jobs[0].id));
  await updateSchedule(ctx, userId, s.id, input({ name: s.name, timing: { kind: 'manual' }, targeting: { kind: 'targets', ids: [lab.id] }, confirmedTargetIds: [lab.id], allowWithoutSnapshot: true }));
  const r2 = await runScheduleNow(ctx, userId, s.id);
  assert.equal(r2.jobs[0].status, 'queued');
  assert.equal(r2.jobs[0].params.allowWithoutSnapshot, true);
});

test('window schedules run each machine in its ring window, once', async () => {
  const [test1] = await ctx.db.select().from(rings).where(eq(rings.name, 'Test'));
  await setTargetRing(ctx, userId, docker01.id, test1.id);
  const s = await save({ timing: { kind: 'window' } });
  await runner.drain();
  const expected = nextWindowStart(test1.window, ctx.clock.now());
  assert.equal((await reload(s.id)).nextRunAt?.toISOString(), expected.toISOString());
  ctx.clock.set(new Date(expected.getTime() + 30_000));
  assert.equal(await scheduleTick(ctx), 1);
  const real = (await jobsOf(s.id)).filter((j) => !j.dryRun);
  assert.equal(real.length, 1);
  assert.equal(real[0].notAfter?.toISOString(), new Date(expected.getTime() + test1.window.durationMinutes * 60_000).toISOString());
  const after = await reload(s.id);
  assert.equal(after.nextRunAt, null);
  assert.equal((await scheduleView(ctx, after)).finished, true);
  await setTargetRing(ctx, userId, docker01.id, null);
});

test('item 59a: a window schedule\'s job keeps its ring; approved after the machine left the ring, it waits for that window', async () => {
  const sundays = await createRing(ctx, userId, { name: 'Scripts on Sundays', delayDays: 0, deadlineDays: 30, mode: 'automatic', window: { days: [0], start: '02:00', durationMinutes: 120 } });
  await setTargetRing(ctx, userId, docker01.id, sundays.id);
  const s = await save({ timing: { kind: 'window' }, targeting: { kind: 'ring', ringId: sundays.id } });
  await runner.drain();
  // A machine that joins the ring after the schedule was saved waits for approval in the window.
  await setTargetRing(ctx, userId, lab.id, sundays.id);
  ctx.clock.set(new Date(2026, 10, 22, 2, 15)); // a Sunday, in the window
  assert.equal(await scheduleTick(ctx), 1);
  const [waiting] = (await jobsOf(s.id)).filter((j) => j.targetId === lab.id);
  assert.equal(waiting.status, 'awaiting_approval');
  assert.equal(waiting.params[WINDOW_RING], sundays.id);
  // The owner takes the machine out of the ring, then approves it for the next window on a Wednesday.
  await setTargetRing(ctx, userId, lab.id, null);
  ctx.clock.set(new Date(2026, 10, 25, 10, 0));
  await approveJob(ctx, userId, waiting.id, false);
  const approved = (await ctx.db.select().from(jobs).where(eq(jobs.id, waiting.id)))[0];
  assert.deepEqual(approved.runAfter, new Date(2026, 10, 29, 2, 0), 'the next Sunday window, not now');
  await runner.drain();
  assert.equal((await ctx.db.select().from(jobs).where(eq(jobs.id, waiting.id)))[0].startedAt, null, 'nothing ran on Wednesday');
  await setTargetRing(ctx, userId, docker01.id, null);
});

test('secrets are sealed on the schedule and on each job; views show only their names', async () => {
  const s = await save({ timing: { kind: 'manual' }, secrets: { token: 'tok-SECRET-1234' } });
  const row = await reload(s.id);
  assert.ok(row.secrets.token.startsWith('v1.'));
  assert.equal(JSON.stringify(row).includes('tok-SECRET-1234'), false);
  const view = await scheduleView(ctx, row);
  assert.deepEqual(view.secretsSet, ['token']);
  assert.equal(JSON.stringify(view).includes('tok-SECRET-1234'), false);
  const [job] = await jobsOf(s.id);
  const sealed = (job.params.secrets as Record<string, string>).token;
  assert.equal(ctx.box.open(sealed, `job:${job.id}:secret:token`), 'tok-SECRET-1234');
  assert.equal(JSON.stringify(job.params).includes('tok-SECRET-1234'), false);
  await assert.rejects(save({ timing: { kind: 'manual' }, secrets: { token: 'abc' } }), /too short/);
  await assert.rejects(save({ timing: { kind: 'manual' }, secrets: { greeting: 'not secret' } }), /not a secret parameter/);
});

test('pausing stops runs; resuming counts from now, so nothing is "missed"', async () => {
  const s = await save({ timing: { kind: 'daily', time: '03:00' } });
  await runner.drain();
  await setSchedulePaused(ctx, userId, s.id, true);
  ctx.clock.set('2026-11-19T12:00:00Z');
  assert.equal(await scheduleTick(ctx), 0);
  await setSchedulePaused(ctx, userId, s.id, false);
  assert.equal((await reload(s.id)).nextRunAt?.toISOString(), '2026-11-20T02:00:00.000Z');
  assert.equal((await runsOf(s.id)).filter((r) => r.kind === 'missed').length, 0);
});

test('history: each run with its machines, their jobs and one result word', async () => {
  const s = await save({ timing: { kind: 'manual' }, targeting: { kind: 'targets', ids: [docker01.id, lab.id] } });
  await runner.drain();
  ctx.clock.advance(60_000);
  await runScheduleNow(ctx, userId, s.id);
  await runner.drain();
  const h = await scheduleHistory(ctx, s.id);
  assert.equal(h.length, 2);
  assert.equal(h[0].kind, 'manual');
  assert.equal(h[0].result, 'waiting');
  assert.equal(h[1].kind, 'dry_run');
  assert.equal(h[1].result, 'succeeded');
  assert.deepEqual(h[1].targets.map((t) => t.status), ['succeeded', 'succeeded']);
  const ids = h[0].targets.map((t) => t.jobId).filter((x): x is string => !!x);
  const js = await ctx.db.select().from(jobs).where(inArray(jobs.id, ids));
  assert.ok(js.every((j) => j.scheduleRunId === h[0].id));
});

test('an item that no longer exists stops the run with a reason and an event', async () => {
  const s = await save({ timing: { kind: 'manual' } });
  await runner.drain();
  await ctx.db.update(schedules).set({ what: { kind: 'test', itemId: 'gone', version: 1, op: 'run' } }).where(eq(schedules.id, s.id));
  const r = await runScheduleNow(ctx, userId, s.id);
  assert.equal(r.run.kind, 'skipped');
  assert.match(r.run.summary, /No item gone/);
  const [ev] = await ctx.db.select().from(events).where(eq(events.type, 'schedule_failed'));
  assert.ok(ev);
  void targets;
});
