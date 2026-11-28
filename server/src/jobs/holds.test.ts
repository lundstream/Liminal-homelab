// Item 18b: after a rollback only that exact version or digest is held back; a
// newer version or digest of the same package or image is offered normally.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, isNull } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, inventoryItems, jobs, pendingUpdates, rings } from '../db/schema';
import { discoverAll } from '../services/inventory';
import { collectAllStates } from '../services/state';
import { evaluateAll, releaseHold, setContainerRings, setTargetRing } from '../services/rings';
import { createJob, JobRunner } from './engine';
import { PATCH } from './patch';
import { CONTAINER_UPDATE } from './container';
import { planPolicyJobs } from './planner';
import { holdCommands } from '../providers/linux-patch';
import { windowsApply } from '../providers/windows-patch';
import type { TargetRow } from '../services/targets';

let ctx: TestContext;
let userId: string;
let docker01: TargetRow;
let host: TargetRow;
let runner: JobRunner;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  host = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);
  const [testRing] = await ctx.db.select().from(rings).where(eq(rings.name, 'Test'));
  await setTargetRing(ctx, userId, docker01.id, testRing.id);
  const items = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.name, 'nginx-proxy'));
  await setContainerRings(ctx, userId, [items[0].id], testRing.id);
  // History so policy jobs are real jobs, not first dry runs.
  for (const [t, type] of [[docker01, PATCH], [host, CONTAINER_UPDATE]] as const) {
    await ctx.db.insert(jobs).values({ type, status: 'succeeded', dryRun: true, targetId: t.id, zoneId: t.zoneId, executor: 'core', trigger: 'manual' });
  }
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => ctx.close());

async function runToEnd(id: string) {
  for (let i = 0; i < 30; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
    if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.status)) return j;
    ctx.clock.advance(61_000);
  }
  throw new Error('job did not finish');
}
const pkg = (name: string, version: string) => ({ name, currentVersion: '1.0', newVersion: version, security: true, severity: null });
const open = (targetId: string) => ctx.db.select().from(pendingUpdates).where(and(eq(pendingUpdates.targetId, targetId), isNull(pendingUpdates.resolvedAt)));
let day = 23;
/** Moves the clock into the next Test-ring window (02:00 local). */
const nextWindow = () => ctx.clock.set(new Date(2026, 10, day++, 2, 10));

test('a rolled-back package version is held; other updates proceed without it', async () => {
  const h = ctx.world.host('docker01');
  h.updates = [pkg('libfoo', '2.0')];
  h.healthFailsAfterApply = true;
  await collectAllStates(ctx);
  const j = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  assert.equal((await runToEnd(j.id)).status, 'rolled_back');
  const [libfoo] = (await open(docker01.id)).filter((u) => u.name === 'libfoo');
  assert.ok(libfoo.heldAt, 'libfoo 2.0 is held');
  assert.equal(libfoo.heldByJobId, j.id);
  // Item 61a: the mail says what the app knows: every version the run tried is held, not one known bad version.
  const [mail] = await ctx.db.select().from(events).where(and(eq(events.jobId, j.id), eq(events.type, 'rollback_performed')));
  assert.match(mail.body, /Every version this job tried is held back .* since which of them made the check fail is not known/);
  assert.doesNotMatch(mail.body, /exact versions/i);
  const { computeStatus } = await import('../services/status');
  assert.match((await computeStatus(ctx)).items.find((i) => i.key === 'rolled_back')!.detail, /versions that were part of the failed run are held back, since which of them made the check fail is not known/);

  // Nothing else pending: the target is "held", and no job is planned.
  nextWindow();
  assert.equal((await evaluateAll(ctx)).find((s) => s.id === docker01.id)!.evaluation.status, 'held');
  assert.equal((await planPolicyJobs(ctx)).filter((p) => p.targetId === docker01.id).length, 0);
  // Item 21: a job by hand then installs nothing, and says why rather than just "nothing to install".
  h.healthFailsAfterApply = false;
  const byHand = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  const done = await runToEnd(byHand.id);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.summary, 'Nothing to install: 1 update is held back after an earlier rollback');

  // A different package arrives: a job runs, and libfoo 2.0 stays out of it.
  h.healthFailsAfterApply = false;
  h.updates = [pkg('libfoo', '2.0'), pkg('libbar', '5.0')];
  await collectAllStates(ctx);
  nextWindow();
  const planned = (await planPolicyJobs(ctx)).find((p) => p.targetId === docker01.id)!;
  assert.ok(planned, 'a job for libbar');
  assert.equal((await runToEnd(planned.jobId)).status, 'succeeded');
  assert.ok(ctx.world.calls.includes('linux:applied:docker01:libbar@5.0'), 'only libbar was installed');
  assert.deepEqual((await open(docker01.id)).map((u) => `${u.name}@${u.newVersion}`), ['libfoo@2.0']);
});

