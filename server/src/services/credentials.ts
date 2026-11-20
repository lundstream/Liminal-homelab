import crypto from 'node:crypto';
import { eq, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { credentials, targets, type CredentialKind, type CredentialPublicInfo } from '../db/schema';
import type { Credential } from '../providers/types';
import { generateKeyPair, parsePrivateKey } from '../transport/ssh';
import { audit } from '../lib/audit';
import { badRequest, conflict, notFound } from '../http/errors';

export interface CredentialInput {
  name: string;
  kind: CredentialKind;
  username: string;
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

function buildSecret(input: CredentialInput): { secret: SecretPayload; publicInfo: CredentialPublicInfo } {
  if (input.kind === 'ssh_key') {
    if (input.generate) {
      const pair = generateKeyPair(`liminal-${input.name.replace(/[^A-Za-z0-9._-]/g, '-')}`);
      return {
        secret: { privateKey: pair.privateKey },
        publicInfo: { keyType: 'ssh-ed25519', publicKey: pair.publicKey, fingerprint: pair.fingerprint, generated: true },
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
      publicInfo: { keyType: info.type, publicKey: info.publicKey, fingerprint: info.fingerprint, generated: false },
    };
  }
  if (input.kind === 'proxmox_token') {
    if (!input.tokenSecret?.trim()) throw badRequest('Enter the token secret');
    return { secret: { secret: input.tokenSecret.trim() }, publicInfo: {} };
  }
  throw badRequest('Unknown credential kind');
}

function validateUsername(kind: CredentialKind, username: string) {
  if (kind === 'proxmox_token' && !TOKEN_ID_RE.test(username)) {
    throw badRequest('Token id must look like user@realm!tokenname, for example liminal@pve!patch');
  }
  if (kind === 'ssh_key' && !USER_RE.test(username)) throw badRequest('User name must not contain spaces');
}

export async function listCredentials(ctx: AppContext): Promise<CredentialView[]> {
  const rows = await ctx.db
    .select({
      id: credentials.id, name: credentials.name, kind: credentials.kind, username: credentials.username,
      publicInfo: credentials.publicInfo, createdAt: credentials.createdAt, updatedAt: credentials.updatedAt,
      usedBy: sql<number>`(select count(*)::int from ${targets} where ${targets.credentialId} = ${credentials.id} or ${targets.sshCredentialId} = ${credentials.id})`,
    })
    .from(credentials)
    .orderBy(credentials.name);
  return rows;
}

export async function createCredential(ctx: AppContext, userId: string, input: CredentialInput): Promise<CredentialView> {
  const name = input.name?.trim();
  if (!name) throw badRequest('Name is required');
  validateUsername(input.kind, input.username?.trim() ?? '');
  const { secret, publicInfo } = buildSecret(input);
  const id = crypto.randomUUID();
  try {
    await ctx.db.insert(credentials).values({
      id,
      name,
      kind: input.kind,
      username: input.username.trim(),
      secret: ctx.box.sealJson(secret, sealContext(id)),
      publicInfo,
      createdBy: userId,
      updatedBy: userId,
    });
  } catch (err) {
    if ((err as { code?: string }).code === '23505' || /credentials_name_uq/.test(String((err as Error).message))) {
      throw conflict(`A credential named "${name}" already exists`);
    }
    throw err;
  }
  await audit(ctx, { userId, action: 'credential.create', subjectType: 'credential', subjectId: id, details: { name, kind: input.kind, generated: !!input.generate } });
  const [view] = (await listCredentials(ctx)).filter((c) => c.id === id);
  return view;
}

export async function updateCredential(ctx: AppContext, userId: string, id: string, patch: Partial<CredentialInput>): Promise<CredentialView> {
  const [row] = await ctx.db.select().from(credentials).where(eq(credentials.id, id));
  if (!row) throw notFound('Credential not found');
  const set: Partial<typeof credentials.$inferInsert> = { updatedAt: ctx.clock.now(), updatedBy: userId };
  if (patch.name !== undefined) set.name = patch.name.trim();
  if (patch.username !== undefined) {
    validateUsername(row.kind, patch.username.trim());
    set.username = patch.username.trim();
  }
  const replacesSecret = !!(patch.privateKey || patch.generate || patch.tokenSecret);
  if (replacesSecret) {
    const built = buildSecret({ ...patch, kind: row.kind, name: set.name ?? row.name, username: set.username ?? row.username } as CredentialInput);
    set.secret = ctx.box.sealJson(built.secret, sealContext(id));
    set.publicInfo = built.publicInfo;
  }
  await ctx.db.update(credentials).set(set).where(eq(credentials.id, id));
  await audit(ctx, { userId, action: 'credential.update', subjectType: 'credential', subjectId: id, details: { fields: Object.keys(patch).filter((k) => !['privateKey', 'passphrase', 'tokenSecret'].includes(k)), replacedSecret: replacesSecret } });
  const [view] = (await listCredentials(ctx)).filter((c) => c.id === id);
  return view;
}

export async function deleteCredential(ctx: AppContext, userId: string, id: string) {
  const used = await ctx.db.select({ id: targets.id, name: targets.name }).from(targets)
    .where(or(eq(targets.credentialId, id), eq(targets.sshCredentialId, id)));
  if (used.length) throw conflict(`Still used by ${used.map((t) => t.name).join(', ')}`);
  const res = await ctx.db.delete(credentials).where(eq(credentials.id, id)).returning({ id: credentials.id, name: credentials.name });
  if (!res.length) throw notFound('Credential not found');
  await audit(ctx, { userId, action: 'credential.delete', subjectType: 'credential', subjectId: id, details: { name: res[0].name } });
}

/** Decrypts a credential for a provider. Never returned to the UI. */
export async function loadCredential(ctx: AppContext, id: string): Promise<Credential> {
  const [row] = await ctx.db.select().from(credentials).where(eq(credentials.id, id));
  if (!row) throw new Error(`Credential ${id} not found`);
  const secret = ctx.box.openJson<SecretPayload>(row.secret, sealContext(id));
  if (row.kind === 'ssh_key' && 'privateKey' in secret) {
    return { kind: 'ssh_key', id, username: row.username, privateKey: secret.privateKey, passphrase: secret.passphrase };
  }
  if (row.kind === 'proxmox_token' && 'secret' in secret) {
    return { kind: 'proxmox_token', id, tokenId: row.username, secret: secret.secret };
  }
  throw new Error(`Credential ${id} has an unexpected format`);
}
