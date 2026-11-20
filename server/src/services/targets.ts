import { eq, and } from 'drizzle-orm';
import type { AppContext } from '../context';
import { credentials, targets, trustedIdentities, type TargetStatus } from '../db/schema';
import type { Access, ConnectionTest, KnownIdentities, TargetInfo, TargetKind, TargetSettings } from '../providers/types';
import { TARGET_KINDS } from '../providers/types';
import { idKey } from '../providers/common';
import { loadCredential } from './credentials';
import { audit } from '../lib/audit';
import { badRequest, conflict, notFound } from '../http/errors';

export type TargetRow = typeof targets.$inferSelect;

export interface TargetInput {
  name: string;
  kind: TargetKind;
  address: string;
  port?: number;
  credentialId: string;
  sshCredentialId?: string | null;
  settings?: TargetSettings;
}

const HOST_RE = /^(fake:[a-z0-9._-]+|[A-Za-z0-9.-]+|\[?[0-9a-fA-F:]+\]?)$/;

export function toTargetInfo(row: TargetRow): TargetInfo {
  return { id: row.id, name: row.name, kind: row.kind, address: row.address, port: row.port, settings: row.settings ?? {} };
}

export async function loadKnown(ctx: AppContext): Promise<KnownIdentities> {
  const rows = await ctx.db.select().from(trustedIdentities);
  const known: KnownIdentities = { ssh: {}, tls: {} };
  for (const r of rows) known[r.kind][idKey(r.host, r.port)] = r.fingerprint;
  return known;
}

export async function getTargetRow(ctx: AppContext, id: string): Promise<TargetRow> {
  const [row] = await ctx.db.select().from(targets).where(eq(targets.id, id));
  if (!row) throw notFound('Target not found');
  return row;
}

/** Builds everything a provider needs to reach a target. Core-only. */
export async function loadAccess(ctx: AppContext, row: TargetRow, extra: Partial<Access> = {}): Promise<Access> {
  return {
    target: toTargetInfo(row),
    credential: await loadCredential(ctx, row.credentialId),
    sshCredential: row.sshCredentialId ? await loadCredential(ctx, row.sshCredentialId) : undefined,
    known: await loadKnown(ctx),
    ...extra,
  };
}

async function validate(ctx: AppContext, input: Partial<TargetInput>, kind: TargetKind) {
  if (input.name !== undefined && !input.name.trim()) throw badRequest('Name is required');
  if (input.address !== undefined) {
    const a = input.address.trim();
    if (!HOST_RE.test(a)) throw badRequest('Address must be a host name or IP address');
    if (a.startsWith('fake:') && !ctx.cfg.devFakes) throw badRequest('Fake targets are only available in development');
  }
  if (input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)) throw badRequest('Port must be 1-65535');
  const checkCred = async (id: string | null | undefined, expected: 'ssh_key' | 'proxmox_token', label: string) => {
    if (!id) return;
    const [c] = await ctx.db.select({ kind: credentials.kind }).from(credentials).where(eq(credentials.id, id));
    if (!c) throw badRequest(`${label} not found`);
    if (c.kind !== expected) throw badRequest(`${label} must be ${expected === 'ssh_key' ? 'an SSH key' : 'a Proxmox API token'}`);
  };
  await checkCred(input.credentialId, kind === 'proxmox' ? 'proxmox_token' : 'ssh_key', 'Credential');
  if (kind === 'proxmox') await checkCred(input.sshCredentialId, 'ssh_key', 'SSH key');
  else if (input.sshCredentialId) throw badRequest('Only Proxmox targets take a separate SSH key');
}

export async function createTarget(ctx: AppContext, userId: string, input: TargetInput): Promise<TargetRow> {
  if (!TARGET_KINDS.includes(input.kind)) throw badRequest('Unknown target kind');
  await validate(ctx, input, input.kind);
  if (!input.credentialId) throw badRequest('Credential is required');
  try {
    const [row] = await ctx.db.insert(targets).values({
      name: input.name.trim(),
      kind: input.kind,
      address: input.address.trim(),
      port: input.port ?? 22,
      credentialId: input.credentialId,
      sshCredentialId: input.sshCredentialId ?? null,
      settings: input.settings ?? {},
      createdBy: userId,
    }).returning();
    await audit(ctx, { userId, action: 'target.create', subjectType: 'target', subjectId: row.id, details: { name: row.name, kind: row.kind, address: row.address } });
    return row;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict(`A target named "${input.name}" already exists`);
    throw err;
  }
}

