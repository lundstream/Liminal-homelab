import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { inventoryItems, rings } from '../db/schema';
import { collectAllStates } from './state';
import { discoverAll } from './inventory';
import { createRing, evaluateAll, listRings, seedDefaultRings, setContainerRings, setTargetExclusion, setTargetRing, updateRing } from './rings';
import { createZone } from './zones';
import type { TargetRow } from './targets';

let ctx: TestContext;
let userId: string;
let docker01: TargetRow;
let pve: TargetRow;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  pve = await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);
  await collectAllStates(ctx);
});
after(async () => ctx.close());

const ringId = async (name: string) => (await ctx.db.select().from(rings).where(eq(rings.name, name)))[0].id;

test('default rings are seeded once', async () => {
  const all = await listRings(ctx);
  assert.deepEqual(all.map((r) => r.name), ['Test', 'Standard', 'Critical', 'Hypervisor']);
  await seedDefaultRings(ctx);
  assert.equal((await listRings(ctx)).length, 4);
});

test('without a ring nothing is due, whatever is pending', async () => {
  const s = (await evaluateAll(ctx)).find((x) => x.id === docker01.id)!;
  assert.equal(s.evaluation.status, 'no_ring');
  const containers = (await evaluateAll(ctx)).filter((x) => x.subjectType === 'container');
  assert.equal(containers.length, 4);
  assert.ok(containers.every((c) => c.evaluation.status === 'no_ring' && c.isNew));
});

test('a ring makes pending updates due after its delay', async () => {
  await setTargetRing(ctx, userId, docker01.id, await ringId('Standard'));
  let s = (await evaluateAll(ctx)).find((x) => x.id === docker01.id)!;
  assert.equal(s.evaluation.status, 'waiting');
  ctx.clock.advance(3 * 86400_000 + 1000);
  s = (await evaluateAll(ctx)).find((x) => x.id === docker01.id)!;
  assert.equal(s.evaluation.status, 'due');
  assert.equal(s.evaluation.due.length, 3);
});

test('a container ring also clears the new flag; the Docker host takes no ring', async () => {
  const items = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.kind, 'container'));
  const nginx = items.find((i) => i.name === 'nginx-proxy')!;
  await setContainerRings(ctx, userId, [nginx.id], await ringId('Test'));
  const s = (await evaluateAll(ctx)).find((x) => x.id === nginx.id)!;
  assert.equal(s.isNew, false);
  // First seen more than 3 days ago (the clock moved on): past the Test ring's deadline.
  assert.equal(s.evaluation.status, 'overdue');
  const host = (await ctx.db.query.targets.findMany()).find((t) => t.kind === 'docker')!;
  await assert.rejects(setTargetRing(ctx, userId, host.id, await ringId('Test')), /no ring of its own/);
});

test('excluding needs a reason and overrides the ring', async () => {
  await assert.rejects(setTargetExclusion(ctx, userId, docker01.id, true, ''), /written reason/);
  await setTargetExclusion(ctx, userId, docker01.id, true, 'Migrating to new hardware this week');
  assert.equal((await evaluateAll(ctx)).find((x) => x.id === docker01.id)!.evaluation.status, 'excluded');
  await setTargetExclusion(ctx, userId, docker01.id, false);
});

test('the Hypervisor ring asks for approval; mode is switchable', async () => {
  const hv = await ringId('Hypervisor');
  await setTargetRing(ctx, userId, pve.id, hv);
  assert.equal((await evaluateAll(ctx)).find((x) => x.id === pve.id)!.evaluation.approvalRequired, true);
  await updateRing(ctx, userId, hv, { mode: 'automatic' });
  assert.equal((await evaluateAll(ctx)).find((x) => x.id === pve.id)!.evaluation.approvalRequired, false);
  await updateRing(ctx, userId, hv, { mode: 'approve' });
});

test('ring validation and zone-limited rings', async () => {
  await assert.rejects(createRing(ctx, userId, { name: 'Bad', delayDays: 10, deadlineDays: 5, mode: 'automatic', window: { days: [], start: '02:00', durationMinutes: 60 } }), /deadline cannot come before/);
  await assert.rejects(createRing(ctx, userId, { name: 'Bad2', delayDays: 1, deadlineDays: 5, mode: 'automatic', window: { days: [], start: '2am', durationMinutes: 60 } }), /Invalid time/);
  const lab = await createZone(ctx, userId, { name: 'Lab' });
  const labRing = await createRing(ctx, userId, { name: 'Lab only', delayDays: 0, deadlineDays: 2, mode: 'automatic', window: { days: [], start: '01:00', durationMinutes: 60 }, zoneId: lab.id });
  await assert.rejects(setTargetRing(ctx, userId, docker01.id, labRing.id), /belongs to another zone/);
});
