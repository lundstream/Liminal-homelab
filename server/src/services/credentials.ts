// The credential store. Every credential belongs to one zone and records which
// executor holds its secret. `credentialForUse` is the only function that
// returns secret material, and it is where the zone rule is enforced: a
// credential is never used against a target in another zone (decisions D-039).
import crypto from 'node:crypto';
import { and, eq, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { credentials, targets, zones, type CredentialKind, type CredentialPublicInfo } from '../db/schema';
import type { Credential } from '../providers/types';
import { parsePrivateKey } from '../lib/sshkeys';
import { audit } from '../lib/audit';
import { badRequest, conflict, notFound } from '../http/errors';
import { defaultZoneId } from './zones';
import { lockWithoutActiveJob, type Tx } from './targets';

export interface CredentialInput {
  name: string;
  kind: CredentialKind;
  username: string;
  zoneId?: string;
  /** ssh_key: paste a private key, or set generate. */
  privateKey?: string;
  passphrase?: string;
  generate?: boolean;
  /** proxmox_token: the token secret (UUID). */
  tokenSecret?: string;
}

export interface CredentialView {
  id: string;
  name: string;
  kind: CredentialKind;
  username: string;
  zoneId: string;
  secretHolder: string;
  publicInfo: CredentialPublicInfo;
  usedBy: number;
  createdAt: Date;
  updatedAt: Date;
}

type SecretPayload = { privateKey: string; passphrase?: string } | { secret: string };

const TOKEN_ID_RE = /^[^@\s!]+@[^!\s]+![A-Za-z0-9._-]+$/;
// SSH user names: Linux names, Windows names, DOMAIN\user or user@domain. No spaces or control characters.
const USER_RE = /^[^\s\x00-\x1f]{1,128}$/;

const sealContext = (id: string) => `credential:${id}`;

/** Thrown when something tries to use a credential outside its zone. */
export class ZoneViolation extends Error {}

interface BuiltSecret {
  secret: SecretPayload | null;
  holder: string;
  publicInfo: CredentialPublicInfo;
}

async function buildSecret(ctx: AppContext, zoneId: string, input: CredentialInput): Promise<BuiltSecret> {
  if (input.kind === 'ssh_key') {
    if (input.generate) {
      // The zone's executor generates the key and decides where the private half lives.
      const { executor } = await ctx.executors.forZone(zoneId);
      const key = await executor.generateSshKey(`liminal-${input.name.replace(/[^A-Za-z0-9._-]/g, '-')}`);
      return {
        secret: key.privateKey ? { privateKey: key.privateKey } : null,
        holder: key.holder,
        publicInfo: { keyType: key.keyType, publicKey: key.publicKey, fingerprint: key.fingerprint, generated: true },
      };
    }
    if (!input.privateKey?.trim()) throw badRequest('Paste a private key or choose to generate one');
    let info;
    try {
      info = parsePrivateKey(input.privateKey.trim() + '\n', input.passphrase || undefined);
    } catch (err) {
      throw badRequest((err as Error).message);
    }
    return {
      secret: { privateKey: input.privateKey.trim() + '\n', passphrase: input.passphrase || undefined },
      holder: 'core',
      publicInfo: { keyType: info.type, publicKey: info.publicKey, fingerprint: info.fingerprint, generated: false },
    };
  }
  if (input.kind === 'proxmox_token') {
    if (!input.tokenSecret?.trim()) throw badRequest('Enter the token secret');
    return { secret: { secret: input.tokenSecret.trim() }, holder: 'core', publicInfo: {} };
  }
  throw badRequest('Unknown credential kind');
}

function validateUsername(kind: CredentialKind, username: string) {
  if (kind === 'proxmox_token' && !TOKEN_ID_RE.test(username)) {
    throw badRequest('Token id must look like user@realm!tokenname, for example liminal@pve!patch');
  }
  if (kind === 'ssh_key' && !USER_RE.test(username)) throw badRequest('User name must not contain spaces');
}

async function zoneExists(ctx: AppContext, zoneId: string) {
  const [z] = await ctx.db.select({ id: zones.id }).from(zones).where(eq(zones.id, zoneId));
  if (!z) throw badRequest('Zone not found');
}

export async function listCredentials(ctx: AppContext): Promise<CredentialView[]> {
  return ctx.db
    .select({
      id: credentials.id, name: credentials.name, kind: credentials.kind, username: credentials.username,
      zoneId: credentials.zoneId, secretHolder: credentials.secretHolder,
      publicInfo: credentials.publicInfo, createdAt: credentials.createdAt, updatedAt: credentials.updatedAt,
      // Qualified by hand (D-045): unqualified columns would resolve to the subquery's table.
      usedBy: sql<number>`(select count(*)::int from "targets" t where t."credential_id" = "credentials"."id" or t."ssh_credential_id" = "credentials"."id")`,
    })
    .from(credentials)
    .orderBy(credentials.name);
}

async function view(ctx: AppContext, id: string): Promise<CredentialView> {
  const found = (await listCredentials(ctx)).find((c) => c.id === id);
  if (!found) throw notFound('Credential not found');
  return found;
}

export async function createCredential(ctx: AppContext, userId: string, input: CredentialInput): Promise<CredentialView> {
  const name = input.name?.trim();
  if (!name) throw badRequest('Name is required');
  validateUsername(input.kind, input.username?.trim() ?? '');
  const zoneId = input.zoneId ?? (await defaultZoneId(ctx));
  await zoneExists(ctx, zoneId);
  const built = await buildSecret(ctx, zoneId, input);
  const id = crypto.randomUUID();
  try {
    await ctx.db.insert(credentials).values({
      id,
      name,
      kind: input.kind,
      username: input.username.trim(),
      zoneId,
      secretHolder: built.holder,
      secret: built.secret ? ctx.box.sealJson(built.secret, sealContext(id)) : null,
      publicInfo: built.publicInfo,
      createdBy: userId,
      updatedBy: userId,
    });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict(`A credential named "${name}" already exists`);
    throw err;
  }
  await audit(ctx, { userId, action: 'credential.create', subjectType: 'credential', subjectId: id, zoneId, details: { name, kind: input.kind, generated: !!input.generate, holder: built.holder } });
  return view(ctx, id);
}

export async function updateCredential(ctx: AppContext, userId: string, id: string, patch: Partial<CredentialInput>): Promise<CredentialView> {
  const [row] = await ctx.db.select().from(credentials).where(eq(credentials.id, id));
  if (!row) throw notFound('Credential not found');
  if (patch.zoneId !== undefined && patch.zoneId !== row.zoneId) throw badRequest('Use "Move to zone" to change the zone');
  const set: Partial<typeof credentials.$inferInsert> = { updatedAt: ctx.clock.now(), updatedBy: userId };
  if (patch.name !== undefined) set.name = patch.name.trim();
  if (patch.username !== undefined) {
    validateUsername(row.kind, patch.username.trim());
    set.username = patch.username.trim();
  }
  const replacesSecret = !!(patch.privateKey || patch.generate || patch.tokenSecret);
  if (replacesSecret) {
    const built = await buildSecret(ctx, row.zoneId, { ...patch, kind: row.kind, name: set.name ?? row.name, username: set.username ?? row.username } as CredentialInput);
    set.secret = built.secret ? ctx.box.sealJson(built.secret, sealContext(id)) : null;
    set.secretHolder = built.holder;
    set.publicInfo = built.publicInfo;
  }
  // Item 67 (the session's review): a new user name, key or token is a new connection for every machine that uses it,
  // so not while one of them has an active job (its next steps, safety net and rollback use it). A name may change.
  await ctx.db.transaction(async (tx) => {
    if (patch.username !== undefined || replacesSecret) await lockUsersWithoutActiveJob(tx, id, 'change this credential');
    await tx.update(credentials).set(set).where(eq(credentials.id, id));
  });
  await audit(ctx, { userId, action: 'credential.update', subjectType: 'credential', subjectId: id, zoneId: row.zoneId, details: { fields: Object.keys(patch).filter((k) => !['privateKey', 'passphrase', 'tokenSecret'].includes(k)), replacedSecret: replacesSecret } });
  return view(ctx, id);
}

export async function deleteCredential(ctx: AppContext, userId: string, id: string) {
  const used = await ctx.db.select({ id: targets.id, name: targets.name }).from(targets)
    .where(or(eq(targets.credentialId, id), eq(targets.sshCredentialId, id)));
  if (used.length) throw conflict(`Still used by ${used.map((t) => t.name).join(', ')}`);
  const res = await ctx.db.delete(credentials).where(eq(credentials.id, id)).returning({ id: credentials.id, name: credentials.name, zoneId: credentials.zoneId });
  if (!res.length) throw notFound('Credential not found');
  await audit(ctx, { userId, action: 'credential.delete', subjectType: 'credential', subjectId: id, zoneId: res[0].zoneId, details: { name: res[0].name } });
}

/**
 * Moves a credential to another zone. Every target that used it loses the
 * binding (its credential becomes empty, it must be tested again), because a
 * credential may only be used inside its own zone.
 */
export async function moveCredential(ctx: AppContext, userId: string, id: string, zoneId: string) {
  const [row] = await ctx.db.select().from(credentials).where(eq(credentials.id, id));
  if (!row) throw notFound('Credential not found');
  await zoneExists(ctx, zoneId);
  if (row.zoneId === zoneId) return view(ctx, id);
  const broken = await ctx.db.transaction(async (tx) => {
    // Item 67 (the session's review): the machines lose this credential, so not while one of them has an active job.
    await lockUsersWithoutActiveJob(tx, id, 'move this credential to another zone');
    const a = await tx.update(targets).set({ credentialId: null, status: 'unknown', statusMessage: `Credential "${row.name}" moved to another zone; choose a credential`, lastOkAt: null })
      .where(eq(targets.credentialId, id)).returning({ id: targets.id, name: targets.name });
    const b = await tx.update(targets).set({ sshCredentialId: null, status: 'unknown', statusMessage: `SSH key "${row.name}" moved to another zone; choose a key`, lastOkAt: null })
      .where(eq(targets.sshCredentialId, id)).returning({ id: targets.id, name: targets.name });
    await tx.update(credentials).set({ zoneId, updatedAt: ctx.clock.now(), updatedBy: userId }).where(eq(credentials.id, id));
    return [...a, ...b];
  });
  await audit(ctx, {
    userId, action: 'credential.move_zone', subjectType: 'credential', subjectId: id, zoneId,
    details: { from: row.zoneId, to: zoneId, unboundTargets: broken.map((t) => t.name) },
  });
  return view(ctx, id);
}

/** Every machine that uses the credential, locked and checked for an active job (item 63d's rule, D-226). */
async function lockUsersWithoutActiveJob(tx: Tx, credentialId: string, what: string) {
  const users = await tx.select({ id: targets.id }).from(targets).where(or(eq(targets.credentialId, credentialId), eq(targets.sshCredentialId, credentialId)));
  for (const t of users) await lockWithoutActiveJob(tx, t.id, what);
}

/** Checks that a credential may be bound to a target in `zoneId` (used when saving a target). */
export async function assertCredentialZone(ctx: Pick<AppContext, 'db'>, credentialId: string, zoneId: string, label: string) {
  const [c] = await ctx.db.select({ zoneId: credentials.zoneId, name: credentials.name }).from(credentials).where(eq(credentials.id, credentialId));
  if (!c) throw badRequest(`${label} not found`);
  if (c.zoneId !== zoneId) throw badRequest(`${label} "${c.name}" belongs to another zone; credentials never cross zones`);
}

/**
 * Returns the decrypted credential for use against a target. The single
 * enforcement point of the zone rule: called on every use, no way to switch it
 * off. Only executors call this (an import test checks that).
 */
export async function credentialForUse(
  ctx: Pick<AppContext, 'db' | 'box' | 'log'>,
  credentialId: string,
  target: { targetId: string; targetName: string; zoneId: string },
): Promise<Credential> {
  const [row] = await ctx.db.select().from(credentials).where(eq(credentials.id, credentialId));
  if (!row) throw new Error(`Credential ${credentialId} not found`);
  if (row.zoneId !== target.zoneId) {
    await audit(ctx, {
      userId: null, action: 'zone.violation_blocked', subjectType: 'target', subjectId: target.targetId, zoneId: target.zoneId,
      details: { credentialId, credentialZone: row.zoneId, targetZone: target.zoneId },
    });
    throw new ZoneViolation(`Credential "${row.name}" belongs to another zone than ${target.targetName}; credentials never cross zones`);
  }
  if (row.secretHolder !== 'core' || !row.secret) {
    throw new Error(`The secret of "${row.name}" is held by executor "${row.secretHolder}", not by the core`);
  }
  const secret = ctx.box.openJson<SecretPayload>(row.secret, sealContext(row.id));
  if (row.kind === 'ssh_key' && 'privateKey' in secret) {
    return { kind: 'ssh_key', id: row.id, username: row.username, privateKey: secret.privateKey, passphrase: secret.passphrase };
  }
  if (row.kind === 'proxmox_token' && 'secret' in secret) {
    return { kind: 'proxmox_token', id: row.id, tokenId: row.username, secret: secret.secret };
  }
  throw new Error(`Credential ${row.id} has an unexpected format`);
}

/** Credentials of one kind in one zone, for target forms. */
export async function credentialsInZone(ctx: AppContext, zoneId: string, kind: CredentialKind) {
  return ctx.db.select({ id: credentials.id }).from(credentials).where(and(eq(credentials.zoneId, zoneId), eq(credentials.kind, kind)));
}
