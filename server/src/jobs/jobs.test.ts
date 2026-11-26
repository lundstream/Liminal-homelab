// The full patch flow against the fake world: success, failed health check and
// rollback, safety net unavailable, backup fallback, PBS and DC rules, dry run
// first, approval, resume after restart, one job per node, window closed,
// snapshot cleanup.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, jobLogs, jobs, jobSteps, rings, safetyNets } from '../db/schema';
import { discoverAll } from '../services/inventory';
import { collectAllStates, openUpdates } from '../services/state';
import { createRing, setTargetRing } from '../services/rings';
import { getTargetRow, type TargetRow } from '../services/targets';
import { createJob, JobRunner } from './engine';
import { PATCH } from './patch';
import { approveJob, cleanupSafetyNets, planPolicyJobs } from './planner';
import { jobOutcome, jobSafetyNet } from './story';
import { IMMEDIATE } from '../services/notify';

let ctx: TestContext;
let userId: string;
let docker01: TargetRow;
let dc01: TargetRow;
let pbs: TargetRow;
let runner: JobRunner;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  dc01 = await addFakeTarget(ctx, userId, 'windows', 'dc01');
  pbs = await addFakeTarget(ctx, userId, 'linux', 'pbs');
  await discoverAll(ctx);
  await collectAllStates(ctx);
  docker01 = await getTargetRow(ctx, docker01.id);
  dc01 = await getTargetRow(ctx, dc01.id);
  pbs = await getTargetRow(ctx, pbs.id);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => ctx.close());

beforeEach(() => {
  for (const h of ctx.world.hosts.values()) {
    h.healthFailsAfterApply = false;
    h.applyFails = null;
    h.rebootAfterApply = false;
    h.staysDownAfterReboot = false;
    h.broken = false;
    h.reachable = true;
  }
  for (const g of ctx.world.cluster.guests) g.snapshotCapable = true;
  ctx.world.backupOk = true;
});

const patchJob = (t: TargetRow, opts: { dryRun?: boolean } = {}) =>
  createJob(ctx, { type: PATCH, target: t, dryRun: opts.dryRun ?? false, trigger: 'manual', createdBy: userId, nodeKey: `pve:pve` });

const job = async (id: string) => (await ctx.db.select().from(jobs).where(eq(jobs.id, id)))[0];
const steps = async (id: string) => Object.fromEntries((await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, id))).map((s) => [s.key, s.status]));
const eventsOf = async (id: string) => (await ctx.db.select().from(events).where(eq(events.jobId, id))).map((e) => e.type);

/** Drives the runner, advancing the clock past waits, until the job is finished. */
async function runToEnd(id: string, maxRounds = 40) {
  for (let i = 0; i < maxRounds; i++) {
    await runner.drain();
    const j = await job(id);
    if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.status)) return j;
    ctx.clock.advance(61_000);
  }
  throw new Error(`job ${id} did not finish: ${(await job(id)).status}`);
}

test('success: snapshot, apply, reboot, healthy, snapshot kept for retention', async () => {
  const host = ctx.world.host('docker01');
  host.rebootAfterApply = true;
  const before = host.updates.length;
  assert.ok(before > 0);
  const j = await patchJob(docker01);
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'succeeded', done.summary ?? '');
  assert.match(String(done.summary), /Installed 3 updates, rebooted; healthy/);
  assert.deepEqual(await steps(j.id), {
    preflight: 'succeeded', safety_net: 'succeeded', apply: 'succeeded', reboot: 'succeeded',
    health: 'succeeded', rollback: 'skipped', recheck: 'skipped', cleanup: 'succeeded',
  });
  // The snapshot came before anything changed.
  const calls = ctx.world.calls.filter((c) => /createSnapshot:101|applyUpdates:docker01/.test(c));
  assert.deepEqual(calls.map((c) => c.split(':')[1]), ['createSnapshot', 'applyUpdates']);
  const [net] = await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, j.id));
  assert.equal(net.kind, 'snapshot');
  assert.equal(net.expiresAt.getTime() - net.createdAt.getTime(), 24 * 3600_000);
  assert.equal((await openUpdates(ctx, docker01.id)).length, 0, 'cleanup re-collected state');
  // Zone and executor are recorded on every step.
  const s = await ctx.db.select().from(jobSteps).where(and(eq(jobSteps.jobId, j.id), eq(jobSteps.key, 'apply')));
  assert.equal(s[0].executor, 'core');
  assert.equal(s[0].zoneId, docker01.zoneId);
});

