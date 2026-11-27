// Item 56: Liminal updates itself behind the safety net it gives others (docs/self-update.md, D-218). This file is the
// app's half: what the updater on the VM (deploy/self-update.sh, root) answered, the owner's confirmation of the address
// tags are fetched from, the requests the app may write, and finding the app's own VM in Proxmox by its SMBIOS UUID.
// Everything read from the shared folder is checked like untrusted input; everything written is a few key=value lines
// made of values that already passed a strict pattern.
import fs from 'node:fs';
import path from 'node:path';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { jobs, targets } from '../db/schema';
import { getSetting, getState, setSetting, setState } from './settings';
import { audit } from '../lib/audit';
import { badRequest, conflict } from '../http/errors';
import { refFor } from './targets';
import { createJob, ACTIVE } from '../jobs/engine';
import { errorMessage } from '../lib/log';
import { VERSION } from '../config';

export const SELF_UPDATE = 'self_update';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAG = /^v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$/;
const SHA = /^[0-9a-f]{40}$/;
const REMOTE = /^[A-Za-z0-9@:/._~+-]{1,300}$/;

export interface Identity { writtenAt: string; productUuid: string | null; origin: string; commit: string; branch: string; version: string; ips: string[] }
export interface TagInfo { tag: string; commit: string; date: string; signature: 'good' | 'bad' | 'not-configured'; offered: boolean; newer: boolean; descendant: boolean }
export interface TagsAnswer { checkedAt: string; error: string | null; origin?: string; current?: { commit: string; version: string }; signers?: boolean; tags: TagInfo[] }
export interface UpdaterStatus { at: string; state: string; job?: string; tag?: string; from?: string; to?: string; reason?: string; snapshot?: string; what?: string }
export interface OwnGuest { targetId: string; targetName: string; node: string; vmid: number; name: string; checkedAt: string }

/** Reads a small JSON answer of the updater; anything odd reads as missing. */
function readAnswer<T>(ctx: AppContext, name: string): T | null {
  try {
    const file = path.join(ctx.cfg.selfUpdateDir, 'outbox', name);
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 512 * 1024) return null;
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return v && typeof v === 'object' ? (v as T) : null;
  } catch {
    return null;
  }
}

export function readIdentity(ctx: AppContext): Identity | null {
  const i = readAnswer<Identity>(ctx, 'identity.json');
  if (!i || typeof i.origin !== 'string' || !SHA.test(String(i.commit))) return null;
  return { ...i, productUuid: UUID.test(String(i.productUuid ?? '')) ? String(i.productUuid) : null, ips: Array.isArray(i.ips) ? i.ips.filter((x) => typeof x === 'string').slice(0, 20) : [] };
}
export function readTags(ctx: AppContext): TagsAnswer | null {
  const t = readAnswer<TagsAnswer>(ctx, 'tags.json');
  if (!t || !Array.isArray(t.tags)) return null;
  return { ...t, tags: t.tags.filter((x) => TAG.test(String(x.tag)) && SHA.test(String(x.commit))).slice(0, 200) };
}
export function readStatus(ctx: AppContext): UpdaterStatus | null {
  return readAnswer<UpdaterStatus>(ctx, 'status.json');
}

/** Writes a request for the updater (one key=value per line; every value checked by the caller's pattern). */
export function writeRequest(ctx: AppContext, name: 'check' | 'update' | 'identity', values: Record<string, string>) {
  const dir = path.join(ctx.cfg.selfUpdateDir, 'inbox');
  if (!fs.existsSync(dir)) throw conflict('The updater is not installed on this machine (deploy/self-update.sh install-units, run by install.sh and update.sh)');
  for (const [k, v] of Object.entries(values)) if (!/^[a-z]+$/.test(k) || /[\r\n]/.test(v)) throw badRequest('A request value is not allowed');
  const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o640 });
  fs.renameSync(tmp, path.join(dir, `${name}.request`));
}

