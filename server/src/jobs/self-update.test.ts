// Item 56: the app updates itself (docs/self-update.md). On the fake Proxmox: it finds its own VM only by its SMBIOS
// UUID and refuses every other VM; the job takes a snapshot of its own VM, hands over to the updater, and finishes when
// the new version runs; after the updater rolled the VM back, the old version finishes the job as rolled back, with the
// reason the updater wrote into the snapshot. The updater itself (deploy/self-update.sh) runs on the lab.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { jobs, jobSteps, safetyNets, settings } from '../db/schema';
import { discoverAll } from '../services/inventory';
import { EXCLUSIVE_BUSY, JobRunner, createJob } from './engine';
import './types';
import { confirmRemote, locateSelf, requestCheck, selfUpdateView, startSelfUpdate } from '../services/self-update';
import { selfAction, smbiosUuid } from '../providers/self-guest';
import { beat } from '../lib/heartbeat';
import { selfRollback } from '../self-rollback';
import type { TargetRow } from '../services/targets';

const UUID = '4a6b2c1d-0e9f-4a8b-9c7d-112233445566';
const OTHER = '99999999-0000-4000-8000-000000000001';
const FROM = 'a'.repeat(40);
const TO = 'b'.repeat(40);
const ORIGIN = '/srv/git/liminal-homelab.git';

let ctx: TestContext;
let userId: string;
let runner: JobRunner;
let pve: TargetRow;
const outbox = () => path.join(ctx.cfg.selfUpdateDir, 'outbox');
const inbox = () => path.join(ctx.cfg.selfUpdateDir, 'inbox');
const answer = (name: string, v: unknown) => fs.writeFileSync(path.join(outbox(), name), JSON.stringify(v));

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  runner = new JobRunner(ctx, { pollScale: 0 });
  // The app's own VM (with this machine's UUID) and another VM with another UUID.
  ctx.world.cluster.guests.push({ vmid: 9001, name: 'lab-app', node: 'pve', type: 'qemu', status: 'running', ips: [], ostype: 'l26', uuid: UUID });
  ctx.world.cluster.guests.push({ vmid: 9002, name: 'lab-linux', node: 'pve', type: 'qemu', status: 'running', ips: [], ostype: 'l26', uuid: OTHER });
  pve = await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  await discoverAll(ctx);
  fs.mkdirSync(outbox(), { recursive: true });
  fs.mkdirSync(inbox(), { recursive: true });
  answer('identity.json', { writtenAt: new Date().toISOString(), productUuid: UUID, origin: ORIGIN, commit: FROM, branch: 'main', version: '0.1.0', ips: [] });
  // As in the README's installation: the database is the stack's own service in the same VM (only read for that).
  ctx.cfg.databaseUrl = 'postgres://liminal:x@db:5432/liminal';
});
after(async () => ctx.close());

test('the SMBIOS UUID decides which VM is this machine; every change to another VM is refused', async () => {
  assert.equal(smbiosUuid({ smbios1: `uuid=${UUID.toUpperCase()},manufacturer=QEMU` }), UUID);
  assert.equal(smbiosUuid({}), null);
  const guest = await locateSelf(ctx, userId);
  assert.deepEqual({ vmid: guest?.vmid, node: guest?.node }, { vmid: 9001, node: 'pve' });
  // Straight at the provider, as the job and the rollback command reach it: another VM is refused for every change.
  const { executor } = await ctx.executors.forZone(pve.zoneId);
  const { refFor } = await import('../services/targets');
  for (const action of ['self.snapshot', 'self.note', 'self.rollback', 'self.check', 'self.delete']) {
    await assert.rejects(executor.maintenance(refFor(pve), action, { uuid: UUID, node: 'pve', vmid: 9002, name: 'liminal_self_000000000000', description: 'x' }), /is not the machine this app runs on/, action);
  }
  assert.equal(ctx.world.calls.filter((c) => c.startsWith('hv:createSnapshot:9002') || c.startsWith('hv:rollbackAndStart:9002')).length, 0);
  // A bad value never reaches Proxmox.
  await assert.rejects(selfAction({} as never, 'self.rollback', { uuid: 'not-a-uuid' }), /a bad uuid/);
  await assert.rejects(executor.maintenance(refFor(pve), 'self.snapshot', { uuid: UUID, node: 'pve', vmid: 9001, name: 'my-own-name' }), /a bad name/);
});