test('failed health check: roll back, start, check again, tell the owner', async () => {
  const host = ctx.world.host('docker01');
  host.updates = [{ name: 'libfoo', currentVersion: '1', newVersion: '2', security: true, severity: null }];
  await collectAllStates(ctx);
  host.healthFailsAfterApply = true;
  const j = await patchJob(docker01);
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'rolled_back');
  assert.match(String(done.summary), /failed health check; healthy again/);
  assert.equal(host.broken, false, 'the snapshot restored the healthy state');
  assert.deepEqual(host.updates.map((u) => u.name), ['libfoo'], 'the update is pending again');
  assert.ok(ctx.world.calls.some((c) => c.startsWith('hv:rollbackSnapshot:101')));
  assert.ok(ctx.world.calls.includes('hv:startGuest:101'));
  assert.deepEqual(await eventsOf(j.id), ['rollback_performed']);
  const [net] = await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, j.id));
  assert.ok(net.expiresAt.getTime() - net.createdAt.getTime() >= 7 * 86400_000 - 120_000, 'kept longer after trouble');
  // Item 19: the step that found the problem reads as failed, and says what failed.
  const st = await steps(j.id);
  assert.equal(st.health, 'failed', 'the health check that triggered the rollback is not a success');
  assert.equal(st.rollback, 'succeeded');
  assert.equal(st.recheck, 'succeeded');
  const [hs] = await ctx.db.select().from(jobSteps).where(and(eq(jobSteps.jobId, j.id), eq(jobSteps.key, 'health')));
  assert.match(String(hs.error), /Services: Not running any more: nginx\.service/);
  // Item 21: what the job page tells: the outcome in plain words and the safety net.
  const outcome = jobOutcome(done);
  assert.deepEqual(outcome, { kind: 'rolled_back', cause: 'health', failedChecks: ['Services: Not running any more: nginx.service'] });
  const allSteps = await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, j.id));
  const shown = await jobSafetyNet(ctx, done, allSteps);
  assert.equal(shown?.kind, 'snapshot');
  assert.match(String(shown?.name), /^liminal_[0-9a-f]{12}$/);
  assert.equal(shown?.where, 'VM 101 on pve');
  assert.equal(shown?.takenAt, net.createdAt.toISOString());
  assert.equal(shown?.keptUntil, net.expiresAt.toISOString());
});

test('the job page outcome: dry run, nothing to do, unhealthy after rollback, stopped', async () => {
  const base = { memo: {}, dryRun: false, status: 'succeeded' } as unknown as Parameters<typeof jobOutcome>[0];
  assert.equal(jobOutcome({ ...base, dryRun: true }).kind, 'dry_run');
  assert.equal(jobOutcome({ ...base, memo: { nothingToDo: true } }).kind, 'nothing');
  assert.deepEqual(jobOutcome({ ...base, status: 'rolled_back', memo: { applyError: 'dpkg failed', rolledBack: true, recheck: { ok: false, checks: [] } } }), { kind: 'rolled_back_unhealthy', cause: 'apply', failedChecks: [] });
  assert.equal(jobOutcome({ ...base, status: 'stopped' }).kind, 'stopped');
  assert.equal(jobOutcome({ ...base, status: 'waiting' }).kind, 'waiting');
});

test('no snapshot and no backup: the job stops before changing anything', async () => {
  ctx.world.guest(101).snapshotCapable = false;
  ctx.world.backupOk = false;
  // The previous test's rollback holds libfoo (item 18b): give this job something of its own.
  ctx.world.host('docker01').updates.push({ name: 'libnew', currentVersion: '1', newVersion: '2', security: false, severity: null });
  await collectAllStates(ctx);
  const applies = ctx.world.calls.filter((c) => c === 'linux:applyUpdates:docker01').length;
  const j = await patchJob(docker01);
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'stopped');
  assert.match(String(done.summary), /backup to pbs did not complete/);
  assert.equal(ctx.world.calls.filter((c) => c === 'linux:applyUpdates:docker01').length, applies, 'nothing was applied');
  assert.deepEqual(await eventsOf(j.id), ['safety_net_failed']);
});

