// Item 54: the plan ahead says exactly what the planner then does, because it asks the planner's own decision code;
// and last night is told in sentences made from the job history.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, jobs, pendingUpdates, updateFixes } from '../db/schema';
import { discoverAll } from './inventory';
import { collectAllStates } from './state';
import { createRing, setTargetRing } from './rings';
import { JobRunner } from '../jobs/engine';
import { planPolicyJobs } from '../jobs/planner';
import { planAhead, type PlanEntry } from './plan-ahead';
import { eveningBefore, lastNight, maybeSendMorning } from './last-night';
import { setSetting } from './settings';
import type { TargetRow } from './targets';

let ctx: TestContext;
let userId: string;
let runner: JobRunner;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  runner = new JobRunner(ctx, { pollScale: 0 });
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
});
after(async () => ctx.close());

async function runToEnd(id: string) {
  for (let i = 0; i < 40; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
    if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.status)) return j;
    ctx.clock.advance(61_000);
  }
  throw new Error('job did not finish');
}

let n = 200;
async function machine(name: string, updates: Array<{ name: string; security?: boolean }>): Promise<TargetRow> {
  const t = await addFakeTarget(ctx, userId, 'linux', name);
  ctx.world.cluster.guests.push({ vmid: n++, name, node: 'pve', type: 'qemu', status: 'running', ips: [], ostype: 'l26' });
  ctx.world.host(name).updates = updates.map((u) => ({ name: u.name, currentVersion: '1.0', newVersion: '1.1', security: !!u.security, severity: null }));
  await discoverAll(ctx);
  await collectAllStates(ctx);
  return t;
}
const windows = (entries: PlanEntry[]) => entries.filter((e) => e.kind === 'window');

test('the plan names exactly the machines the planner then makes jobs for, in the window it makes them', async () => {
  ctx.clock.set(new Date(2026, 10, 18, 12, 0));
  const ring = await createRing(ctx, userId, { name: 'Nightly', delayDays: 0, deadlineDays: 5, mode: 'automatic', window: { days: [], start: '02:00', durationMinutes: 120 } });
  const a = await machine('plan-a', [{ name: 'curl', security: true }]);
  const b = await machine('plan-b', [{ name: 'bash' }]);
  await setTargetRing(ctx, userId, a.id, ring.id);
  await setTargetRing(ctx, userId, b.id, ring.id);

  const plan = await planAhead(ctx);
  const first = windows(plan.entries).find((e) => e.title.includes('Nightly'))!;
  assert.equal(new Date(first.at).getTime(), new Date(2026, 10, 19, 2, 0).getTime(), 'the next 02:00');
  const planned = first.machines!.filter((m) => !m.skip).map((m) => m.targetId).sort();
  assert.deepEqual(planned, [a.id, b.id].sort());
  assert.ok(first.machines!.every((m) => m.dryRunFirst), 'their first job is a dry run, as the planner does');
  assert.match(first.machines![0].why, /as soon as updates appear/);
  // Later windows: both count as patched, so nothing more for them.
  for (const w of windows(plan.entries).filter((e) => e.title.includes('Nightly')).slice(1)) assert.deepEqual(w.machines, []);

  // Nothing before the window; in it, the planner makes jobs for exactly those machines.
  assert.equal((await planPolicyJobs(ctx)).filter((p) => p.targetId === a.id || p.targetId === b.id).length, 0);
  ctx.clock.set(new Date(2026, 10, 19, 2, 5));
  const made = (await planPolicyJobs(ctx)).filter((p) => p.targetId === a.id || p.targetId === b.id);
  assert.deepEqual(made.map((p) => p.targetId).sort(), planned);
  assert.ok(made.every((p) => p.dryRun));
  for (const p of made) await runToEnd(p.jobId);
  // After the dry runs, in the same window, the plan and the planner agree again: the real patch now.
  const now = await planAhead(ctx);
  const open = windows(now.entries).find((e) => e.title.includes('Nightly'))!;
  assert.ok(open.machines!.length === 2 && open.machines!.every((m) => !m.dryRunFirst && !m.skip));
  const real = (await planPolicyJobs(ctx)).filter((p) => p.targetId === a.id || p.targetId === b.id);
  assert.equal(real.length, 2);
  assert.ok(real.every((p) => !p.dryRun));
  // With those jobs queued, the plan says why no second job is made.
  const busy = windows((await planAhead(ctx)).entries).find((e) => e.title.includes('Nightly'))!;
  assert.ok(busy.machines!.every((m) => /already queued or running/.test(m.skip ?? '')), JSON.stringify(busy.machines));
  for (const p of real) await runToEnd(p.jobId);
});