test('a newer version of the held package is offered normally', async () => {
  const h = ctx.world.host('docker01');
  h.updates = [pkg('libfoo', '3.0')];
  await collectAllStates(ctx);
  const rows = await open(docker01.id);
  assert.deepEqual(rows.map((u) => `${u.name}@${u.newVersion}`), ['libfoo@3.0']);
  assert.equal(rows[0].heldAt, null, 'the new version is not held');
  nextWindow();
  const planned = (await planPolicyJobs(ctx)).find((p) => p.targetId === docker01.id)!;
  assert.ok(planned);
  assert.equal((await runToEnd(planned.jobId)).status, 'succeeded');
  assert.ok(ctx.world.calls.includes('linux:applied:docker01:libfoo@3.0'));
});

test('container: the rolled-back digest is held, a newer digest is offered', async () => {
  const c = ctx.world.host('docker01').containers.find((x) => x.name === 'nginx-proxy')!;
  // The planner may already have updated it in the tests above: publish a new, broken image.
  ctx.world.registry.set('nginx:1.27', 'sha256:nginx-broken');
  c.failsAfterUpdate = true;
  await collectAllStates(ctx);
  const j = await createJob(ctx, { type: CONTAINER_UPDATE, target: host, subject: 'nginx-proxy', dryRun: false, trigger: 'manual', createdBy: userId, params: { container: 'nginx-proxy' }, nodeKey: `docker:${host.id}` });
  assert.equal((await runToEnd(j.id)).status, 'rolled_back');
  const held = (await open(host.id)).find((u) => u.subject === 'nginx-proxy')!;
  assert.ok(held.heldAt);
  nextWindow();
  assert.equal((await planPolicyJobs(ctx)).filter((p) => p.targetId === host.id).length, 0, 'the held digest is not retried');

  c.failsAfterUpdate = false;
  ctx.world.registry.set('nginx:1.27', 'sha256:nginx-even-newer');
  await collectAllStates(ctx);
  const fresh = (await open(host.id)).find((u) => u.subject === 'nginx-proxy')!;
  assert.equal(fresh.newVersion, 'sha256:nginx-even-newer');
  assert.equal(fresh.heldAt, null);
  nextWindow();
  const planned = (await planPolicyJobs(ctx)).find((p) => p.targetId === host.id)!;
  assert.ok(planned, 'the newer digest is offered');
  assert.equal((await runToEnd(planned.jobId)).status, 'succeeded');
  assert.equal(c.digest, 'sha256:nginx-even-newer');
});

test('the owner can release a hold', async () => {
  const h = ctx.world.host('docker01');
  h.updates = [pkg('libqux', '1.1')];
  h.healthFailsAfterApply = true;
  await collectAllStates(ctx);
  const j = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  await runToEnd(j.id);
  const [row] = (await open(docker01.id)).filter((u) => u.name === 'libqux');
  assert.ok(row.heldAt);
  await releaseHold(ctx, userId, row.id);
  assert.notEqual((await evaluateAll(ctx)).find((s) => s.id === docker01.id)!.evaluation.status, 'held');
});

test('hold commands: an apt pin per exact version, dnf excludes, unsafe text dropped', () => {
  const apt = holdCommands('apt', [{ name: 'libfoo', version: '2.0-1' }, { name: 'bad;rm -rf /', version: '1' }]);
  const b64 = /echo (\S+) \| base64 -d/.exec(apt.before)![1];
  const file = Buffer.from(b64, 'base64').toString();
  assert.match(file, /Package: libfoo\nPin: version 2\.0-1\nPin-Priority: -1/);
  assert.equal(file.includes('rm -rf'), false);
  assert.equal(holdCommands('apt', []).before, 'rm -f /etc/apt/preferences.d/liminal-holds');
  assert.equal(holdCommands('dnf', [{ name: 'openssl-libs', version: '1:3.2.2-6.el9' }]).dnfArgs, ' --exclude=openssl-libs-3.2.2-6.el9');
});

test('Windows: a held KB is never installed through an empty selection', async () => {
  // The helper reads an empty KB list as "everything"; with a hold and no other KB, nothing may be submitted.
  const logs: string[] = [];
  const io = {
    jobId: '00000000-0000-4000-8000-0000000000aa', dryRun: false, attempt: 1, params: {},
    memo: { hold: [{ name: 'KB5050001', version: 'KB5050001' }], updates: ['2025-11 Intel driver update'] } as Record<string, unknown>,
    saveMemo: async () => undefined, log: async (l: string) => void logs.push(l), now: () => new Date(), sleep: async () => undefined,
  };
  const r = await windowsApply(async () => { throw new Error('must not connect to the target'); }, io);
  assert.equal(r.changed, false);
  assert.match(r.summary, /held back/);
  assert.ok(logs.some((l) => /no KB number/.test(l)));
});