test('storage without snapshots: a verified backup, restored on failure', async () => {
  const host = ctx.world.host('docker01');
  host.updates = [{ name: 'libbar', currentVersion: '1', newVersion: '2', security: false, severity: null }];
  await collectAllStates(ctx);
  host.applyFails = 'dpkg: error processing package libbar';
  ctx.world.guest(101).snapshotCapable = false;
  const j = await patchJob(docker01);
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'rolled_back');
  assert.ok(ctx.world.calls.some((c) => c.startsWith('hv:backupGuest:101:pbs')));
  assert.ok(ctx.world.calls.some((c) => c.startsWith('hv:restoreBackup:101')));
  assert.match(String(done.summary), /failed install/);
  // Item 29: the plan says a backup, not "Proxmox snapshot ... kept 24 h" (seen on the lab).
  assert.equal(done.plan?.safetyNet, "A verified backup of qemu 101 on pve to pbs, because its storage cannot snapshot; restoring it replaces the whole guest; the backup is kept by the storage's own retention");
});

test('a backup the token cannot restore is no safety net: the job stops before changing anything (item 29)', async () => {
  // Found on the lab: Proxmox VE 9 took the backup with the guide's role, then refused the
  // restore ("403 Permission check failed (/sdn/zones/localnetwork/vmbr0, SDN.Use)") after the
  // VM had been stopped for it.
  const pve = ctx.world.host('pve');
  pve.missingPrivileges = ['SDN.Use'];
  const host = ctx.world.host('docker01');
  host.updates = [{ name: 'libsdn', currentVersion: '1', newVersion: '2', security: false, severity: null }];
  await collectAllStates(ctx);
  ctx.world.guest(101).snapshotCapable = false;
  const applies = ctx.world.calls.filter((c) => c === 'linux:applyUpdates:docker01').length;
  const backups = ctx.world.calls.filter((c) => c.startsWith('hv:backupGuest:101')).length;
  try {
    const j = await patchJob(docker01);
    const done = await runToEnd(j.id);
    assert.equal(done.status, 'stopped');
    assert.match(String(done.summary), /could be taken but not restored: the token lacks SDN\.Use on \/sdn\/zones\/localnetwork\/vmbr0/);
    assert.match(String(done.error ?? done.summary), /pveum role modify LiminalPatch -append 1 -privs "SDN\.Use"/);
    assert.equal(ctx.world.calls.filter((c) => c === 'linux:applyUpdates:docker01').length, applies, 'nothing was applied');
    assert.equal(ctx.world.calls.filter((c) => c.startsWith('hv:backupGuest:101')).length, backups, 'no backup was taken');
    assert.deepEqual(await eventsOf(j.id), ['safety_net_failed']);
  } finally {
    pve.missingPrivileges = [];
  }
});

test('a rollback that fails is mailed at once as "rollback failed" (item 29)', async () => {
  const host = ctx.world.host('docker01');
  host.updates = [{ name: 'libroll', currentVersion: '1', newVersion: '2', security: false, severity: null }];
  await collectAllStates(ctx);
  host.healthFailsAfterApply = true;
  ctx.world.guest(101).rollbackFails = 'Rollback to liminal_x failed: task ended with exit status "VM is locked (backup)"';
  try {
    const j = await patchJob(docker01);
    const done = await runToEnd(j.id);
    assert.equal(done.status, 'failed');
    assert.deepEqual(await eventsOf(j.id), ['rollback_failed']);
    const [ev] = await ctx.db.select().from(events).where(eq(events.jobId, j.id));
    assert.equal(ev.severity, 'critical');
    assert.equal(ev.title, 'docker01: rollback failed');
    assert.match(ev.body, /Check it now: it may be stopped, or still have the change that failed/);
    assert.ok(IMMEDIATE.rollback_failed, 'mailed at once, not only weekly');
    // The failed job skipped its clean-up: the safety net, maybe the only way back, is still kept a week.
    const [net] = await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, j.id));
    assert.ok(net.expiresAt.getTime() >= ctx.clock.now().getTime() + 6 * 86400_000, `kept about a week, not the normal retention (${net.expiresAt.toISOString()})`);
  } finally {
    delete ctx.world.guest(101).rollbackFails;
    ctx.world.guest(101).status = 'running';
  }
});

