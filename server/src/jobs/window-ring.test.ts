// Item 59a (D-220): a job runs in the window of the ring it was planned in, never in one looked up again later. The
// outside review of main 4d22fac said a container job approved "for the next window" used the Docker host's ring,
// and ran at once when the host had none. These tests failed on that code.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { inventoryItems, jobs, rings, users } from '../db/schema';
import { hashPassword } from '../auth/password';
import { discoverAll } from '../services/inventory';
import { collectAllStates } from '../services/state';
import { createRing, setContainerRings, setTargetRing } from '../services/rings';
import { getTargetRow, type TargetRow } from '../services/targets';
import { JobRunner } from './engine';
import { CONTAINER_UPDATE } from './container';
import { PATCH } from './patch';
import { approveJob, planPolicyJobs, WINDOW_RING } from './planner';
import { buildApp } from '../http/app';

let ctx: TestContext;
let userId: string;
let host: TargetRow;
let linux: TargetRow;
let runner: JobRunner;

// 22 and 29 November 2026 are Sundays, 25 November a Wednesday (local time, as the windows are).
const SUNDAY_NIGHT = new Date(2026, 10, 22, 2, 15);
const WEDNESDAY = new Date(2026, 10, 25, 10, 0);
const NEXT_SUNDAY = new Date(2026, 10, 29, 2, 0);

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  linux = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  host = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  ctx.clock.set(new Date(2026, 10, 21, 12, 0));
  await discoverAll(ctx);
  await collectAllStates(ctx);
  host = await getTargetRow(ctx, host.id);
  linux = await getTargetRow(ctx, linux.id);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => ctx.close());

const job = async (id: string) => (await ctx.db.select().from(jobs).where(eq(jobs.id, id)))[0];
const sundays = (name: string) => createRing(ctx, userId, { name, delayDays: 0, deadlineDays: 30, mode: 'approve', window: { days: [0], start: '02:00', durationMinutes: 120 } });

/** A container in an approve ring with a Sunday window gets its job planned in Sunday's window. */
async function plannedContainerJob(container: string, image: string, ringName: string) {
  ctx.world.registry.set(image, `sha256:${container}-newer`);
  ctx.clock.set(new Date(2026, 10, 21, 12, 0));
  await collectAllStates(ctx);
  const ring = await sundays(ringName);
  const [item] = await ctx.db.select().from(inventoryItems).where(and(eq(inventoryItems.kind, 'container'), eq(inventoryItems.name, container)));
  await setContainerRings(ctx, userId, [item.id], ring.id);
  // The host has a dry run behind it, so the ring's approval applies.
  await ctx.db.insert(jobs).values({ type: CONTAINER_UPDATE, status: 'succeeded', dryRun: true, targetId: host.id, subject: container, zoneId: host.zoneId, executor: 'core', trigger: 'manual' });
  ctx.clock.set(SUNDAY_NIGHT);
  const planned = await planPolicyJobs(ctx);
  const rows = await Promise.all(planned.filter((p) => p.targetId === host.id).map((p) => job(p.jobId)));
  const j = rows.find((r) => r.subject === container);
  assert.ok(j, `a job for ${container}`);
  assert.equal(j.status, 'awaiting_approval');
  assert.equal(j.params[WINDOW_RING], ring.id, 'the job keeps the ring it was planned in');
  return { j, ring };
}

test('a container in a Sunday ring on a host with no ring, approved on a Wednesday, waits for Sunday', async () => {
  assert.equal(host.ringId, null, 'the host is in no ring');
  const { j } = await plannedContainerJob('portainer', 'portainer/portainer-ce:2.21.4', 'Containers on Sundays');
  ctx.clock.set(WEDNESDAY);
  await approveJob(ctx, userId, j.id, false);
  const approved = await job(j.id);
  assert.equal(approved.status, 'queued');
  assert.deepEqual(approved.runAfter, NEXT_SUNDAY, 'the next Sunday window, not now');
  assert.deepEqual(approved.notAfter, new Date(2026, 10, 29, 4, 0));
  await runner.drain();
  const still = await job(j.id);
  assert.equal(still.status, 'queued', 'nothing ran on Wednesday');
  assert.equal(still.startedAt, null);
});

test('a Docker host never has a ring of its own, so the host\'s ring could never be the right one', async () => {
  const any = await sundays('Not for hosts');
  await assert.rejects(setTargetRing(ctx, userId, host.id, any.id), /Docker host has no ring of its own/);
});

