import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, inventoryItems, jobLogs, jobs, jobSteps, rings, safetyNets, targets } from '../db/schema';
import { discoverAll } from '../services/inventory';
import { collectAllStates, openUpdates } from '../services/state';
import { setContainerRings } from '../services/rings';
import { createJob, JobRunner } from './engine';
import { CONTAINER_UPDATE } from './container';
import { planPolicyJobs } from './planner';
import type { TargetRow } from '../services/targets';

let ctx: TestContext;
let userId: string;
let host: TargetRow;
let runner: JobRunner;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  await addFakeTarget(ctx, userId, 'linux', 'docker01');
  host = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);
  await collectAllStates(ctx);
  host = (await ctx.db.select().from(targets).where(eq(targets.id, host.id)))[0];
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => ctx.close());

const job = async (id: string) => (await ctx.db.select().from(jobs).where(eq(jobs.id, id)))[0];
async function runToEnd(id: string) {
  for (let i = 0; i < 20; i++) {
    await runner.drain();
    const j = await job(id);
    if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.status)) return j;
    ctx.clock.advance(31_000);
  }
  throw new Error('did not finish');
}
const containerJob = (name: string, params: Record<string, unknown> = {}) =>
  createJob(ctx, { type: CONTAINER_UPDATE, target: host, subject: name, dryRun: false, trigger: 'manual', createdBy: userId, params: { container: name, ...params }, nodeKey: `docker:${host.id}` });

test('a newer image: record, pull, recreate, healthy, old container removed', async () => {
  const c = ctx.world.host('docker01').containers.find((x) => x.name === 'nginx-proxy')!;
  const newDigest = ctx.world.registry.get('nginx:1.27');
  const j = await containerJob('nginx-proxy');
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'succeeded', done.summary ?? '');
  assert.equal(c.digest, newDigest);
  assert.ok(ctx.world.calls.includes('docker:maintenance:finish-container:docker01:nginx-proxy'));
  assert.equal((await openUpdates(ctx, host.id)).some((u) => u.subject === 'nginx-proxy'), false, 'pending update resolved');
  assert.match(String((done.plan as { volumes?: string } | null)?.volumes), /does not undo data changes inside volumes/);
});

test('a broken image is rolled back to the recorded digest and not retried', async () => {
  const c = ctx.world.host('docker01').containers.find((x) => x.name === 'homeassistant')!;
  const before = c.digest;
  c.failsAfterUpdate = true;
  const j = await containerJob('homeassistant');
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'rolled_back');
  assert.equal(c.digest, before);
  assert.equal(c.healthy, true);
  const ev = await ctx.db.select().from(events).where(eq(events.jobId, j.id));
  assert.equal(ev[0].type, 'rollback_performed');
  assert.match(ev[0].body, /Data changes inside volumes are not undone/);
  // Item 19: the failed health check is a failed step, and the check after the
  // restore writes its result to the log like the first one does.
  const st = Object.fromEntries((await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, j.id))).map((s) => [s.key, s]));
  assert.equal(st.health.status, 'failed');
  assert.match(String(st.health.error), /Docker healthcheck: unhealthy/);
  assert.equal(st.recheck.status, 'succeeded');
  const recheckLog = await ctx.db.select().from(jobLogs).where(and(eq(jobLogs.jobId, j.id), eq(jobLogs.seq, st.recheck.seq)));
  assert.ok(recheckLog.some((l) => /^ok: Docker healthcheck: healthy/.test(l.message)), recheckLog.map((l) => l.message).join('\n'));

  // The planner does not try the same digest again.
  await collectAllStates(ctx);
  const [test0] = await ctx.db.select().from(rings).where(eq(rings.name, 'Test'));
  const [item] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.name, 'homeassistant'));
  await setContainerRings(ctx, userId, [item.id], test0.id);
  ctx.clock.set(new Date(2026, 10, 21, 2, 10));
  const planned = await planPolicyJobs(ctx);
  assert.equal(planned.filter((p) => p.targetId === host.id).length, 0);
});

test('the app never updates its own containers', async () => {
  ctx.world.host('docker01').containers.push({
    name: 'liminal-app', image: 'liminal-homelab:local', imageId: 'sha256:self', digest: 'sha256:aaa', state: 'running',
    created: new Date().toISOString(), imageCreated: new Date().toISOString(), labels: { 'homelab.liminal.self': 'true' },
  });
  const j = await containerJob('liminal-app');
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'stopped');
  assert.match(String(done.summary), /never updates its own containers/);
  // Item 19: the log names the step once, not "Preflight failed: Preflight failed: ...".
  const lines = (await ctx.db.select().from(jobLogs).where(eq(jobLogs.jobId, j.id))).map((l) => l.message);
  assert.ok(lines.some((l) => /^Preflight failed: Not this app/.test(l)), lines.join('\n'));
  assert.ok(!lines.some((l) => /Preflight failed: Preflight failed/.test(l)), lines.join('\n'));
});

test('optional host snapshot before a batch, recorded for cleanup', async () => {
  ctx.world.registry.set('louislam/uptime-kuma:1', 'sha256:kuma-newer');
  await collectAllStates(ctx);
  const j = await containerJob('uptime-kuma', { hostSnapshot: true });
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'succeeded', done.summary ?? '');
  assert.ok(ctx.world.calls.some((c) => c.startsWith('hv:createSnapshot:101')));
  const nets = await ctx.db.select().from(safetyNets).where(and(eq(safetyNets.jobId, j.id), eq(safetyNets.kind, 'snapshot')));
  assert.equal(nets.length, 1);
});

test('policy: container jobs per host as a batch, first one a dry run', async () => {
  ctx.world.registry.set('portainer/portainer-ce:2.21.4', 'sha256:portainer-newer');
  await collectAllStates(ctx);
  const [std] = await ctx.db.select().from(rings).where(eq(rings.name, 'Test'));
  const [item] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.name, 'portainer'));
  await setContainerRings(ctx, userId, [item.id], std.id);
  await ctx.db.delete(jobs).where(eq(jobs.type, CONTAINER_UPDATE)); // a host without history
  ctx.clock.set(new Date(2026, 10, 22, 2, 15));
  // Deleting the history above also forgot homeassistant's rollback, so it is planned again too.
  const planned = (await planPolicyJobs(ctx)).filter((p) => p.targetId === host.id);
  assert.ok(planned.length >= 1);
  assert.ok(planned.every((p) => p.dryRun), 'a host without history starts with dry runs');
  const rows = await Promise.all(planned.map((p) => job(p.jobId)));
  assert.ok(rows.some((r) => r.subject === 'portainer'));
  assert.equal(new Set(rows.map((r) => r.groupId)).size, 1, 'one batch per host');
  assert.ok(rows.every((r) => r.nodeKey === `docker:${host.id}`));
  assert.equal(rows.filter((r) => (r.params as { hostSnapshot?: boolean }).hostSnapshot).length, 0, 'host snapshot only when the host asks for it');
});
