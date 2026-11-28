import { eq, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { credentials, inventoryItems, rings, targets, type TargetStatus } from '../db/schema';
import type { ConnectionTest, TargetInfo, TargetKind, TargetSettings } from '../providers/types';
import { TARGET_KINDS } from '../providers/types';
import type { Executor, TargetRef, ZoneInfo } from '../executors/types';
import { assertCredentialZone, createCredential, deleteCredential, type CredentialView } from './credentials';
import { defaultZoneId } from './zones';
import { audit } from '../lib/audit';
import { badRequest, conflict, HttpError, notFound } from '../http/errors';

export type TargetRow = typeof targets.$inferSelect;

export interface TargetInput {
  name: string;
  kind: TargetKind;
  address: string;
  port?: number;
  zoneId?: string;
  /** An existing credential, or `newKey` to generate a key for this target. */
  credentialId?: string | null;
  sshCredentialId?: string | null;
  /** Generate a key for this target alone (the default in the UI, decisions D-041). */
  newKey?: { username: string };
  settings?: TargetSettings;
}

const HOST_RE = /^(fake:[a-z0-9._-]+|[A-Za-z0-9.-]+|\[?[0-9a-fA-F:]+\]?)$/;

export function toTargetInfo(row: TargetRow): TargetInfo {
  return { id: row.id, name: row.name, kind: row.kind, address: row.address, port: row.port, settings: row.settings ?? {} };
}

/** What an executor is told about a target: references only, never secrets. */
export function refFor(row: TargetRow): TargetRef {
  return { target: toTargetInfo(row), zoneId: row.zoneId, credentialId: row.credentialId, sshCredentialId: row.sshCredentialId };
}

/** The executor of the target's zone. All target operations go through it. */
export async function executorFor(ctx: AppContext, row: TargetRow): Promise<{ executor: Executor; zone: ZoneInfo; ref: TargetRef }> {
  const { executor, zone } = await ctx.executors.forZone(row.zoneId);
  return { executor, zone, ref: refFor(row) };
}

/**
 * A ref that also names the guest's hypervisor, for jobs that need a safety net.
 * Null guest when the target is not linked to a Proxmox guest, or when the
 * hypervisor is served by a different executor (it cannot be reached from here).
 */
export async function refWithGuest(ctx: AppContext, row: TargetRow, executorId: string): Promise<{ ref: TargetRef; guestProblem: string | null }> {
  const ref = refFor(row);
  if (!row.guestItemId) return { ref, guestProblem: 'not linked to a Proxmox guest' };
  const [item] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.id, row.guestItemId));
  if (!item || item.vanishedAt) return { ref, guestProblem: 'its Proxmox guest is no longer in the inventory' };
  const [hv] = await ctx.db.select().from(targets).where(eq(targets.id, item.targetId));
  if (!hv) return { ref, guestProblem: 'its Proxmox target was removed' };
  const hvZone = await ctx.executors.forZone(hv.zoneId);
  if (hvZone.executor.id !== executorId) return { ref, guestProblem: `its hypervisor is served by executor "${hvZone.executor.id}"` };
  ref.guest = {
    hypervisor: refFor(hv),
    node: String(item.data.node ?? ''),
    vmid: Number(item.data.vmid),
    type: item.data.type === 'lxc' ? 'lxc' : 'qemu',
  };
  return { ref, guestProblem: null };
}

/** A transaction of the app's database. */
export type Tx = Parameters<Parameters<AppContext['db']['transaction']>[0]>[0];

/**
 * Item 63d/e (brief continuation 10): a machine's link, connection or existence is what a job's safety net and rollback
 * act on, so none of them changes while a job that depends on it is active (queued, waiting for approval, running or
 * waiting). This locks the machine's row, and for a Proxmox node the rows of the machines in its guests, then names any
 * such job, all in `tx`, the transaction that then makes the change. Making a job takes a lock on its machine's row
 * (its foreign key), so no job can be made, and so none can start, between this check and the change.
 */
export async function lockWithoutActiveJob(tx: Tx, targetId: string, what: string): Promise<void> {
  await tx.execute(sql`SELECT t.id FROM targets t WHERE t.id = ${targetId} FOR UPDATE`);
  await tx.execute(sql`SELECT g.id FROM targets g JOIN inventory_items i ON i.id = g.guest_item_id WHERE i.target_id = ${targetId} FOR UPDATE OF g`);
  const res = await tx.execute(sql`
    SELECT j.status AS status, t.name AS name FROM jobs j JOIN targets t ON t.id = j.target_id
    WHERE j.status IN ('queued', 'awaiting_approval', 'running', 'waiting')
      AND (j.target_id = ${targetId}
        OR j.target_id IN (SELECT g.id FROM targets g JOIN inventory_items i ON i.id = g.guest_item_id WHERE i.target_id = ${targetId})
        OR j.id IN (SELECT s.job_id FROM safety_nets s WHERE s.hypervisor_target_id = ${targetId} AND s.deleted_at IS NULL))
    ORDER BY j.created_at LIMIT 1`);
  const busy = res.rows[0] as { status: string; name: string } | undefined;
  if (!busy) return;
  const state = busy.status.replace('_', ' ');
  throw conflict(`${busy.name} has an active job (${state}), and its safety net and rollback depend on this machine as it is: ${what} when the job has finished${busy.status === 'queued' || busy.status === 'awaiting_approval' ? ', or cancel the job first' : ''}`);
}