test('nothing is fetched or installed before the address is confirmed, and only a verified tag of it', async () => {
  await assert.rejects(requestCheck(ctx, userId), /Confirm the address first/);
  await assert.rejects(confirmRemote(ctx, userId, 'https://example.invalid/other.git'), /Only the address this installation was cloned from/);
  await confirmRemote(ctx, userId, ORIGIN);
  await requestCheck(ctx, userId);
  assert.equal(fs.readFileSync(path.join(inbox(), 'check.request'), 'utf8'), `remote=${ORIGIN}\n`);
  fs.rmSync(path.join(inbox(), 'check.request'));
  answer('tags.json', { checkedAt: new Date().toISOString(), error: null, origin: ORIGIN, current: { commit: FROM, version: '0.1.0' }, signers: false, tags: [
    { tag: 'v0.1.1', commit: TO, date: '2026-11-27T09:00:00+01:00', signature: 'not-configured', offered: true, newer: true, descendant: true },
    { tag: 'v0.0.9', commit: 'c'.repeat(40), date: '2026-11-01T09:00:00+01:00', signature: 'not-configured', offered: false, newer: false, descendant: false },
  ] });
  await assert.rejects(startSelfUpdate(ctx, userId, { tag: 'v0.0.9', commit: 'c'.repeat(40) }), /not offered/);
  await assert.rejects(startSelfUpdate(ctx, userId, { tag: 'v0.1.1', commit: 'd'.repeat(40) }), /not offered/, 'the commit must be the one the machine verified');
  await assert.rejects(startSelfUpdate(ctx, userId, { tag: 'v0.1.1; rm -rf /', commit: TO }), /A tag like v1.2.3/);
  const view = await selfUpdateView(ctx);
  assert.equal(view.unsupported, null);
  assert.deepEqual(view.tags?.tags.filter((t) => t.offered).map((t) => t.tag), ['v0.1.1']);
});

async function drainUntil(id: string, pred: (j: typeof jobs.$inferSelect) => boolean) {
  for (let i = 0; i < 40; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
    if (pred(j)) return j;
    ctx.clock.advance(20_000);
  }
  throw new Error('the job did not get there');
}

test('a good update: its own snapshot, the hand-over, and done once the new version runs and checks out', async () => {
  const job = await startSelfUpdate(ctx, userId, { tag: 'v0.1.1', commit: TO });
  const waiting = await drainUntil(job.id, (j) => !!(j.memo as Record<string, unknown>).requestedAt);
  const memo = waiting.memo as Record<string, unknown>;
  assert.match(String(memo.selfSnapshot), /^liminal_self_[0-9a-f]{12}$/);
  // The job page joins the plan's health list (found on the lab: a string crashed the page).
  assert.ok(Array.isArray((waiting.plan as Record<string, unknown>).health), 'the plan\'s health is a list');
  assert.ok(ctx.world.calls.includes(`hv:createSnapshot:9001:${String(memo.selfSnapshot)}`), 'a snapshot of its own VM');
  const req = fs.readFileSync(path.join(inbox(), 'update.request'), 'utf8');
  assert.match(req, new RegExp(`^remote=${ORIGIN.replace(/\//g, '\\/')}\ntag=v0.1.1\ncommit=${TO}\njob=${job.id}\nsnapshot=${String(memo.selfSnapshot)}\nhypervisor=${pve.id}\nnode=pve\nvmid=9001\n$`));
  // The updater installs it and its check from outside passes; the new version runs and has gone round.
  answer('status.json', { at: new Date().toISOString(), state: 'updated', job: job.id, tag: 'v0.1.1', to: TO });
  ctx.cfg.build.commit = TO;
  beat();
  const done = await drainUntil(job.id, (j) => ['succeeded', 'failed', 'rolled_back', 'stopped'].includes(j.status));
  assert.equal(done.status, 'succeeded', String(done.summary ?? done.error));
  assert.equal(done.summary, 'Updated to v0.1.1; healthy');
  const [net] = await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, job.id));
  assert.equal(net.vmid, 9001);
  fs.rmSync(path.join(inbox(), 'update.request'));
});

