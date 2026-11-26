// Item 22: the data behind the overview's 14-day activity strip, from real jobs on
// the fake homelab: patches, a rollback and its held versions, new findings,
// approvals; dry runs, "nothing to do" and anything older than the window left out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, jobs } from '../db/schema';
import { discoverAll } from './inventory';
import { collectAllStates } from './state';
import { getTargetRow, type TargetRow } from './targets';
import { createJob, emitEvent, JobRunner } from '../jobs/engine';
import { PATCH } from '../jobs/patch';
import { activity, dayKey } from './activity';

let ctx: TestContext;
let userId: string;
let docker01: TargetRow;
let pbs: TargetRow;
let runner: JobRunner;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  pbs = await addFakeTarget(ctx, userId, 'linux', 'pbs');
  await discoverAll(ctx);
  docker01 = await getTargetRow(ctx, docker01.id);
  pbs = await getTargetRow(ctx, pbs.id);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => ctx.close());

async function run(t: TargetRow, opts: { dryRun?: boolean } = {}) {
  const j = await createJob(ctx, { type: PATCH, target: t, dryRun: opts.dryRun ?? false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  for (let i = 0; i < 40; i++) {
    await runner.drain();
    const [row] = await ctx.db.select().from(jobs).where(eq(jobs.id, j.id));
    if (['succeeded', 'failed', 'rolled_back', 'stopped'].includes(row.status)) return row;
    ctx.clock.advance(61_000);
  }
  throw new Error('did not finish');
}

test('the last 14 days: patches, a rollback with its held versions, new findings and approvals, each linked', async () => {
  // Three weeks ago: outside the window.
  ctx.clock.set(new Date(2026, 10, 1, 10, 0));
  ctx.world.host('pbs').updates = [{ name: 'libold', currentVersion: '1', newVersion: '2', security: false, severity: null }];
  await collectAllStates(ctx);
  await run(pbs);

  // Ten days before "now": a successful patch (security updates also became findings when first seen).
  ctx.clock.set(new Date(2026, 10, 14, 3, 5));
  ctx.world.host('docker01').updates = [{ name: 'libfoo', currentVersion: '1', newVersion: '2', security: true, severity: null }];
  await collectAllStates(ctx);
  const patched = await run(docker01);
  assert.equal(patched.status, 'succeeded');

  // Two days before "now": a dry run and a job with nothing to do (neither is activity), then a rollback.
  ctx.clock.set(new Date(2026, 10, 22, 2, 15));
  await run(docker01, { dryRun: true });
  await run(docker01);
  ctx.world.host('docker01').updates = [{ name: 'libbar', currentVersion: '1', newVersion: '5', security: false, severity: null }];
  ctx.world.host('docker01').healthFailsAfterApply = true;
  await collectAllStates(ctx);
  const rolled = await run(docker01);
  assert.equal(rolled.status, 'rolled_back');
  ctx.world.host('docker01').healthFailsAfterApply = false;
  await emitEvent(ctx, { type: 'approval_needed', severity: 'warning', title: 'pbs: updates wait for your approval', body: 'b', targetId: pbs.id, jobId: rolled.id });

  ctx.clock.set(new Date(2026, 10, 24, 12, 0));
  const a = await activity(ctx, 14);
  assert.equal(a.days.length, 14);
  assert.equal(a.days[0].day, '2026-11-11');
  assert.equal(a.days[13].day, '2026-11-24');
  const all = a.days.flatMap((d) => d.marks);
  const kinds = (day: string) => a.days.find((d) => d.day === day)!.marks.map((m) => m.kind);

  assert.deepEqual(kinds('2026-11-14'), ['findings', 'patched']);
  const p = all.find((m) => m.kind === 'patched')!;
  assert.equal(p.link, `/jobs/${patched.id}`);
  assert.match(p.label, /^Patched: docker01\. Installed 1 update; healthy$/);
  const f = all.find((m) => m.kind === 'findings' && m.at.startsWith('2026-11-14'))!;
  assert.equal(f.count, 1);
  assert.match(f.link, /^\/findings\?finding=[0-9a-f-]{36}&view=resolved$/, 'one finding links to itself; it was resolved by the patch');

  // The rollback day: the rollback first, then its held version, the approval asked, the new finding.
  assert.deepEqual(kinds('2026-11-22'), ['rolled_back', 'held', 'approval']);
  const rb = all.find((m) => m.kind === 'rolled_back')!;
  assert.equal(rb.link, `/jobs/${rolled.id}`);
  assert.match(rb.label, /^Rolled back: docker01\. Rolled back after a failed health check; healthy again$/);
  const held = all.find((m) => m.kind === 'held')!;
  assert.equal(held.link, `/jobs/${rolled.id}`);
  assert.match(held.label, /^Held back: libbar on docker01/);
  assert.equal(all.find((m) => m.kind === 'approval')!.label, 'Approval asked: pbs');

  assert.equal(all.filter((m) => m.kind === 'patched').length, 1, 'no dry run, no "nothing to install", nothing from three weeks ago');
  assert.deepEqual(a.totals, { patched: 1, ran: 0, installed: 0, rolled_back: 1, failed: 0, held: 1, findings: 1, approval: 1 });
  assert.equal(dayKey(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  await ctx.db.delete(events);
});