/** The ids of the machines that have an active job (item 63d: discovery leaves their guest link alone). */
export async function targetsWithActiveJobs(ctx: AppContext): Promise<Set<string>> {
  const res = await ctx.db.execute(sql`SELECT DISTINCT j.target_id AS id FROM jobs j WHERE j.status IN ('queued', 'awaiting_approval', 'running', 'waiting')`);
  return new Set((res.rows as Array<{ id: string }>).map((r) => r.id));
}

export async function getTargetRow(ctx: AppContext, id: string): Promise<TargetRow> {
  const [row] = await ctx.db.select().from(targets).where(eq(targets.id, id));
  if (!row) throw notFound('Target not found');
  return row;
}

async function validate(ctx: AppContext, input: Partial<TargetInput>, kind: TargetKind, zoneId: string) {
  if (input.name !== undefined && !input.name.trim()) throw badRequest('Name is required');
  if (input.address !== undefined) {
    const a = input.address.trim();
    if (!HOST_RE.test(a)) throw badRequest('Address must be a host name or IP address');
    if (a.startsWith('fake:') && !ctx.cfg.devFakes && !ctx.cfg.demo) throw badRequest('Fake targets are only available in development');
    // Item 44: the demo holds only its pretend machines, whatever route or code asks (D-206).
    if (ctx.cfg.demo && !a.startsWith('fake:')) throw new HttpError(403, 'The demo cannot be pointed at a real machine');
  }
  if (input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)) throw badRequest('Port must be 1-65535');
  const checkCred = async (id: string | null | undefined, expected: 'ssh_key' | 'proxmox_token', label: string) => {
    if (!id) return;
    const [c] = await ctx.db.select({ kind: credentials.kind }).from(credentials).where(eq(credentials.id, id));
    if (!c) throw badRequest(`${label} not found`);
    if (c.kind !== expected) throw badRequest(`${label} must be ${expected === 'ssh_key' ? 'an SSH key' : 'a Proxmox API token'}`);
    await assertCredentialZone(ctx, id, zoneId, label);
  };
  await checkCred(input.credentialId, kind === 'proxmox' ? 'proxmox_token' : 'ssh_key', 'Credential');
  if (kind === 'proxmox') await checkCred(input.sshCredentialId, 'ssh_key', 'SSH key');
  else if (input.sshCredentialId) throw badRequest('Only Proxmox targets take a separate SSH key');
  const autoRing = input.settings?.newContainerRingId;
  if (autoRing) {
    if (kind !== 'docker') throw badRequest('Only Docker hosts have a ring for new containers');
    const [r] = await ctx.db.select({ zoneId: rings.zoneId, name: rings.name }).from(rings).where(eq(rings.id, autoRing));
    if (!r) throw badRequest('Ring for new containers not found');
    if (r.zoneId && r.zoneId !== zoneId) throw badRequest(`Ring "${r.name}" belongs to another zone`);
  }
}

export async function createTarget(ctx: AppContext, userId: string, input: TargetInput): Promise<{ target: TargetRow; generatedKey: CredentialView | null }> {
  if (!TARGET_KINDS.includes(input.kind)) throw badRequest('Unknown target kind');
  const zoneId = input.zoneId ?? (await defaultZoneId(ctx));
  await validate(ctx, input, input.kind, zoneId);
  if (input.kind === 'proxmox' && !input.credentialId) throw badRequest('A Proxmox target needs an API token');
  if (input.kind !== 'proxmox' && !input.credentialId && !input.newKey) throw badRequest('Choose a credential or generate a key for this target');

  // Checked before generating a key so a name clash leaves no orphaned credential.
  const [dup] = await ctx.db.select({ id: targets.id }).from(targets).where(sql`lower(${targets.name}) = lower(${input.name.trim()})`);
  if (dup) throw conflict(`A target named "${input.name}" already exists`);

  // Per-target key: a new key used by this target alone, in its zone.
  let generatedKey: CredentialView | null = null;
  if (input.newKey) {
    // "<name> key", or "<name> key 2", ... when an older key of that name is still kept (D-167:
    // on the lab, adding a target again after deleting it failed with a raw database error).
    const taken = new Set((await ctx.db.select({ name: credentials.name }).from(credentials)).map((c) => c.name.toLowerCase()));
    const base = `${input.name.trim()} key`;
    let keyName = base;
    for (let n = 2; taken.has(keyName.toLowerCase()); n++) keyName = `${base} ${n}`;
    generatedKey = await createCredential(ctx, userId, {
      name: keyName, kind: 'ssh_key', username: input.newKey.username, zoneId, generate: true,
    });
  }
  const keyId = generatedKey?.id;
  try {
    const [row] = await ctx.db.insert(targets).values({
      name: input.name.trim(),
      kind: input.kind,
      address: input.address.trim(),
      port: input.port ?? 22,
      zoneId,
      credentialId: input.kind === 'proxmox' ? input.credentialId! : (keyId ?? input.credentialId!),
      sshCredentialId: input.kind === 'proxmox' ? (keyId ?? input.sshCredentialId ?? null) : null,
      settings: input.settings ?? {},
      createdBy: userId,
    }).returning();
    await audit(ctx, { userId, action: 'target.create', subjectType: 'target', subjectId: row.id, zoneId, details: { name: row.name, kind: row.kind, address: row.address, perTargetKey: !!keyId } });
    return { target: row, generatedKey };
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict(`A target named "${input.name}" already exists`);
    throw err;
  }
}