test('a guest that does not come back after its rollback: mailed at once, versions held, safety net kept (found in review)', async () => {
  const host = ctx.world.host('docker01');
  host.updates = [{ name: 'libgone', currentVersion: '1', newVersion: '2', security: false, severity: null }];
  await collectAllStates(ctx);
  host.healthFailsAfterApply = true;
  ctx.world.guest(101).downAfterRollback = true;
  try {
    const j = await patchJob(docker01);
    const done = await runToEnd(j.id, 80);
    assert.equal(done.status, 'failed');
    assert.deepEqual(await eventsOf(j.id), ['rollback_failed'], 'not an unmailed "job failed"');
    const [ev] = await ctx.db.select().from(events).where(eq(events.jobId, j.id));
    assert.equal(ev.title, 'docker01: not back after the rollback');
    assert.equal(ev.severity, 'critical');
    const held = (await openUpdates(ctx, docker01.id)).find((u) => u.name === 'libgone');
    assert.ok(held?.heldAt, 'the version it tried is held, so the next window does not try it again');
    const [net] = await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, j.id));
    assert.ok(net.expiresAt.getTime() >= ctx.clock.now().getTime() + 6 * 86400_000, 'safety net kept about a week');
  } finally {
    delete ctx.world.guest(101).downAfterRollback;
    ctx.world.guest(101).status = 'running';
  }
});

test('the PBS guest never uses a backup as its safety net', async () => {
  ctx.world.guest(100).snapshotCapable = false;
  const j = await patchJob(pbs);
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'stopped');
  assert.match(String(done.summary), /Snapshot not possible|not allowed/);
  assert.equal(ctx.world.calls.some((c) => c.startsWith('hv:backupGuest:100')), false);
});

test('more than one DC in the domain: no automatic rollback, the owner decides', async () => {
  ctx.world.host('dc01').facts = { hostname: 'DC01', domainController: true, domain: 'corp.lan' };
  ctx.world.cluster.guests.push({ vmid: 105, name: 'dc02', node: 'pve', type: 'qemu', status: 'running', ips: ['192.168.1.6'], ostype: 'win11' });
  const dc02 = await addFakeTarget(ctx, userId, 'windows', 'dc02');
  ctx.world.host('dc02').facts = { hostname: 'DC02', domainController: true, domain: 'corp.lan' };
  const { testTarget } = await import('../services/targets');
  await testTarget(ctx, userId, dc01.id);
  await testTarget(ctx, userId, dc02.id);
  ctx.world.host('dc01').healthFailsAfterApply = true;
  const j = await patchJob(await getTargetRow(ctx, dc01.id));
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'stopped');
  assert.match(String(done.summary), /not rolled back automatically/);
  assert.equal(ctx.world.calls.some((c) => c.startsWith('hv:rollbackSnapshot:102')), false);
  assert.deepEqual(await eventsOf(j.id), ['dc_rollback_refused']);
});

test('a target not linked to a Proxmox guest has no safety net and stops', async () => {
  const bare = await addFakeTarget(ctx, userId, 'linux', 'nas');
  const j = await patchJob(bare);
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'stopped');
  assert.match(String(done.summary), /not linked to a Proxmox guest/);
});

test('policy: first job is a dry run, then the real job; only in the window', async () => {
  const [test0] = await ctx.db.select().from(rings).where(eq(rings.name, 'Test'));
  const fresh = await addFakeTarget(ctx, userId, 'linux', 'web02');
  ctx.world.cluster.guests.push({ vmid: 106, name: 'web02', node: 'pve', type: 'qemu', status: 'running', ips: [], ostype: 'l26' });
  ctx.world.host('web02').updates = [{ name: 'curl', currentVersion: '8.1', newVersion: '8.2', security: true, severity: null }];
  await discoverAll(ctx);
  await collectAllStates(ctx);
  await setTargetRing(ctx, userId, fresh.id, test0.id);

  ctx.clock.set(new Date(2026, 10, 18, 12, 0)); // outside the 02:00 window
  assert.equal((await planPolicyJobs(ctx)).filter((p) => p.targetId === fresh.id).length, 0);

  ctx.clock.set(new Date(2026, 10, 19, 2, 10)); // inside
  const first = (await planPolicyJobs(ctx)).find((p) => p.targetId === fresh.id)!;
  assert.equal(first.dryRun, true);
  await runToEnd(first.jobId);
  const dry = await job(first.jobId);
  assert.equal(dry.status, 'succeeded');
  assert.ok(dry.plan && (dry.plan as { safetyNet: string }).safetyNet.includes('snapshot'));
  assert.equal(ctx.world.calls.some((c) => c === 'linux:applyUpdates:web02'), false, 'a dry run changes nothing');
  assert.equal((await steps(first.jobId)).safety_net, 'skipped');

  const second = (await planPolicyJobs(ctx)).find((p) => p.targetId === fresh.id)!;
  assert.equal(second.dryRun, false);
  assert.ok((await job(second.jobId)).notAfter, 'policy jobs end with the window');
  await runToEnd(second.jobId);
  assert.equal((await job(second.jobId)).status, 'succeeded');
});