test('waiting days and the known exploited fast track decide the window, with the reason', async () => {
  ctx.clock.set(new Date(2026, 10, 20, 12, 0));
  const ring = await createRing(ctx, userId, { name: 'Weekly wait', delayDays: 3, deadlineDays: 12, mode: 'automatic', window: { days: [], start: '03:00', durationMinutes: 60 } });
  const w = await machine('plan-wait', [{ name: 'zlib1g' }]);
  await setTargetRing(ctx, userId, w.id, ring.id);
  const plan = await planAhead(ctx);
  const ws = windows(plan.entries).filter((e) => e.title.includes('Weekly wait'));
  const firstWith = ws.find((e) => e.machines!.some((m) => m.targetId === w.id))!;
  // First seen on the 20th at 12:00: due on the 23rd at 12:00, so the window of the 24th at 03:00.
  assert.equal(new Date(firstWith.at).getTime(), new Date(2026, 10, 24, 3, 0).getTime());
  assert.match(firstWith.machines![0].why, /3 waiting days have passed \(first seen 2026-11-20\)/);
  // A deadline that passes in the 14 days is on the plan.
  assert.ok(plan.entries.some((e) => e.kind === 'deadline' && e.title.startsWith('plan-wait')));

  // The same update fixes a known exploited vulnerability, and the ring lets those skip the waiting days.
  const [u] = await ctx.db.select().from(pendingUpdates).where(eq(pendingUpdates.targetId, w.id));
  await ctx.db.insert(updateFixes).values({ pendingUpdateId: u.id, cves: ['CVE-0000-0001'], kev: ['CVE-0000-0001'], source: 'test', fetchedAt: ctx.clock.now(), moduleId: 'vuln-watch', updatedAt: ctx.clock.now() });
  const { updateRing } = await import('./rings');
  await updateRing(ctx, userId, ring.id, { fastKev: true });
  const fast = windows((await planAhead(ctx)).entries).filter((e) => e.title.includes('Weekly wait'));
  const next = fast[0];
  assert.equal(new Date(next.at).getTime(), new Date(2026, 10, 21, 3, 0).getTime(), 'the very next window');
  const m = next.machines!.find((x) => x.targetId === w.id)!;
  assert.match(m.why, /known exploited vulnerability \(zlib1g\): the ring lets it skip the 3 waiting days/);
  assert.deepEqual(m.knownExploited, ['zlib1g']);
});

test('an approval ring: the plan says it waits for the owner; jobs that wait are listed', async () => {
  ctx.clock.set(new Date(2026, 10, 25, 12, 0));
  const ring = await createRing(ctx, userId, { name: 'Ask', delayDays: 0, deadlineDays: 7, mode: 'approve', window: { days: [], start: '04:00', durationMinutes: 60 } });
  const t = await machine('plan-ask', [{ name: 'openssh-server', security: true }]);
  await setTargetRing(ctx, userId, t.id, ring.id);
  // It had a dry run already, so its first job in the window is the real one, and it asks.
  await ctx.db.insert(jobs).values({ type: 'patch', targetId: t.id, zoneId: t.zoneId, executor: 'core', dryRun: true, status: 'succeeded', trigger: 'manual', createdAt: ctx.clock.now(), finishedAt: ctx.clock.now() });
  const plan = await planAhead(ctx);
  const w = windows(plan.entries).find((e) => e.title.includes('Ask'))!;
  assert.equal(w.machines![0].approval, true);
  ctx.clock.set(new Date(2026, 10, 26, 4, 5));
  const made = (await planPolicyJobs(ctx)).find((p) => p.targetId === t.id)!;
  assert.equal(made.awaitingApproval, true);
  const after = await planAhead(ctx);
  assert.ok(after.entries.some((e) => e.kind === 'approval' && e.link === `/jobs/${made.jobId}`));
});