/** Why this installation cannot update itself, or null when it can. */
export function unsupported(ctx: AppContext, id: Identity | null, guest: OwnGuest | null, looked = true): string | null {
  if (ctx.cfg.demo) return 'The demo does not update itself.';
  if (!id) return 'The updater is not installed on this machine: this installation was made before it existed, or it does not run in the VM the README sets up. Update by hand (docs/install.md, Update); the next update by hand installs the updater.';
  if (!id.productUuid) return 'This machine does not report an SMBIOS UUID, so the app cannot tell which VM it is. Update by hand.';
  if (!databaseIsLocal(ctx)) return 'The database is not in this VM, so a snapshot of the VM would not bring it back with the code. Update by hand, with a backup of the database first.';
  if (!guest && !looked) return 'Press Find it in Proxmox: the app looks on its connected Proxmox nodes for the VM with this machine\'s SMBIOS UUID. Until it is found, the app offers no automatic update.';
  if (!guest) return 'No VM on a connected Proxmox node has this machine\'s SMBIOS UUID, so this installation is not a Proxmox guest the app can reach with its own token. It offers no automatic update; update by hand.';
  return null;
}

export function databaseIsLocal(ctx: AppContext): boolean {
  try {
    const host = new URL(ctx.cfg.databaseUrl).hostname;
    return ['db', 'localhost', '127.0.0.1', '::1'].includes(host);
  } catch {
    return false;
  }
}

/** Looks for the app's own VM on every connected Proxmox node: the VM whose SMBIOS UUID is this machine's. */
export async function locateSelf(ctx: AppContext, userId: string | null): Promise<OwnGuest | null> {
  const id = readIdentity(ctx);
  if (!id?.productUuid) return null;
  const nodes = (await ctx.db.select().from(targets).where(eq(targets.kind, 'proxmox'))).filter((t) => t.credentialId && t.lastOkAt);
  let found: OwnGuest | null = null;
  const errors: string[] = [];
  for (const t of nodes) {
    try {
      const { executor } = await ctx.executors.forZone(t.zoneId);
      const r = await executor.maintenance(refFor(t), 'self.find', { uuid: id.productUuid });
      const matches = (r.matches as Array<{ node: string; vmid: number; name: string }>) ?? [];
      if (matches.length > 1) throw new Error(`${matches.length} VMs have this machine's SMBIOS UUID; the app refuses to guess`);
      if (matches[0]) found = { targetId: t.id, targetName: t.name, node: matches[0].node, vmid: matches[0].vmid, name: matches[0].name, checkedAt: ctx.clock.now().toISOString() };
    } catch (err) {
      errors.push(`${t.name}: ${errorMessage(err)}`);
    }
    if (found) break;
  }
  await setState(ctx, 'selfUpdate.guest', found);
  await setState(ctx, 'selfUpdate.locateErrors', errors);
  if (userId) await audit(ctx, { userId, action: 'self_update.locate', subjectType: 'settings', details: { found: found ? `${found.vmid} on ${found.node}` : null } });
  return found;
}

export async function selfUpdateView(ctx: AppContext) {
  const identity = readIdentity(ctx);
  const guest = await getState<OwnGuest>(ctx, 'selfUpdate.guest');
  // Written by every look for the VM ([] when it found no problem); null until the first.
  const locateErrors = await getState<string[]>(ctx, 'selfUpdate.locateErrors');
  const confirmed = await getSetting(ctx, 'selfUpdate.confirmedRemote');
  const tags = readTags(ctx);
  const [active] = await ctx.db.select({ id: jobs.id, status: jobs.status }).from(jobs).where(and(eq(jobs.type, SELF_UPDATE), inArray(jobs.status, ACTIVE))).limit(1);
  // The newest (item 58: it was the last of the oldest fifty).
  const [last] = await ctx.db.select({ id: jobs.id, status: jobs.status, summary: jobs.summary, finishedAt: jobs.finishedAt }).from(jobs).where(eq(jobs.type, SELF_UPDATE)).orderBy(desc(jobs.createdAt)).limit(1);
  return {
    running: { version: VERSION, commit: ctx.cfg.build.commit },
    identity,
    guest,
    locateErrors: locateErrors ?? [],
    // Item 58: before anyone looked, the page said no VM had this machine's UUID; it now asks to look first.
    unsupported: unsupported(ctx, identity, guest, locateErrors !== null),
    origin: identity?.origin ?? null,
    confirmedRemote: confirmed || null,
    confirmedIsOrigin: !!confirmed && confirmed === identity?.origin,
    tags: tags && confirmed && tags.origin === confirmed ? tags : tags ? { ...tags, tags: [] } : null,
    status: readStatus(ctx),
    activeJob: active ?? null,
    lastJob: last ?? null,
  };
}