test('approve mode: the job waits for approval, then runs in the next window', async () => {
  const ring = await createRing(ctx, userId, { name: 'Ask first', delayDays: 0, deadlineDays: 5, mode: 'approve', window: { days: [], start: '02:00', durationMinutes: 120 } });
  await setTargetRing(ctx, userId, pbs.id, ring.id);
  ctx.world.host('pbs').updates = [{ name: 'proxmox-backup-server', currentVersion: '4.0.14-1', newVersion: '4.0.18-1', security: false, severity: null }];
  await collectAllStates(ctx);
  // pbs had a successful dry-run-free history? Give it one so the job is real.
  await ctx.db.insert(jobs).values({ type: PATCH, status: 'succeeded', dryRun: true, targetId: pbs.id, zoneId: pbs.zoneId, executor: 'core', trigger: 'manual' });
  ctx.clock.set(new Date(2026, 10, 20, 2, 5));
  const p = (await planPolicyJobs(ctx)).find((x) => x.targetId === pbs.id)!;
  assert.equal(p.awaitingApproval, true);
  assert.equal((await job(p.jobId)).status, 'awaiting_approval');
  assert.deepEqual(await eventsOf(p.jobId), ['approval_needed']);
  await runner.drain();
  assert.equal((await job(p.jobId)).status, 'awaiting_approval', 'not run without approval');

  ctx.clock.set(new Date(2026, 10, 20, 9, 0));
  await approveJob(ctx, userId, p.jobId, false);
  const approved = await job(p.jobId);
  assert.equal(approved.status, 'queued');
  assert.equal(approved.approvedBy, userId);
  assert.deepEqual(approved.runAfter, new Date(2026, 10, 21, 2, 0));
});

test('resume after a restart: a new runner continues at the step it was in', async () => {
  const host = ctx.world.host('docker01');
  host.updates = [{ name: 'libz', currentVersion: '1', newVersion: '2', security: true, severity: null }];
  await collectAllStates(ctx);
  host.rebootAfterApply = true;
  const j = await patchJob(docker01);
  await runner.drain(); // stops while waiting for the reboot
  assert.equal((await job(j.id)).status, 'waiting');
  assert.equal((await steps(j.id)).reboot, 'running');

  // "Restart": a different runner instance picks it up once the wait is over.
  const after = new JobRunner(ctx, { pollScale: 0 });
  ctx.clock.advance(31_000);
  await after.drain();
  const done = await job(j.id);
  assert.equal(done.status, 'succeeded');
  const reboots = ctx.world.calls.filter((c) => c === 'linux:reboot:docker01').length;
  assert.equal(reboots, 2, 'one reboot in this test (one in the first test): never repeated on resume');

  // A job whose runner died mid-step (lease expired) is resumed with attempt 2.
  const k = await patchJob(docker01, { dryRun: true });
  await ctx.db.update(jobs).set({ status: 'running', leaseOwner: 'dead-runner', leaseUntil: new Date(ctx.clock.now().getTime() - 1000), startedAt: ctx.clock.now() }).where(eq(jobs.id, k.id));
  await ctx.db.update(jobSteps).set({ status: 'running', attempt: 1 }).where(and(eq(jobSteps.jobId, k.id), eq(jobSteps.key, 'preflight')));
  await after.drain();
  const [pre] = await ctx.db.select().from(jobSteps).where(and(eq(jobSteps.jobId, k.id), eq(jobSteps.key, 'preflight')));
  assert.equal(pre.attempt, 2);
  assert.equal((await job(k.id)).status, 'succeeded');
});

