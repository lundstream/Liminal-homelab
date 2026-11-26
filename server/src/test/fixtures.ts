// Builders for tests: a user, credentials, and targets that point at the fake
// world, trusted and connection-tested like a real setup.
import { eq } from 'drizzle-orm';
import { users } from '../db/schema';
import { createCredential } from '../services/credentials';
import { createTarget, testTarget, type TargetRow } from '../services/targets';
import { trustIdentity } from '../services/trust';
import { getTargetRow } from '../services/targets';
import type { TargetKind } from '../providers/types';
import type { TestContext } from './helpers';

export async function seedUser(ctx: TestContext): Promise<string> {
  const [u] = await ctx.db.insert(users).values({ username: 'owner', passwordHash: 'x' }).returning();
  return u.id;
}

const credCache = new WeakMap<TestContext, { key?: string; token?: string }>();

async function creds(ctx: TestContext, userId: string) {
  let c = credCache.get(ctx);
  if (!c) {
    c = {};
    credCache.set(ctx, c);
  }
  if (!c.key) c.key = (await createCredential(ctx, userId, { name: 'test key', kind: 'ssh_key', username: 'liminal', generate: true })).id;
  if (!c.token) c.token = (await createCredential(ctx, userId, { name: 'test token', kind: 'proxmox_token', username: 'liminal@pve!patch', tokenSecret: 'secret' })).id;
  return c as { key: string; token: string };
}

/** Adds a target at fake:<host>, trusts its identity and runs the connection test. */
export async function addFakeTarget(ctx: TestContext, userId: string, kind: TargetKind, host: string, name = host, opts: { inventoryOnly?: boolean } = {}): Promise<TargetRow> {
  const c = await creds(ctx, userId);
  const fake = ctx.world.host(host, kind);
  const { target: row } = await createTarget(ctx, userId, {
    name,
    kind,
    address: `fake:${host}`,
    port: 22,
    credentialId: kind === 'proxmox' ? c.token : c.key,
    sshCredentialId: kind === 'proxmox' && !opts.inventoryOnly ? c.key : undefined,
    settings: kind === 'proxmox' ? { apiPort: 8006 } : {},
  });
  if (kind === 'proxmox') await trustIdentity(ctx, userId, { kind: 'tls', host: `fake:${host}`, port: 8006, fingerprint: fake.tlsFingerprint });
  else await trustIdentity(ctx, userId, { kind: 'ssh', host: `fake:${host}`, port: 22, fingerprint: fake.hostKey });
  const result = await testTarget(ctx, userId, row.id);
  if (!result.ok && fake.reachable && fake.authOk) throw new Error(`fixture test failed: ${result.message}`);
  return getTargetRow(ctx, row.id);
}

export async function userExists(ctx: TestContext, id: string) {
  return (await ctx.db.select().from(users).where(eq(users.id, id))).length === 1;
}