export async function confirmRemote(ctx: AppContext, userId: string, remote: string | null) {
  const id = readIdentity(ctx);
  if (remote === null) {
    await setSetting(ctx, userId, 'selfUpdate.confirmedRemote', '');
    await audit(ctx, { userId, action: 'self_update.unconfirm', subjectType: 'settings' });
    return;
  }
  if (!REMOTE.test(remote)) throw badRequest('That is not an address the updater accepts');
  if (!id || remote !== id.origin) throw badRequest('Only the address this installation was cloned from (its origin, as the machine reports it) can be confirmed');
  await setSetting(ctx, userId, 'selfUpdate.confirmedRemote', remote);
  await audit(ctx, { userId, action: 'self_update.confirm', subjectType: 'settings', details: { remote } });
}

export async function requestCheck(ctx: AppContext, userId: string) {
  const remote = await getSetting(ctx, 'selfUpdate.confirmedRemote');
  const id = readIdentity(ctx);
  if (!remote) throw conflict('Confirm the address first: nothing is fetched before that');
  if (!id || remote !== id.origin) throw conflict('The confirmed address is no longer this installation\'s origin; confirm it again');
  writeRequest(ctx, 'check', { remote });
  await audit(ctx, { userId, action: 'self_update.check', subjectType: 'settings', details: { remote } });
}

export async function startSelfUpdate(ctx: AppContext, userId: string, input: { tag: string; commit: string }) {
  if (!TAG.test(input.tag) || !SHA.test(input.commit)) throw badRequest('A tag like v1.2.3 and its full commit are needed');
  const id = readIdentity(ctx);
  const guest = await getState<OwnGuest>(ctx, 'selfUpdate.guest');
  const why = unsupported(ctx, id, guest);
  if (why) throw conflict(why);
  const remote = await getSetting(ctx, 'selfUpdate.confirmedRemote');
  if (!remote || remote !== id!.origin) throw conflict('Confirm the address first');
  const t = readTags(ctx);
  const offered = t?.origin === remote ? t.tags.find((x) => x.tag === input.tag && x.offered) : undefined;
  if (!offered || offered.commit !== input.commit) throw conflict('That version is not offered (look for versions again): only a verified tag of the confirmed address can be installed');
  const [busy] = await ctx.db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.type, SELF_UPDATE), inArray(jobs.status, ACTIVE))).limit(1);
  if (busy) throw conflict('An update of the app is already running');
  // Item 58 (the review): a rollback brings back the database of the snapshot, so a job running beside the update
  // would go back to an earlier step on a machine it had already changed. Refused while any job runs or waits.
  const [{ n: others }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(jobs)
    .where(and(inArray(jobs.status, ['running', 'waiting']), isNotNull(jobs.startedAt)));
  if (others > 0) throw conflict(`${others} ${others === 1 ? 'job is' : 'jobs are'} running: update the app when ${others === 1 ? 'it is' : 'they are'} done (Jobs).`);
  const [node] = await ctx.db.select().from(targets).where(eq(targets.id, guest!.targetId));
  if (!node) throw conflict('The Proxmox node of the app\'s VM is no longer a machine of the app; look for the VM again');
  const job = await createJob(ctx, {
    type: SELF_UPDATE, target: node, subject: 'self-update', dryRun: false, trigger: 'manual', createdBy: userId,
    params: { tag: input.tag, commit: input.commit, remote, uuid: id!.productUuid, node: guest!.node, vmid: guest!.vmid, fromCommit: id!.commit, fromVersion: id!.version },
  });
  await audit(ctx, { userId, action: 'self_update.start', subjectType: 'job', subjectId: job.id, details: { tag: input.tag, commit: input.commit, vmid: guest!.vmid } });
  return job;
}

/** True while the app updates itself: the planner and the schedules wait (docs/self-update.md). */
export async function selfUpdateActive(ctx: AppContext): Promise<boolean> {
  const [a] = await ctx.db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.type, SELF_UPDATE), inArray(jobs.status, ACTIVE))).limit(1);
  return !!a;
}