test('one job per node at a time; a closed window cancels a job that never started', async () => {
  const a = await patchJob(docker01, { dryRun: true });
  const b = await patchJob(pbs, { dryRun: true });
  ctx.world.host('docker01').rebootAfterApply = false;
  // Make a hold the node: running with a live lease by another instance.
  await ctx.db.update(jobs).set({ status: 'waiting', startedAt: ctx.clock.now(), runAfter: new Date(ctx.clock.now().getTime() + 3600_000) }).where(eq(jobs.id, a.id));
  await runner.drain();
  assert.equal((await job(b.id)).status, 'queued', 'b waits while a holds the node');
  await ctx.db.update(jobs).set({ status: 'cancelled' }).where(eq(jobs.id, a.id));
  await runner.drain();
  assert.equal((await job(b.id)).status, 'succeeded');

  const c = await createJob(ctx, { type: PATCH, target: docker01, dryRun: true, trigger: 'policy', createdBy: null, notAfter: new Date(ctx.clock.now().getTime() - 1000) });
  await runner.drain();
  assert.equal((await job(c.id)).status, 'cancelled');
});

test('a job that started in its window is finished, and says it ran past it (item 29)', async () => {
  // On the lab a Windows patch in a 15-minute window ended 21 minutes after the window closed.
  const host = ctx.world.host('docker01');
  host.updates = [{ name: 'libslow', currentVersion: '1', newVersion: '2', security: false, severity: null }];
  host.rebootAfterApply = true;
  await collectAllStates(ctx);
  const j = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'policy', createdBy: null, notAfter: new Date(ctx.clock.now().getTime() + 1_000) });
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'succeeded', 'not stopped halfway');
  assert.match(String(done.summary), /^Installed 1 update, rebooted; healthy; finished \d+ min after its maintenance window closed$/);
  const lines = (await ctx.db.select().from(jobLogs).where(eq(jobLogs.jobId, j.id))).map((l) => l.message);
  assert.ok(lines.some((m) => /The maintenance window closed at \d\d:\d\d UTC; the job had started in it and was finished, not stopped halfway/.test(m)));
});

test('snapshots are deleted after their retention, never left behind', async () => {
  const open = await ctx.db.select().from(safetyNets).where(eq(safetyNets.kind, 'snapshot'));
  assert.ok(open.length > 0);
  ctx.clock.advance(8 * 86400_000);
  const r = await cleanupSafetyNets(ctx);
  assert.equal(r.failed, 0);
  assert.ok(r.deleted >= 1);
  const left = (await ctx.db.select().from(safetyNets).where(eq(safetyNets.kind, 'snapshot'))).filter((n) => !n.deletedAt);
  assert.equal(left.length, 0, JSON.stringify(left.map((n) => ({ vmid: n.vmid, err: n.deleteError, exp: n.expiresAt }))));
  assert.equal((ctx.world.guest(101).snapshots ?? []).length, 0);
});

test('a target whose state was never collected: the dry run plans its updates and the job installs them (D-158)', async () => {
  ctx.world.cluster.guests.push({ vmid: 130, name: 'web09', node: 'pve', type: 'qemu', status: 'running', ips: ['192.168.1.69'], ostype: 'l26', onboot: true, snapshotCapable: true });
  const h = ctx.world.host('web09', 'linux');
  h.facts = { hostname: 'web09' };
  h.updates = [{ name: 'libbar', currentVersion: '1', newVersion: '2', security: false, severity: null }];
  let web09 = await addFakeTarget(ctx, userId, 'linux', 'web09');
  await discoverAll(ctx);
  web09 = await getTargetRow(ctx, web09.id);
  assert.ok(web09.guestItemId, 'linked to its guest');
  assert.equal((await openUpdates(ctx, web09.id)).length, 0, 'nothing collected yet, as right after adding it');

  // Before the fix: an empty plan, and a real job that ended "Nothing to install".
  const dry = await runToEnd((await patchJob(web09, { dryRun: true })).id);
  assert.equal(dry.status, 'succeeded');
  assert.deepEqual(((dry.plan as { updates: Array<{ name: string }> }).updates).map((u) => u.name), ['libbar']);
  const real = await runToEnd((await patchJob(web09)).id);
  assert.equal(real.summary, 'Installed 1 update; healthy');

  // The VM rolled back by hand a minute after the job's own collection said "up to date":
  // the next job still finds the update (no freshness window is trusted).
  assert.equal((await openUpdates(ctx, web09.id)).length, 0);
  h.updates = [{ name: 'libbar', currentVersion: '1', newVersion: '2', security: false, severity: null }];
  ctx.clock.advance(60_000);
  const again = await runToEnd((await patchJob(web09, { dryRun: true })).id);
  assert.deepEqual(((again.plan as { updates: Array<{ name: string }> }).updates).map((u) => u.name), ['libbar']);
});