test('a machine taken out of its ring before the approval still waits for the window it was planned in', async () => {
  const ring = await sundays('Linux on Sundays');
  await setTargetRing(ctx, userId, linux.id, ring.id);
  ctx.world.host('docker01').updates = [{ name: 'libz', currentVersion: '1', newVersion: '2', security: true, severity: null }];
  ctx.clock.set(new Date(2026, 10, 21, 12, 0));
  await collectAllStates(ctx);
  await ctx.db.insert(jobs).values({ type: PATCH, status: 'succeeded', dryRun: true, targetId: linux.id, zoneId: linux.zoneId, executor: 'core', trigger: 'manual' });
  ctx.clock.set(SUNDAY_NIGHT);
  const p = (await planPolicyJobs(ctx)).find((x) => x.targetId === linux.id);
  assert.ok(p?.awaitingApproval);
  await setTargetRing(ctx, userId, linux.id, null);
  ctx.clock.set(WEDNESDAY);
  await approveJob(ctx, userId, p.jobId, false);
  assert.deepEqual((await job(p.jobId)).runAfter, NEXT_SUNDAY, 'not at once');
  await ctx.db.delete(jobs).where(eq(jobs.id, p.jobId));
});

test('"for the next window" is refused when the ring it was planned in is gone; "run now" still works', async () => {
  const ring = await sundays('Gone by Wednesday');
  await setTargetRing(ctx, userId, linux.id, ring.id);
  ctx.clock.set(SUNDAY_NIGHT);
  const p = (await planPolicyJobs(ctx)).find((x) => x.targetId === linux.id);
  assert.ok(p?.awaitingApproval);
  await setTargetRing(ctx, userId, linux.id, null);
  await ctx.db.delete(rings).where(eq(rings.id, ring.id));
  ctx.clock.set(WEDNESDAY);
  await assert.rejects(approveJob(ctx, userId, p.jobId, false), /ring this job was planned in has been deleted/);
  assert.equal((await job(p.jobId)).status, 'awaiting_approval', 'still waiting, nothing queued');
  await approveJob(ctx, userId, p.jobId, true);
  const now = await job(p.jobId);
  assert.equal(now.status, 'queued');
  assert.equal(now.runAfter, null);
  await ctx.db.delete(jobs).where(eq(jobs.id, p.jobId));
});

test('Patch in the next window on a machine in no ring is refused instead of running now', async () => {
  const app = await buildApp(ctx, { logger: false });
  try {
    await ctx.db.update(users).set({ passwordHash: await hashPassword('correct horse battery') }).where(eq(users.id, userId));
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-liminal': '1' }, payload: { username: 'owner', password: 'correct horse battery' } });
    assert.equal(res.statusCode, 200, res.body);
    const cookie = String(res.headers['set-cookie']).split(';')[0];
    assert.equal((await getTargetRow(ctx, linux.id)).ringId, null);
    const r = await app.inject({ method: 'POST', url: '/api/v1/jobs', headers: { cookie, 'x-liminal': '1' }, payload: { type: PATCH, targetIds: [linux.id], dryRun: false, when: 'window' } });
    assert.equal(r.statusCode, 400, r.body);
    assert.match(r.json().error ?? r.body, /no maintenance window/);
    assert.equal((await ctx.db.select().from(jobs).where(and(eq(jobs.targetId, linux.id), eq(jobs.status, 'queued')))).length, 0, 'no job was made');
  } finally {
    await app.close();
  }
});

test('a job that has not started is never claimed after its window closed', async () => {
  ctx.clock.set(WEDNESDAY);
  await ctx.db.delete(jobs); // only this job can be claimed
  const [j] = await ctx.db.insert(jobs).values({
    type: PATCH, status: 'queued', dryRun: true, targetId: linux.id, zoneId: linux.zoneId, executor: 'core', trigger: 'manual',
    notAfter: new Date(WEDNESDAY.getTime() - 60_000),
  }).returning();
  // The claim on its own, without the expiry pass that runs before it in a tick.
  const claimed = await (runner as unknown as { claim(): Promise<{ id: string } | null> }).claim();
  assert.equal(claimed, null, 'nothing to claim');
  assert.equal((await job(j.id)).startedAt, null);
  await ctx.db.delete(jobs).where(eq(jobs.id, j.id));
});
