import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { acknowledgeItem, discoverAll, discoverTarget, inventoryTree } from './inventory';
import { inventoryItems, targets } from '../db/schema';
import { createScheduler } from './scheduler';
import { periodicTasks } from '../background';
import { getTargetRow } from './targets';

let ctx: TestContext;
let userId: string;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  await addFakeTarget(ctx, userId, 'linux', 'docker01', 'docker01');
  await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await addFakeTarget(ctx, userId, 'windows', 'dc01');
  await addFakeTarget(ctx, userId, 'linux', 'nas', 'nas (bare metal)');
});
after(async () => ctx.close());

test('discovery builds one tree: node, guest, targets, containers', async () => {
  const results = await discoverAll(ctx);
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  const tree = await inventoryTree(ctx);
  assert.equal(tree.hypervisors.length, 1);
  const node = tree.hypervisors[0].nodes[0];
  assert.equal(node.item.name, 'pve');
  assert.deepEqual(node.guests.map((g) => g.item.name), ['pbs', 'docker01', 'dc01', 'app01', 'liminal', 'debian-template']);

  const docker = node.guests.find((g) => g.item.name === 'docker01')!;
  assert.deepEqual(docker.targets.map((t) => t.target.kind).sort(), ['docker', 'linux']);
  const containers = docker.targets.find((t) => t.target.kind === 'docker')!.containers;
  assert.deepEqual(containers.map((c) => c.name).sort(), ['homeassistant', 'nginx-proxy', 'portainer', 'uptime-kuma']);
  const nginx = containers.find((c) => c.name === 'nginx-proxy')!;
  assert.equal(nginx.data.image, 'nginx:1.27');
  assert.equal(nginx.data.tag, '1.27');
  assert.match(String(nginx.data.digest), /^sha256:/);
  assert.equal((nginx.data.compose as { project: string }).project, 'proxy');

  assert.equal(node.guests.find((g) => g.item.name === 'dc01')!.targets[0].target.kind, 'windows');
  // The bare-metal NAS matches no guest and is listed on its own.
  assert.deepEqual(tree.standalone.map((s) => s.target.name), ['nas (bare metal)']);
  assert.equal(tree.standalone[0].match.reason, 'none');
});

test('everything new is flagged until acknowledged', async () => {
  const tree = await inventoryTree(ctx);
  const total = (await ctx.db.select().from(inventoryItems)).length;
  assert.equal(tree.counts.new, total);
  const [pbs] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.name, 'pbs'));
  await acknowledgeItem(ctx, userId, pbs.id);
  assert.equal((await inventoryTree(ctx)).counts.new, total - 1);
});

test('vanished items are flagged, not deleted; returning ones are noticed', async () => {
  const pve = (await ctx.db.select().from(targets).where(eq(targets.kind, 'proxmox')))[0];
  const app01 = ctx.world.cluster.guests.find((g) => g.name === 'app01')!;
  ctx.world.cluster.guests = ctx.world.cluster.guests.filter((g) => g !== app01);
  const s1 = await discoverTarget(ctx, pve);
  assert.deepEqual(s1.vanished, ['app01']);
  const [row] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.name, 'app01'));
  assert.ok(row.vanishedAt);
  assert.equal((await inventoryTree(ctx)).counts.vanished, 1);

  ctx.world.cluster.guests.push(app01);
  const s2 = await discoverTarget(ctx, pve);
  assert.deepEqual(s2.returned, ['app01']);
});

test('a failed discovery never marks items vanished', async () => {
  const pve = (await ctx.db.select().from(targets).where(eq(targets.kind, 'proxmox')))[0];
  ctx.world.host('pve').reachable = false;
  const s = await discoverTarget(ctx, pve);
  assert.equal(s.ok, false);
  assert.equal((await inventoryTree(ctx)).counts.vanished, 0);
  assert.match(String((await getTargetRow(ctx, pve.id)).lastDiscoveryError), /refused/);
  ctx.world.host('pve').reachable = true;
});

test('the scheduler rediscovers when the interval has passed', async () => {
  const sched = createScheduler(ctx, periodicTasks(), { tickMs: 0 });
  const before = ctx.world.calls.filter((c) => c === 'proxmox:discover:pve').length;
  await sched.tick();
  await sched.stop();
  assert.equal(ctx.world.calls.filter((c) => c === 'proxmox:discover:pve').length, before + 1);

  const again = createScheduler(ctx, periodicTasks(), { tickMs: 0 });
  await again.tick(); // not due yet
  await again.stop();
  assert.equal(ctx.world.calls.filter((c) => c === 'proxmox:discover:pve').length, before + 1);

  ctx.clock.advance(61 * 60_000);
  const later = createScheduler(ctx, periodicTasks(), { tickMs: 0 });
  await later.tick();
  await later.stop();
  assert.equal(ctx.world.calls.filter((c) => c === 'proxmox:discover:pve').length, before + 2);
});