test('the evening before is 18:00 of the right day, in the installation time zone', () => {
  const tz = 'Europe/Stockholm';
  assert.equal(eveningBefore(new Date('2026-11-27T07:30:00Z'), tz).toISOString(), '2026-11-26T17:00:00.000Z', 'at 08:30: yesterday 18:00');
  assert.equal(eveningBefore(new Date('2026-11-27T02:00:00Z'), tz).toISOString(), '2026-11-26T17:00:00.000Z', 'at 03:00: yesterday 18:00');
  assert.equal(eveningBefore(new Date('2026-11-27T22:00:00Z'), tz).toISOString(), '2026-11-26T17:00:00.000Z', 'at 23:00: still yesterday 18:00');
});

test('last night in sentences: patched, rolled back and why, held back, what waits; the morning message only when something happened', async () => {
  // A quiet night first: no message even when it is on.
  ctx.clock.set(new Date(2026, 11, 3, 7, 10));
  await setSetting(ctx, userId, 'notify.morningSummary', true);
  // The hour is the installation's (its time zone), so it is read the same way here.
  const { wallOf } = await import('../policy/timing');
  await setSetting(ctx, userId, 'notify.morningHour', wallOf(ctx.clock.now(), ctx.cfg.timeZone).h);
  const quiet = await lastNight(ctx);
  assert.equal(quiet.quiet, false, 'the approval of the earlier test still waits');
  await ctx.db.update(jobs).set({ status: 'cancelled' }).where(eq(jobs.status, 'awaiting_approval'));
  assert.equal((await lastNight(ctx)).quiet, true);
  assert.equal((await maybeSendMorning(ctx))?.quiet, true);
  assert.equal((await ctx.db.select().from(events).where(eq(events.type, 'morning_summary'))).length, 0, 'nothing sent for a quiet night');

  // The next night: one machine patched, web-lab rolled back after its health check failed.
  ctx.clock.set(new Date(2026, 11, 3, 23, 0));
  const ok = await machine('night-ok', [{ name: 'curl', security: true }]);
  // web-lab: a guest whose update breaks its health check, as the demo's (seedDemoTrouble).
  const lab = await machine('web-lab', [{ name: 'nginx', security: true }]);
  ctx.world.host('web-lab').healthFailsAfterApply = true;
  const { createJob } = await import('../jobs/engine');
  for (const t of [ok, lab]) {
    const j = await createJob(ctx, { type: 'patch', target: t, dryRun: false, trigger: 'manual', createdBy: userId, params: {} });
    await runToEnd(j.id);
  }
  ctx.clock.set(new Date(2026, 11, 4, 7, 15));
  const s = await lastNight(ctx);
  const text = s.lines.map((l) => l.text).join('\n');
  assert.match(text, /Patched 1 machine: night-ok \(installed 1 update/);
  // Item 60: how the machine is now first, in one short sentence; the check that failed is the line's detail.
  assert.match(text, /^web-lab is healthy again: it was rolled back after the health check failed and the versions it tried are held back\.$/m);
  const rb = s.lines.find((l) => l.kind === 'rolled_back')!;
  assert.match(rb.detail ?? '', /^The health check failed \(.+\)\.$/);
  assert.match(text, /held back on web-lab/);
  assert.match(s.headline, /1 patched, 1 rolled back/);
  // The morning message goes out once, as an event the channels send at once.
  await maybeSendMorning(ctx);
  await maybeSendMorning(ctx);
  const sent = await ctx.db.select().from(events).where(eq(events.type, 'morning_summary'));
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /web-lab is healthy again: it was rolled back/);
  assert.match(sent[0].body, /\n {2}The health check failed \(/, 'a mail has no click: the whole of it follows');
  // Off by default, and off means nothing.
  await setSetting(ctx, userId, 'notify.morningSummary', false);
  ctx.clock.set(new Date(2026, 11, 5, 7, 15));
  assert.equal(await maybeSendMorning(ctx), null);
});
