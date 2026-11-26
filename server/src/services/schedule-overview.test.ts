// Item 16.5: schedules on the overview. A scheduled job that failed or waits for
// approval, a missed run and a schedule that cannot run are in the verdict, each with
// a link to where it is fixed; scheduled scripts and installs are marks in the
// activity strip, with their own shapes and words (fake homelab).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { jobs, schedules } from '../db/schema';
import { discoverAll } from './inventory';
import { JobRunner } from '../jobs/engine';
import { createScript } from './scripts';
import { createSchedule, previewSchedule, runScheduleNow, scheduleHistory, scheduleTick, type ScheduleInput } from './schedules';
import { computeStatus } from './status';
import { activity } from './activity';
import type { TargetRow } from './targets';

let ctx: TestContext;
let userId: string;
let runner: JobRunner;
let docker01: TargetRow;
let lab: TargetRow;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  lab = await addFakeTarget(ctx, userId, 'linux', 'lab-unlinked');
  await discoverAll(ctx);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => ctx.close());

async function save(name: string, scriptId: string, ids: string[], over: Partial<ScheduleInput> = {}) {
  const what = { kind: 'script', itemId: scriptId, version: 1, op: 'run' as const };
  const p = await previewSchedule(ctx, { what, targeting: { kind: 'targets', ids }, timing: over.timing ?? { kind: 'manual' } });
  return createSchedule(ctx, userId, { name, what, targeting: { kind: 'targets', ids }, timing: { kind: 'manual' }, confirmedTargetIds: p.resolution.included.map((t) => t.id), ...over });
}

test('a failed scheduled job is in the verdict once, linked to the job; a successful one is a mark', async () => {
  const ok = (await createScript(ctx, userId, { name: 'ok-script', language: 'sh', body: 'true' })).script;
  const bad = (await createScript(ctx, userId, { name: 'bad-script', language: 'sh', body: 'exit 2' })).script;
  ctx.world.host('docker01').scripts['bad-script'] = { exitCode: 2 };
  const s1 = await save('nightly ok', ok.id, [docker01.id]);
  // One job per machine: the second schedule's dry run waits until the first one's is done.
  await runner.drain();
  const s2 = await save('nightly bad', bad.id, [docker01.id]);
  await runner.drain();
  ctx.clock.advance(60_000);
  await runScheduleNow(ctx, userId, s1.id);
  await runner.drain();
  await runScheduleNow(ctx, userId, s2.id);
  await runner.drain();

  const st = await computeStatus(ctx);
  const item = st.items.find((i) => i.key === `schedule_failed:${s2.id}`)!;
  assert.ok(item, JSON.stringify(await scheduleHistory(ctx, s2.id), null, 1));
  assert.equal(item.severity, 'critical');
  assert.equal(item.title, 'Schedule nightly bad: it failed in its last run');
  assert.match(item.detail, /docker01: Rolled back after bad-script exited with 2/);
  const [failedJob] = await ctx.db.select().from(jobs).where(eq(jobs.status, 'rolled_back'));
  assert.equal(item.link, `/jobs/${failedJob.id}`);
  // Not counted again among the patch rollbacks and failures of the week.
  assert.equal(st.items.some((i) => i.key === 'rolled_back' || i.key === 'failed'), false);
  assert.equal(st.items.some((i) => i.key === `schedule_failed:${s1.id}`), false);

  const a = await activity(ctx, 14);
  const marks = a.days.flatMap((d) => d.marks);
  const ran = marks.find((m) => m.kind === 'ran')!;
  assert.match(ran.label, /^Ran: script ok-script v1 on docker01\. ok-script v1 exited 0/);
  const rb = marks.find((m) => m.kind === 'rolled_back')!;
  assert.match(rb.label, /^Rolled back: script bad-script v1 on docker01/);
  assert.equal(a.totals.ran, 1);
});

test('jobs waiting for approval are in the verdict with the reason, linked to the schedule', async () => {
  const sc = (await createScript(ctx, userId, { name: 'needs-approval', language: 'sh', body: 'true' })).script;
  const s = await save('unlinked lab', sc.id, [lab.id]);
  await runner.drain();
  ctx.clock.advance(60_000);
  await runScheduleNow(ctx, userId, s.id);
  const st = await computeStatus(ctx);
  const item = st.items.find((i) => i.key === `schedule_waiting:${s.id}`)!;
  assert.equal(item.link, `/schedules/${s.id}`);
  assert.equal(item.title, 'Schedule unlinked lab: 1 job waiting for your approval');
  assert.match(item.detail, /lab-unlinked: it has no snapshot path/);
  // The general "jobs waiting for your approval" line does not list it again.
  assert.equal(st.items.some((i) => i.key === 'approval'), false);
});

test('a missed run and a schedule that cannot run are in the verdict', async () => {
  const sc = (await createScript(ctx, userId, { name: 'daily-check', language: 'sh', body: 'true' })).script;
  const s = await save('daily check', sc.id, [docker01.id], { timing: { kind: 'daily', time: '03:00' } });
  await runner.drain();
  // The app was not running for two days.
  ctx.clock.advance(2 * 86400_000);
  await scheduleTick(ctx);
  let st = await computeStatus(ctx);
  const missed = st.items.find((i) => i.key === `schedule_missed:${s.id}`)!;
  assert.equal(missed.title, 'Schedule daily check missed its last run');
  assert.match(missed.detail, /Missed while the app was not running/);
  // Its item gone (a version that does not exist any more): it cannot run.
  await ctx.db.update(schedules).set({ what: { ...s.what, version: 9 } }).where(eq(schedules.id, s.id));
  st = await computeStatus(ctx);
  const problem = st.items.find((i) => i.key === `schedule_problem:${s.id}`)!;
  assert.equal(problem.severity, 'critical');
  assert.match(problem.detail, /daily-check has no version 9/);
});
