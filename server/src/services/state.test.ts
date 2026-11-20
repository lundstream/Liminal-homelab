import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, isNull } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { pendingUpdates, targetStates } from '../db/schema';
import { collectAllStates, collectTargetState, stateSummaries } from './state';
import type { TargetRow } from './targets';

let ctx: TestContext;
let userId: string;
let docker01: TargetRow;
let containers: TargetRow;
let dc01: TargetRow;
let pve: TargetRow;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  pve = await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  containers = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  dc01 = await addFakeTarget(ctx, userId, 'windows', 'dc01');
});
after(async () => ctx.close());

const open = (targetId: string) =>
  ctx.db.select().from(pendingUpdates).where(and(eq(pendingUpdates.targetId, targetId), isNull(pendingUpdates.resolvedAt)));

test('collecting state records pending updates with their first-seen date', async () => {
  const results = await collectAllStates(ctx);
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  const rows = await open(docker01.id);
  assert.deepEqual(rows.map((r) => r.name).sort(), ['docker-ce', 'libc6', 'openssh-server']);
  assert.equal(rows.filter((r) => r.security).length, 2);
  assert.ok(rows.every((r) => r.firstSeenAt.getTime() === ctx.clock.now().getTime()));

  const summary = (await stateSummaries(ctx)).find((s) => s.targetId === docker01.id)!;
  assert.equal(summary.pending, 3);
  assert.equal(summary.security, 2);
  assert.equal(summary.state?.rebootRequired, true);
  assert.equal(summary.state?.os?.eol?.isEol, false);
});

test('container updates: newer registry digest per container, keyed by container', async () => {
  const rows = await open(containers.id);
  assert.deepEqual(rows.map((r) => r.subject).sort(), ['homeassistant', 'nginx-proxy']);
  const [st] = await ctx.db.select().from(targetStates).where(eq(targetStates.targetId, containers.id));
  const nginx = st.state?.containers?.find((c) => c.name === 'nginx-proxy');
  assert.equal(nginx?.updateAvailable, true);
  assert.notEqual(nginx?.registryDigest, nginx?.runningDigest);
  assert.equal(st.state?.containers?.find((c) => c.name === 'portainer')?.updateAvailable, false);
});

test('Windows and Proxmox states', async () => {
  const [w] = await ctx.db.select().from(targetStates).where(eq(targetStates.targetId, dc01.id));
  assert.equal(w.state?.packageManager, 'wua');
  assert.deepEqual((await open(dc01.id)).map((r) => r.name), ['KB5068861']);
  assert.deepEqual((await open(dc01.id))[0].data.cves, ['CVE-2026-20151', 'CVE-2026-20177']);
  const [p] = await ctx.db.select().from(targetStates).where(eq(targetStates.targetId, pve.id));
  assert.equal(p.state?.proxmox?.rootIsZfs, false);
  assert.equal(p.state?.proxmox?.pveMajor, 9);
});

test('a later collection keeps first-seen dates and resolves what was installed', async () => {
  const first = (await open(docker01.id)).find((r) => r.name === 'libc6')!;
  ctx.clock.advance(2 * 3600_000);
  ctx.world.host('docker01').updates = ctx.world.host('docker01').updates.filter((u) => u.name !== 'openssh-server');
  const r = await collectTargetState(ctx, docker01);
  assert.equal(r.resolved, 1);
  const again = (await open(docker01.id)).find((x) => x.name === 'libc6')!;
  assert.equal(again.firstSeenAt.getTime(), first.firstSeenAt.getTime());
  assert.ok(again.lastSeenAt > first.lastSeenAt);
  const [ssh] = await ctx.db.select().from(pendingUpdates).where(eq(pendingUpdates.name, 'openssh-server'));
  assert.ok(ssh.resolvedAt);
});

test('a newer version of the same package is a new pending update', async () => {
  const host = ctx.world.host('docker01');
  host.updates = host.updates.map((u) => (u.name === 'libc6' ? { ...u, newVersion: '2.41-12+deb13u2' } : u));
  await collectTargetState(ctx, docker01);
  const libc = (await open(docker01.id)).filter((x) => x.name === 'libc6');
  assert.equal(libc.length, 1);
  assert.equal(libc[0].newVersion, '2.41-12+deb13u2');
  assert.equal(libc[0].firstSeenAt.getTime(), ctx.clock.now().getTime());
});

test('a failed collection keeps the last state and resolves nothing', async () => {
  const before = (await open(docker01.id)).length;
  ctx.world.host('docker01').reachable = false;
  const r = await collectTargetState(ctx, docker01);
  assert.equal(r.ok, false);
  assert.equal((await open(docker01.id)).length, before);
  const [st] = await ctx.db.select().from(targetStates).where(eq(targetStates.targetId, docker01.id));
  assert.equal(st.ok, false);
  assert.ok(st.state, 'the last good state is kept');
  ctx.world.host('docker01').reachable = true;
});

test('package lists are refreshed at most every 6 hours', async () => {
  const refreshes = () => ctx.world.calls.filter((c) => c === 'linux:getState:docker01:refresh').length;
  const before = refreshes();
  ctx.clock.advance(60 * 60_000);
  await collectTargetState(ctx, docker01);
  assert.equal(refreshes(), before, 'refreshed recently, so not again');
  ctx.clock.advance(6 * 3600_000);
  await collectTargetState(ctx, docker01);
  assert.equal(refreshes(), before + 1);
});
