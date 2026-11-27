// Item 17: zones, the no-crossing rule, and the executor boundary.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { RecordingExecutor } from '../test/recording-executor';
import { auditLog, credentials, DEFAULT_ZONE_ID, targets, zones } from '../db/schema';
import { createZone, deleteZone, listZones, moveTarget } from '../services/zones';
import { createCredential, moveCredential } from '../services/credentials';
import { createTarget, getTargetRow, testTarget } from '../services/targets';
import { discoverTarget } from '../services/inventory';
import { trustIdentity } from '../services/trust';

let ctx: TestContext;
let userId: string;
const recorder = new RecordingExecutor('recorder');

before(async () => {
  ctx = await createTestContext({}, [recorder]);
  userId = await seedUser(ctx);
});
after(async () => ctx.close());

test('a new installation has exactly one zone, served by the core', async () => {
  const all = await listZones(ctx);
  assert.equal(all.length, 1);
  assert.equal(all[0].id, DEFAULT_ZONE_ID);
  assert.equal(all[0].executor, 'core');
  assert.equal(all[0].isDefault, true);
});

test('credentials never cross zones: refused when binding and blocked on use', async () => {
  const t1 = await createZone(ctx, userId, { name: 'T1 servers', tier: 'T1' });
  const keyDefault = await createCredential(ctx, userId, { name: 'default key', kind: 'ssh_key', username: 'liminal', generate: true });
  assert.equal(keyDefault.zoneId, DEFAULT_ZONE_ID);

  // Binding a default-zone key to a T1 target is refused.
  await assert.rejects(
    createTarget(ctx, userId, { name: 'web-t1', kind: 'linux', address: 'fake:web-t1', zoneId: t1.id, credentialId: keyDefault.id }),
    /never cross zones/,
  );

  // Even if the binding is forced into the database, the use is blocked.
  const keyT1 = await createCredential(ctx, userId, { name: 't1 key', kind: 'ssh_key', username: 'liminal', zoneId: t1.id, generate: true });
  const { target } = await createTarget(ctx, userId, { name: 'web-t1', kind: 'linux', address: 'fake:web-t1', zoneId: t1.id, credentialId: keyT1.id });
  await ctx.db.update(targets).set({ credentialId: keyDefault.id }).where(eq(targets.id, target.id));
  await trustIdentity(ctx, userId, { kind: 'ssh', host: 'fake:web-t1', port: 22, fingerprint: ctx.world.host('web-t1').hostKey });
  const res = await testTarget(ctx, userId, target.id);
  assert.equal(res.ok, false);
  assert.match(res.message, /never cross zones/);
  const blocked = await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'zone.violation_blocked'));
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].zoneId, t1.id);
  // No provider was reached.
  assert.equal(ctx.world.calls.some((c) => c.includes('web-t1')), false);
});

test('moving a target to another zone breaks its bindings and needs a new test', async () => {
  const t = await addFakeTarget(ctx, userId, 'linux', 'mover');
  assert.ok(t.lastOkAt);
  const lab = await createZone(ctx, userId, { name: 'Lab' });
  const moved = await moveTarget(ctx, userId, t.id, { zoneId: lab.id });
  assert.equal(moved.zoneId, lab.id);
  assert.equal(moved.credentialId, null);
  assert.equal(moved.status, 'unknown');
  assert.equal(moved.lastOkAt, null);
  const res = await testTarget(ctx, userId, t.id);
  assert.equal(res.ok, false);
  assert.match(res.message, /no credential/);
  const [a] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.action, 'target.move_zone'), eq(auditLog.subjectId, t.id)));
  assert.equal(a.zoneId, lab.id);
  assert.equal(a.userId, userId);
});

test('moving a credential unbinds every target that used it', async () => {
  const shared = await createCredential(ctx, userId, { name: 'shared', kind: 'ssh_key', username: 'liminal', generate: true });
  const { target: a } = await createTarget(ctx, userId, { name: 'a', kind: 'linux', address: 'fake:a', credentialId: shared.id });
  const { target: b } = await createTarget(ctx, userId, { name: 'b', kind: 'linux', address: 'fake:b', credentialId: shared.id });
  const other = await createZone(ctx, userId, { name: 'Other' });
  await moveCredential(ctx, userId, shared.id, other.id);
  for (const id of [a.id, b.id]) {
    const row = await getTargetRow(ctx, id);
    assert.equal(row.credentialId, null);
    assert.match(String(row.statusMessage), /moved to another zone/);
  }
});

test('a zone with content or the default zone cannot be deleted', async () => {
  await assert.rejects(deleteZone(ctx, userId, DEFAULT_ZONE_ID), /default zone/);
  const lab = (await listZones(ctx)).find((z) => z.name === 'Lab')!;
  assert.equal(lab.targets, 1, 'the moved target is counted in its new zone');
  await assert.rejects(deleteZone(ctx, userId, lab.id), /Move or delete/);
  const empty = await createZone(ctx, userId, { name: 'Empty' });
  await deleteZone(ctx, userId, empty.id);
});