test('a failed update: the VM comes back from its snapshot, and the old version ends the job rolled back, with the reason', async () => {
  ctx.cfg.build.commit = FROM;
  answer('identity.json', { writtenAt: new Date().toISOString(), productUuid: UUID, origin: ORIGIN, commit: FROM, branch: 'main', version: '0.1.0', ips: [] });
  answer('status.json', { at: new Date().toISOString(), state: 'idle' });
  const job = await startSelfUpdate(ctx, userId, { tag: 'v0.1.1', commit: TO });
  const waiting = await drainUntil(job.id, (j) => !!(j.memo as Record<string, unknown>).requestedAt);
  const snapshot = String((waiting.memo as Record<string, unknown>).selfSnapshot);
  // The updater: the new version failed its check, so the previous version's command asks Proxmox to roll back.
  const code = await selfRollbackWith(['--hypervisor', pve.id, '--node', 'pve', '--vmid', '9001', '--snapshot', snapshot, '--uuid', UUID, '--reason', 'v0.1.1 failed: the API does not answer']);
  assert.equal(code, 0);
  assert.deepEqual(ctx.world.selfRollbacks.at(-1), { vmid: 9001, name: snapshot });
  // What the VM holds after the rollback: the database as it was while the snapshot was taken.
  await ctx.db.update(jobs).set({ status: 'running', memo: { selfSnapshot: snapshot }, leaseOwner: null, leaseUntil: null }).where(eq(jobs.id, job.id));
  await ctx.db.update(jobSteps).set({ status: 'running', attempt: 1, finishedAt: null }).where(and(eq(jobSteps.jobId, job.id), eq(jobSteps.key, 'safety_net')));
  for (const key of ['hand_over', 'update', 'health', 'recheck']) await ctx.db.update(jobSteps).set({ status: 'pending', attempt: 0, finishedAt: null, error: null }).where(and(eq(jobSteps.jobId, job.id), eq(jobSteps.key, key)));
  await ctx.db.delete(safetyNets).where(eq(safetyNets.jobId, job.id));
  beat();
  const done = await drainUntil(job.id, (j) => ['succeeded', 'failed', 'rolled_back', 'stopped'].includes(j.status));
  assert.equal(done.status, 'rolled_back', String(done.summary ?? done.error));
  assert.equal(done.summary, 'Rolled back to 0.1.0: v0.1.1 failed: the API does not answer; healthy again');
  const steps = await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, job.id));
  assert.equal(steps.find((s) => s.key === 'update')!.status, 'skipped');
  const [net] = await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, job.id));
  assert.ok(net.expiresAt.getTime() - ctx.clock.now().getTime() > 6 * 86400_000, 'kept 7 days after trouble');
});

