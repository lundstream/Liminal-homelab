// Item 18c: first-run guidance follows what exists; item 18a: the count of what
// has no ring (excluded items and the app's own containers do not count).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { inventoryItems, rings } from '../db/schema';
import { discoverAll } from './inventory';
import { collectAllStates } from './state';
import { setContainerExclusion, setContainerRings, setTargetRing } from './rings';
import { onboarding } from './onboarding';
import { createJob, JobRunner } from '../jobs/engine';
import { PATCH } from '../jobs/patch';
import type { TargetRow } from './targets';

let ctx: TestContext;
let userId: string;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
});
after(async () => ctx.close());

const ringId = async (name: string) => (await ctx.db.select().from(rings).where(eq(rings.name, name)))[0].id;

test('an empty install starts with adding a machine', async () => {
  const o = await onboarding(ctx);
  assert.equal(o.complete, false);
  assert.equal(o.next?.key, 'target');
  assert.deepEqual(o.noRing, { targets: 0, containers: 0, targetNames: [] });
});

let docker01: TargetRow;

test('after the first targets, the next steps are rings and a dry run', async () => {
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);
  await collectAllStates(ctx);

  let o = await onboarding(ctx);
  const done = Object.fromEntries(o.steps.map((s) => [s.key, s.done]));
  assert.deepEqual(done, { target: true, proxmox: true, link: true, rings: false, dry_run: false });
  assert.equal(o.next?.key, 'rings');
  // docker01 (Linux) and its four containers, minus the app's own container if any.
  assert.equal(o.noRing.targets, 1);
  assert.deepEqual(o.noRing.targetNames, ['docker01']);
  const containers = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.kind, 'container'));
  const countable = containers.filter((c) => !c.data.self && !c.vanishedAt);
  assert.equal(o.noRing.containers, countable.length);
  assert.ok(countable.length >= 2);

  // An excluded container no longer counts; a container with a ring neither.
  await setContainerExclusion(ctx, userId, countable[0].id, true, 'built locally, never pulled');
  await setContainerRings(ctx, userId, countable.slice(1).map((c) => c.id), await ringId('Test'));
  await setTargetRing(ctx, userId, docker01.id, await ringId('Standard'));
  o = await onboarding(ctx);
  assert.deepEqual(o.noRing, { targets: 0, containers: 0, targetNames: [] });
  assert.equal(o.next?.key, 'dry_run');
  assert.equal(o.dryRunCandidate?.id, docker01.id);
});

test('a successful dry run completes the guidance', async () => {
  const runner = new JobRunner(ctx, { pollScale: 0 });
  const job = await createJob(ctx, { type: PATCH, target: docker01, dryRun: true, trigger: 'manual', createdBy: userId });
  await runner.drain();
  const o = await onboarding(ctx);
  assert.equal(o.complete, true, JSON.stringify(o.steps.filter((s) => !s.done)));
  assert.equal(o.next, null);
  assert.equal(o.dryRunCandidate, null);
  void job;
});

test('a new container without a ring shows up in the count again', async () => {
  const host = ctx.world.host('docker01');
  const template = host.containers[0];
  host.containers.push({ ...template, name: 'grafana', image: 'grafana/grafana:11.2.0', compose: undefined, labels: {} });
  await discoverAll(ctx);
  const o = await onboarding(ctx);
  assert.equal(o.noRing.containers, 1);
  assert.equal(o.complete, false);
  assert.equal(o.next?.key, 'rings');
  const [g] = await ctx.db.select().from(inventoryItems).where(and(eq(inventoryItems.kind, 'container'), eq(inventoryItems.name, 'grafana')));
  assert.equal(g.ringId, null);
});