test('per-target keys: a new key for each target, in its zone', async () => {
  const one = await createTarget(ctx, userId, { name: 'k1', kind: 'linux', address: 'fake:k1', newKey: { username: 'liminal' } });
  const two = await createTarget(ctx, userId, { name: 'k2', kind: 'linux', address: 'fake:k2', newKey: { username: 'liminal' } });
  assert.ok(one.generatedKey && two.generatedKey);
  assert.notEqual(one.generatedKey.id, two.generatedKey.id);
  assert.notEqual(one.generatedKey.publicInfo.fingerprint, two.generatedKey.publicInfo.fingerprint);
  assert.equal(one.target.credentialId, one.generatedKey.id);
  assert.equal(one.generatedKey.name, 'k1 key');
});

test('every target operation goes through the zone executor, with references only', async () => {
  const remote = await createZone(ctx, userId, { name: 'Remote' });
  await ctx.db.update(zones).set({ executor: 'recorder' }).where(eq(zones.id, remote.id));

  // The recorder generates the key and keeps the private half.
  const cred = await createCredential(ctx, userId, { name: 'remote key', kind: 'ssh_key', username: 'liminal', zoneId: remote.id, generate: true });
  assert.equal(cred.secretHolder, 'recorder');
  const [stored] = await ctx.db.select().from(credentials).where(eq(credentials.id, cred.id));
  assert.equal(stored.secret, null);

  const { target } = await createTarget(ctx, userId, { name: 'docker-remote', kind: 'docker', address: 'fake:docker-remote', zoneId: remote.id, credentialId: cred.id });
  const callsBefore = ctx.world.calls.length;
  const res = await testTarget(ctx, userId, target.id);
  assert.equal(res.ok, true);
  assert.equal(res.message, 'answered by recorder');
  const summary = await discoverTarget(ctx, await getTargetRow(ctx, target.id));
  assert.deepEqual(summary.added, ['from-recorder']);

  assert.deepEqual(recorder.calls.map((c) => c.method), ['generateSshKey', 'testConnection', 'discover']);
  assert.equal(ctx.world.calls.length, callsBefore, 'the core providers were never reached');
  const passed = JSON.stringify(recorder.calls);
  assert.equal(/PRIVATE KEY|secret/i.test(passed), false, 'no secret material crosses the executor interface');
  assert.equal(recorder.calls[1].ref?.zoneId, remote.id);

  const [a] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.action, 'target.test'), eq(auditLog.subjectId, target.id)));
  assert.equal(a.executor, 'recorder');
  assert.equal(a.zoneId, remote.id);
});

test('a zone whose executor is not available fails clearly', async () => {
  const away = await createZone(ctx, userId, { name: 'Away' });
  await ctx.db.update(zones).set({ executor: 'relay-1' }).where(eq(zones.id, away.id));
  const cred = await createCredential(ctx, userId, { name: 'away token', kind: 'proxmox_token', username: 'liminal@pve!x', tokenSecret: 's', zoneId: away.id });
  const { target } = await createTarget(ctx, userId, { name: 'pve-away', kind: 'proxmox', address: 'fake:pve-away', zoneId: away.id, credentialId: cred.id });
  const res = await testTarget(ctx, userId, target.id);
  assert.equal(res.ok, false);
  assert.match(res.message, /executor "relay-1", which is not available/);
});

// ---------------------------------------------------------------------------
// Static boundary: only executors reach providers, transports and secrets.
// ---------------------------------------------------------------------------
test('nothing outside the executors imports providers, transports or decrypted credentials', () => {
  const src = path.resolve(import.meta.dirname, '..');
  const allowedDirs = ['executors', 'providers', 'transport', 'test'];
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) {
        const rel = path.relative(src, p).replace(/\\/g, '/');
        if (allowedDirs.includes(rel.split('/')[0])) continue;
        // index.ts is the composition root: it builds the core executor from the providers.
        if (rel === 'index.ts') continue;
        // Item 56: the previous version's rollback command builds the core executor the same way.
        if (rel === 'self-rollback.ts') continue;
        const text = fs.readFileSync(p, 'utf8');
        const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
        // demo/ is the demo's composition root (item 44): the fake world and the registry, never a
        // real provider or a transport (D-206).
        if (rel.startsWith('demo/')) {
          for (const imp of imports) {
            if (/\/transport\//.test(imp) || /\/providers\/(linux|windows|docker|proxmox|common|.*inventory)/.test(imp)) offenders.push(`${rel} imports ${imp}`);
          }
          continue;
        }
        for (const imp of imports) {
          // Shared contract types (providers/types) and pure helpers are fine.
          if (/\/transport\//.test(imp)) offenders.push(`${rel} imports ${imp}`);
          if (/\/providers\/(registry|linux|windows|docker|proxmox|fake\/|common|.*inventory)/.test(imp)) offenders.push(`${rel} imports ${imp}`);
        }
        if (/credentialForUse/.test(text) && rel !== 'services/credentials.ts') offenders.push(`${rel} uses credentialForUse`);
      }
    }
  };
  walk(src);
  assert.deepEqual(offenders, []);
});