test('item 67 (the review): a VM rolled back to the job\'s snapshot by hand does not hand the update over again', async () => {
  ctx.cfg.build.commit = FROM;
  answer('identity.json', { writtenAt: new Date().toISOString(), productUuid: UUID, origin: ORIGIN, commit: FROM, branch: 'main', version: '0.1.0', ips: [] });
  answer('status.json', { at: new Date().toISOString(), state: 'idle' });
  const job = await startSelfUpdate(ctx, userId, { tag: 'v0.1.1', commit: TO });
  const waiting = await drainUntil(job.id, (j) => !!(j.memo as Record<string, unknown>).requestedAt);
  const snapshot = String((waiting.memo as Record<string, unknown>).selfSnapshot);
  fs.rmSync(path.join(inbox(), 'update.request')); // the updater took it
  // The owner rolled the VM back by hand (docs/known-limitations.md, item 2): the database as it was while the snapshot
  // was taken, and no reason written into the snapshot by the updater.
  await ctx.db.update(jobs).set({ status: 'running', memo: { selfSnapshot: snapshot }, leaseOwner: null, leaseUntil: null }).where(eq(jobs.id, job.id));
  await ctx.db.update(jobSteps).set({ status: 'running', attempt: 1, finishedAt: null }).where(and(eq(jobSteps.jobId, job.id), eq(jobSteps.key, 'safety_net')));
  for (const key of ['hand_over', 'update', 'health', 'recheck']) await ctx.db.update(jobSteps).set({ status: 'pending', attempt: 0, finishedAt: null, error: null }).where(and(eq(jobSteps.jobId, job.id), eq(jobSteps.key, key)));
  await ctx.db.delete(safetyNets).where(eq(safetyNets.jobId, job.id));
  beat();
  const done = await drainUntil(job.id, (j) => ['succeeded', 'failed', 'rolled_back', 'stopped'].includes(j.status));
  assert.equal(fs.existsSync(path.join(inbox(), 'update.request')), false, 'the version rolled back from is not asked for again');
  assert.equal(done.status, 'stopped', String(done.summary ?? done.error));
  assert.match(String(done.summary), /rolled back to it by hand/);
  const [net] = await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, job.id));
  assert.ok(net && net.expiresAt.getTime() - ctx.clock.now().getTime() > 6 * 86400_000, 'the snapshot is kept a week');
});

test('the rollback command refuses bad arguments and a VM that is not this machine', async () => {
  assert.equal(await selfRollbackWith(['--hypervisor', pve.id, '--node', 'pve', '--vmid', '9001', '--snapshot', 'nope', '--uuid', UUID]), 1);
  assert.equal(await selfRollbackWith(['--hypervisor', pve.id, '--node', 'pve', '--vmid', '9002', '--snapshot', 'liminal_self_000000000000', '--uuid', UUID, '--reason', 'x']), 1);
  assert.ok(!ctx.world.selfRollbacks.some((r) => r.vmid === 9002));
});