export async function updateTarget(ctx: AppContext, userId: string, id: string, patch: Partial<TargetInput>): Promise<TargetRow> {
  const row = await getTargetRow(ctx, id);
  if (patch.zoneId !== undefined && patch.zoneId !== row.zoneId) throw badRequest('Use "Move to zone" to change the zone');
  await validate(ctx, patch, row.kind, row.zoneId);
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
  // Item 63d: the connection a job's steps, safety net and rollback use does not change under an active job.
  const differs = <T>(v: T | undefined, now: T) => v !== undefined && v !== now;
  const connection = differs(set.address, row.address) || differs(set.port, row.port) || differs(set.credentialId, row.credentialId)
    || differs(set.sshCredentialId, row.sshCredentialId) || differs(patch.settings?.apiPort, row.settings?.apiPort);
  const [updated] = await ctx.db.transaction(async (tx) => {
    if (connection) await lockWithoutActiveJob(tx, id, 'change its connection');
    return tx.update(targets).set(set).where(eq(targets.id, id)).returning();
  });
  await audit(ctx, { userId, action: 'target.update', subjectType: 'target', subjectId: id, zoneId: row.zoneId, details: { fields: Object.keys(patch) } });
  return updated;
}

export async function deleteTarget(ctx: AppContext, userId: string, id: string) {
  const row = await getTargetRow(ctx, id);
  // Item 63e: deleting a machine takes its jobs, their steps, logs and safety-net records with it, so never while a
  // job for it (or, for a Proxmox node, for a machine in one of its guests) is active.
  await ctx.db.transaction(async (tx) => {
    await lockWithoutActiveJob(tx, id, 'remove it');
    await tx.delete(targets).where(eq(targets.id, id));
  });
  await audit(ctx, { userId, action: 'target.delete', subjectType: 'target', subjectId: id, zoneId: row.zoneId, details: { name: row.name } });
  // The key generated for this target alone goes with it when nothing else uses it: a private
  // key to a machine the app no longer manages is better gone (D-167). Shared keys stay.
  for (const credId of [row.credentialId, row.sshCredentialId]) {
    if (!credId) continue;
    const [cred] = await ctx.db.select().from(credentials).where(eq(credentials.id, credId));
    const own = cred && cred.kind === 'ssh_key' && (cred.publicInfo as { generated?: boolean }).generated && cred.name.toLowerCase().startsWith(`${row.name.toLowerCase()} key`);
    if (!own) continue;
    const users = await ctx.db.select({ id: targets.id }).from(targets).where(or(eq(targets.credentialId, credId), eq(targets.sshCredentialId, credId)));
    if (!users.length) await deleteCredential(ctx, userId, credId);
  }
}

export function statusFromTest(t: ConnectionTest): TargetStatus {
  if (t.ok) return t.checks.some((c) => c.warning && !c.ok) ? 'warning' : 'ok';
  if (t.needsTrust) return 'untrusted';
  if (t.stage === 'tcp' || t.stage === 'dns' || t.stage === 'timeout') return 'unreachable';
  if (t.stage === 'auth') return 'auth_failed';
  return 'error';
}

/** Runs the connection test through the zone's executor and records the outcome. */
export async function testTarget(ctx: AppContext, userId: string | null, id: string): Promise<ConnectionTest> {
  const row = await getTargetRow(ctx, id);
  let result: ConnectionTest;
  let executorId: string | null = null;
  try {
    const { executor, ref } = await executorFor(ctx, row);
    executorId = executor.id;
    result = await executor.testConnection(ref);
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
  await audit(ctx, { userId, action: 'target.test', subjectType: 'target', subjectId: id, zoneId: row.zoneId, executor: executorId, details: { ok: result.ok, stage: result.stage ?? null } });
  return result;
}