export async function updateTarget(ctx: AppContext, userId: string, id: string, patch: Partial<TargetInput>): Promise<TargetRow> {
  const row = await getTargetRow(ctx, id);
  await validate(ctx, patch, row.kind);
  const set: Partial<typeof targets.$inferInsert> = { updatedAt: ctx.clock.now() };
  if (patch.name !== undefined) set.name = patch.name.trim();
  if (patch.address !== undefined) set.address = patch.address.trim();
  if (patch.port !== undefined) set.port = patch.port;
  if (patch.credentialId !== undefined) set.credentialId = patch.credentialId;
  if (patch.sshCredentialId !== undefined) set.sshCredentialId = patch.sshCredentialId;
  if (patch.settings !== undefined) set.settings = { ...row.settings, ...patch.settings };
  // A changed address or credential invalidates the last test.
  if (patch.address !== undefined || patch.credentialId !== undefined || patch.port !== undefined) {
    set.status = 'unknown';
    set.statusMessage = 'Changed since the last connection test';
  }
  const [updated] = await ctx.db.update(targets).set(set).where(eq(targets.id, id)).returning();
  await audit(ctx, { userId, action: 'target.update', subjectType: 'target', subjectId: id, details: { fields: Object.keys(patch) } });
  return updated;
}

export async function deleteTarget(ctx: AppContext, userId: string, id: string) {
  const row = await getTargetRow(ctx, id);
  await ctx.db.delete(targets).where(eq(targets.id, id));
  await audit(ctx, { userId, action: 'target.delete', subjectType: 'target', subjectId: id, details: { name: row.name } });
}

export function statusFromTest(t: ConnectionTest): TargetStatus {
  if (t.ok) return t.checks.some((c) => c.warning && !c.ok) ? 'warning' : 'ok';
  if (t.needsTrust) return 'untrusted';
  if (t.stage === 'tcp' || t.stage === 'dns' || t.stage === 'timeout') return 'unreachable';
  if (t.stage === 'auth') return 'auth_failed';
  return 'error';
}

/** Runs the provider's connection test and records the outcome on the target. */
export async function testTarget(ctx: AppContext, userId: string | null, id: string): Promise<ConnectionTest> {
  const row = await getTargetRow(ctx, id);
  let result: ConnectionTest;
  try {
    const access = await loadAccess(ctx, row);
    result = await ctx.providers.get(row).testConnection(access);
  } catch (err) {
    result = { ok: false, stage: 'error', message: (err as Error).message, checks: [], facts: {} };
  }
  const now = ctx.clock.now();
  await ctx.db.update(targets).set({
    status: statusFromTest(result),
    statusMessage: result.message,
    lastCheckedAt: now,
    ...(result.ok ? { lastOkAt: now, facts: result.facts } : {}),
  }).where(eq(targets.id, id));
  await audit(ctx, { userId, action: 'target.test', subjectType: 'target', subjectId: id, details: { ok: result.ok, stage: result.stage ?? null } });
  return result;
}

export async function trustIdentity(
  ctx: AppContext,
  userId: string,
  input: { kind: 'ssh' | 'tls'; host: string; port: number; fingerprint: string },
) {
  const host = input.host.trim().toLowerCase();
  const [existing] = await ctx.db.select().from(trustedIdentities)
    .where(and(eq(trustedIdentities.kind, input.kind), eq(trustedIdentities.host, host), eq(trustedIdentities.port, input.port)));
  if (existing) {
    await ctx.db.update(trustedIdentities)
      .set({ fingerprint: input.fingerprint, trustedBy: userId, trustedAt: ctx.clock.now() })
      .where(eq(trustedIdentities.id, existing.id));
  } else {
    await ctx.db.insert(trustedIdentities).values({ kind: input.kind, host, port: input.port, fingerprint: input.fingerprint, trustedBy: userId });
  }
  await audit(ctx, {
    userId,
    action: existing ? 'trust.replace' : 'trust.add',
    subjectType: 'identity',
    subjectId: `${input.kind}:${host}:${input.port}`,
    details: { fingerprint: input.fingerprint, previous: existing?.fingerprint ?? null },
  });
}