test('item 58: the update runs alone: refused while a job runs, nothing is made beside it, and one made before waits', async () => {
  ctx.cfg.build.commit = FROM;
  answer('identity.json', { writtenAt: new Date().toISOString(), productUuid: UUID, origin: ORIGIN, commit: FROM, branch: 'main', version: '0.1.0', ips: [] });
  answer('status.json', { at: new Date().toISOString(), state: 'idle' });
  answer('tags.json', { checkedAt: new Date().toISOString(), error: null, origin: ORIGIN, current: { commit: FROM, version: '0.1.0' }, signers: false, tags: [
    { tag: 'v0.1.1', commit: TO, date: '2026-11-27T09:00:00+01:00', signature: 'not-configured', offered: true, newer: true, descendant: true },
  ] });
  const web = await addFakeTarget(ctx, userId, 'linux', 'web-lab');
  // A patch job that has started and waits (for a reboot, say): the update is refused.
  const patch = await createJob(ctx, { type: 'patch', target: web, dryRun: true, trigger: 'manual', createdBy: userId });
  await ctx.db.update(jobs).set({ status: 'waiting', startedAt: ctx.clock.now(), runAfter: new Date(ctx.clock.now().getTime() + 3600_000) }).where(eq(jobs.id, patch.id));
  await assert.rejects(startSelfUpdate(ctx, userId, { tag: 'v0.1.1', commit: TO }), /1 job is running: update the app when it is done/);
  await ctx.db.update(jobs).set({ status: 'succeeded', finishedAt: ctx.clock.now(), runAfter: null }).where(eq(jobs.id, patch.id));
  // A job made before the update and not started yet, due in a minute.
  const earlier = await createJob(ctx, { type: 'patch', target: web, dryRun: true, trigger: 'manual', createdBy: userId, runAfter: new Date(ctx.clock.now().getTime() + 60_000) });
  const job = await startSelfUpdate(ctx, userId, { tag: 'v0.1.1', commit: TO });
  // Nothing new beside it, from any route (createJob is where every job is made).
  await assert.rejects(createJob(ctx, { type: 'patch', target: web, dryRun: true, trigger: 'manual', createdBy: userId }), (e: Error & { status?: number }) => e.status === 409 && e.message === EXCLUSIVE_BUSY);
  // The earlier job does not start while the update runs, though it is due.
  await drainUntil(job.id, (j) => !!(j.memo as Record<string, unknown>).requestedAt);
  ctx.clock.advance(2 * 60_000);
  await runner.drain();
  assert.ok(ctx.clock.now().getTime() > earlier.runAfter!.getTime(), 'it is due');
  const [held] = await ctx.db.select().from(jobs).where(eq(jobs.id, earlier.id));
  assert.deepEqual([held.status, held.startedAt], ['queued', null]);
  // The update finishes; then the earlier job runs.
  answer('status.json', { at: new Date().toISOString(), state: 'updated', job: job.id, tag: 'v0.1.1', to: TO });
  ctx.cfg.build.commit = TO;
  beat();
  const updated = await drainUntil(job.id, (j) => !['queued', 'running', 'waiting'].includes(j.status));
  assert.equal(updated.status, 'succeeded');
  // (Its own result does not matter here: web-lab has no guest in this test, so its preflight stops it.)
  const after = await drainUntil(earlier.id, (j) => !['queued', 'running', 'waiting'].includes(j.status));
  assert.ok(after.startedAt && after.startedAt.getTime() >= updated.finishedAt!.getTime(), 'it started after the update');
  fs.rmSync(path.join(inbox(), 'update.request'), { force: true });
  // The page names the newest self-update job (it named the last of the oldest fifty).
  assert.equal((await selfUpdateView(ctx)).lastJob?.id, job.id);
  ctx.cfg.build.commit = FROM;
});

test('item 58: before anyone looked for the VM, the page asks to look instead of saying there is none', async () => {
  await ctx.db.delete(settings).where(inArray(settings.key, ['state:selfUpdate.guest', 'state:selfUpdate.locateErrors']));
  assert.match(String((await selfUpdateView(ctx)).unsupported), /^Press Find it in Proxmox/);
  ctx.world.cluster.guests.find((g) => g.vmid === 9001)!.uuid = OTHER.replace('0001', '0002');
  assert.equal(await locateSelf(ctx, userId), null);
  assert.match(String((await selfUpdateView(ctx)).unsupported), /^No VM on a connected Proxmox node has this machine's SMBIOS UUID/);
  ctx.world.cluster.guests.find((g) => g.vmid === 9001)!.uuid = UUID;
  assert.equal((await locateSelf(ctx, userId))?.vmid, 9001);
});

test('without the updater, or with the database outside the VM, the app offers no automatic update and says why', async () => {
  const saved = ctx.cfg.databaseUrl;
  ctx.cfg.databaseUrl = 'postgres://liminal:x@192.0.2.10:5432/liminal';
  assert.match(String((await selfUpdateView(ctx)).unsupported), /database is not in this VM/);
  ctx.cfg.databaseUrl = saved;
  fs.rmSync(path.join(outbox(), 'identity.json'));
  assert.match(String((await selfUpdateView(ctx)).unsupported), /updater is not installed/);
});

/** The previous version's command, against the test's database and fake Proxmox (its own context is the app's). */
async function selfRollbackWith(argv: string[]): Promise<number> {
  return selfRollback(argv, { ctx });
}
