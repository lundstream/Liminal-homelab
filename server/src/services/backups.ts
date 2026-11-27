// Item 39: backup status from a Proxmox Backup Server, read only. For each guest the latest backup,
// its age and whether it was verified, read through the server's API with a token that has the
// DatastoreAudit role only (it may list backups, never read, change or delete them). The app only
// ever sends GET requests there: the client it is given has no other method. Shown on the guest, as
// a line on the overview, and as a reason on the Status page.
import { and, eq, isNull } from 'drizzle-orm';
import type { AppContext } from '../context';
import { inventoryItems, settings, targets, trustedIdentities } from '../db/schema';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { redactSecrets } from '../lib/redact';
import type { CheckLine } from '../providers/types';
import { addStatusReasons, type StatusReason } from './machine-status';

const CONFIG_KEY = 'backups.config';
const SECRET_KEY = 'backups.secret';
const STATUS_KEY = 'backups.status';
const SEAL = 'backups:token';
const DAY = 86400_000;
/** The only privilege the token needs: list datastores and their backups. */
export const NEEDED_PRIVILEGE = 'Datastore.Audit';

export interface BackupConfig { host: string; port: number; tokenId: string; maxAgeDays: number }
export interface BackupConfigView extends BackupConfig { hasSecret: boolean; fingerprint: string | null }
export interface BackupClientOptions { host: string; port: number; tokenId: string; tokenSecret: string; tlsFingerprint: string | null; timeoutMs?: number }
/** Read only by construction: the client has nothing but GET. */
export interface BackupClient { get<T>(path: string, params?: Record<string, string | number | boolean | undefined>): Promise<T> }
/** The error the client throws: where it failed, and for TLS the certificate it saw. */
interface ClientError extends Error { stage?: string; fingerprint?: string; fingerprintChanged?: boolean; status?: number }

let factory: ((o: BackupClientOptions) => BackupClient) | null = null;
/** Set once at start by the composition root (index.ts); tests set a fake. */
export function setBackupClientFactory(f: ((o: BackupClientOptions) => BackupClient) | null) {
  factory = f;
}

export interface BackupGroup {
  store: string; ns: string; type: string; id: string;
  /** The newest backup of the group. */
  last: string; verified: 'ok' | 'failed' | null; count: number; size: number | null; comment: string | null;
}
interface StoredStatus { at: string; ok: boolean; error: string | null; groups: BackupGroup[]; groupsAt: string | null }

export class BackupError extends Error {}

async function readRow<T>(ctx: Pick<AppContext, 'db'>, key: string): Promise<T | null> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, key));
  return (row?.value as T | undefined) ?? null;
}
async function writeRow(ctx: Pick<AppContext, 'db' | 'clock'>, key: string, value: unknown, userId: string | null) {
  await ctx.db.insert(settings).values({ key, value: value as object, updatedBy: userId, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value: value as object, updatedBy: userId, updatedAt: ctx.clock.now() } });
}

async function pinned(ctx: Pick<AppContext, 'db'>, c: BackupConfig): Promise<string | null> {
  const [row] = await ctx.db.select().from(trustedIdentities)
    .where(and(eq(trustedIdentities.kind, 'tls'), eq(trustedIdentities.host, c.host.toLowerCase()), eq(trustedIdentities.port, c.port)));
  return row?.fingerprint ?? null;
}

export async function getBackupConfig(ctx: Pick<AppContext, 'db'>): Promise<BackupConfigView | null> {
  const c = await readRow<BackupConfig>(ctx, CONFIG_KEY);
  if (!c) return null;
  return { ...c, hasSecret: !!(await readRow<{ sealed: string }>(ctx, SECRET_KEY))?.sealed, fingerprint: await pinned(ctx, c) };
}

export function validateBackupConfig(c: Partial<BackupConfig>): string | null {
  if (typeof c.host !== 'string' || !/^[A-Za-z0-9.-]{1,253}$/.test(c.host.trim()) && !/^\[[0-9a-fA-F:]+\]$/.test(c.host.trim())) return 'The address is a host name or an IP address, without https:// or a port';
  // Also a host a URL can hold: "192.168.1.300" would break every link and request (found in review).
  try {
    if (!new URL(`https://${c.host.trim()}/`).hostname) return 'The address is not a valid host name or IP address';
  } catch {
    return 'The address is not a valid host name or IP address';
  }
  if (!Number.isInteger(c.port) || c.port! < 1 || c.port! > 65535) return 'The port is a number from 1 to 65535 (8007 by default)';
  if (typeof c.tokenId !== 'string' || !/^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/.test(c.tokenId)) return 'The token id looks like user@pbs!name';
  if (!Number.isInteger(c.maxAgeDays) || c.maxAgeDays! < 1 || c.maxAgeDays! > 365) return 'The age is a number of days from 1 to 365';
  return null;
}

/** Saves the server; the secret is kept only for the same address and token (D-194). */
export async function saveBackupConfig(ctx: AppContext, userId: string, input: BackupConfig & { secret?: string | null }): Promise<BackupConfigView> {
  const problem = validateBackupConfig(input);
  if (problem) throw new BackupError(problem);
  const c: BackupConfig = { host: input.host.trim().toLowerCase(), port: input.port, tokenId: input.tokenId.trim(), maxAgeDays: input.maxAgeDays };
  const prev = await readRow<BackupConfig>(ctx, CONFIG_KEY);
  const same = !!prev && prev.host === c.host && prev.port === c.port && prev.tokenId === c.tokenId;
  await writeRow(ctx, CONFIG_KEY, c, userId);
  if (input.secret) await writeRow(ctx, SECRET_KEY, { sealed: ctx.box.seal(input.secret, SEAL) }, userId);
  // An empty secret is no secret: it removes the old one, never keeps it for a new address (found in review).
  else if (input.secret !== undefined || !same) await ctx.db.delete(settings).where(eq(settings.key, SECRET_KEY));
  if (!same) await ctx.db.delete(settings).where(eq(settings.key, STATUS_KEY));
  await audit(ctx, { userId, action: 'backups.config', subjectType: 'settings', subjectId: null, details: { host: c.host, port: c.port, tokenId: c.tokenId, maxAgeDays: c.maxAgeDays, secretChanged: input.secret !== undefined || !same } });
  return (await getBackupConfig(ctx))!;
}

export async function clearBackupConfig(ctx: AppContext, userId: string) {
  for (const k of [CONFIG_KEY, SECRET_KEY, STATUS_KEY]) await ctx.db.delete(settings).where(eq(settings.key, k));
  await audit(ctx, { userId, action: 'backups.config_delete', subjectType: 'settings', subjectId: null, details: {} });
}

async function client(ctx: AppContext): Promise<{ c: BackupConfig; api: BackupClient } | null> {
  const c = await readRow<BackupConfig>(ctx, CONFIG_KEY);
  const sealed = (await readRow<{ sealed: string }>(ctx, SECRET_KEY))?.sealed;
  if (!c || !sealed || !factory) return null;
  return { c, api: factory({ host: c.host, port: c.port, tokenId: c.tokenId, tokenSecret: ctx.box.open(sealed, SEAL), tlsFingerprint: await pinned(ctx, c), timeoutMs: 20_000 }) };
}

const msg = (err: unknown) => redactSecrets(errorMessage(err)).slice(0, 400);

/** The privileges a permission map grants beyond Datastore.Audit, as "priv on path". */
export function extraPrivileges(perms: Record<string, Record<string, unknown>>): string[] {
  const out: string[] = [];
  for (const [p, privs] of Object.entries(perms ?? {})) {
    // The value is the propagate flag, not whether it is granted: present means granted (found in review).
    for (const name of Object.keys(privs ?? {})) if (name !== NEEDED_PRIVILEGE) out.push(`${name} on ${p}`);
  }
  return out;
}

/**
 * The backup server's preflight (item 39): its certificate, the token, what it can see, and that the
 * token has no more rights than it needs. Reads only. A new certificate is returned for the owner to
 * compare and confirm (Settings, Backups), as for a Proxmox node.
 */
export async function testBackupServer(ctx: AppContext): Promise<{ ok: boolean; checks: CheckLine[]; newFingerprint: string | null }> {
  const cl = await client(ctx);
  if (!cl) throw new BackupError('Set the backup server, its token id and the token secret first');
  const { c, api } = cl;
  const checks: CheckLine[] = [];
  const fixRole = `As root on the backup server: proxmox-backup-manager acl update /datastore/<datastore> DatastoreAudit --auth-id '${c.tokenId}', and remove any other permission of the token (docs/setup-proxmox.md, "Backup status").`;
  try {
    const v = await api.get<{ version?: string; release?: string }>('/version');
    checks.push({ name: 'Certificate', ok: true, detail: `pinned ${(await pinned(ctx, c))?.slice(0, 23)}…` });
    checks.push({ name: 'Token', ok: true, detail: `${c.tokenId} accepted by Proxmox Backup Server ${v.version ?? ''}${v.release ? `.${v.release}` : ''}`.trim() });
  } catch (err) {
    const e = err as ClientError;
    if (e.stage === 'tls' && e.fingerprint && !e.fingerprintChanged) {
      checks.push({ name: 'Certificate', ok: false, detail: `New certificate ${e.fingerprint}: compare it with the server (Dashboard, Show Fingerprint) and confirm it`, fix: 'Confirm the fingerprint below once it matches the server.' });
      return { ok: false, checks, newFingerprint: e.fingerprint };
    }
    checks.push({ name: e.stage === 'tls' ? 'Certificate' : e.stage === 'auth' ? 'Token' : 'Connection', ok: false, detail: msg(err), fix: e.stage === 'auth' ? 'Check the token id and its secret (Configuration, Access Control, API Token on the server).' : undefined });
    return { ok: false, checks, newFingerprint: e.stage === 'tls' && e.fingerprintChanged ? e.fingerprint ?? null : null };
  }
  try {
    const perms = await api.get<Record<string, Record<string, unknown>>>('/access/permissions');
    const extra = extraPrivileges(perms);
    const audits = Object.entries(perms ?? {}).filter(([, p]) => !!p && NEEDED_PRIVILEGE in p).map(([path]) => path);
    if (extra.length) checks.push({ name: 'Token rights', ok: false, detail: `The token can do more than read the list of backups: ${extra.slice(0, 6).join(', ')}${extra.length > 6 ? ` and ${extra.length - 6} more` : ''}`, fix: fixRole });
    else if (!audits.length) checks.push({ name: 'Token rights', ok: false, detail: 'The token has no right to list backups', fix: fixRole });
    else checks.push({ name: 'Token rights', ok: true, detail: `Only ${NEEDED_PRIVILEGE} (list backups, never read or change them), on ${audits.join(', ')}` });
  } catch (err) {
    checks.push({ name: 'Token rights', ok: false, detail: `Could not read the token's permissions: ${msg(err)}`, fix: fixRole });
  }
  try {
    const stores = await api.get<Array<{ store: string }>>('/admin/datastore');
    if (!stores.length) checks.push({ name: 'Datastores', ok: false, detail: 'The token sees no datastore', fix: fixRole });
    else {
      checks.push({ name: 'Datastores', ok: true, detail: stores.map((s) => s.store).join(', ') });
      const snaps = await api.get<unknown[]>(`/admin/datastore/${encodeURIComponent(stores[0].store)}/snapshots`);
      checks.push({ name: 'Backups readable', ok: true, detail: `${snaps.length} backup${snaps.length === 1 ? '' : 's'} listed in ${stores[0].store}` });
    }
  } catch (err) {
    checks.push({ name: 'Datastores', ok: false, detail: msg(err), fix: fixRole });
  }
  return { ok: checks.every((l) => l.ok), checks, newFingerprint: null };
}

interface Snapshot { 'backup-type': string; 'backup-id': string; 'backup-time': number; size?: number; comment?: string; verification?: { state?: string } }

/** Reads every datastore's backups (each namespace) and keeps the newest of each guest. Reads only. */
export async function readBackups(ctx: AppContext): Promise<void> {
  const cl = await client(ctx);
  if (!cl) return;
  const prev = await readRow<StoredStatus>(ctx, STATUS_KEY);
  const at = ctx.clock.now().toISOString();
  try {
    const groups = new Map<string, BackupGroup>();
    for (const { store } of (await cl.api.get<Array<{ store: string }>>('/admin/datastore')).slice(0, 20)) {
      let spaces: string[] = [''];
      try {
        spaces = (await cl.api.get<Array<{ ns: string }>>(`/admin/datastore/${encodeURIComponent(store)}/namespace`)).map((n) => n.ns ?? '').slice(0, 50);
      } catch { /* an older server without namespaces: the root only */ }
      for (const ns of spaces) {
        const snaps = await cl.api.get<Snapshot[]>(`/admin/datastore/${encodeURIComponent(store)}/snapshots`, ns ? { ns } : undefined);
        for (const s of snaps) {
          if (!s['backup-type'] || !s['backup-id'] || !Number.isFinite(s['backup-time'])) continue;
          const key = `${store}|${ns}|${s['backup-type']}|${s['backup-id']}`;
          const g = groups.get(key);
          const when = new Date(s['backup-time'] * 1000).toISOString();
          const verified = s.verification?.state === 'ok' ? 'ok' : s.verification?.state === 'failed' ? 'failed' : null;
          if (!g) groups.set(key, { store, ns, type: s['backup-type'], id: String(s['backup-id']), last: when, verified, count: 1, size: s.size ?? null, comment: s.comment?.slice(0, 200) ?? null });
          else {
            g.count++;
            if (when > g.last) Object.assign(g, { last: when, verified, size: s.size ?? null, comment: s.comment?.slice(0, 200) ?? null });
          }
        }
      }
    }
    await writeRow(ctx, STATUS_KEY, { at, ok: true, error: null, groups: [...groups.values()], groupsAt: at } satisfies StoredStatus, null);
  } catch (err) {
    // What was read before stays, with its time; the error is said.
    await writeRow(ctx, STATUS_KEY, { at, ok: false, error: msg(err), groups: prev?.groups ?? [], groupsAt: prev?.groupsAt ?? null } satisfies StoredStatus, null);
  }
}

export interface GuestBackup {
  itemId: string; name: string; vmid: number; type: 'vm' | 'ct'; targetId: string | null;
  last: string | null; ageDays: number | null; verified: 'ok' | 'failed' | null; store: string | null; count: number;
  /** No backup, or the newest older than the owner's limit. */
  lacking: boolean;
  /**
   * Why the backups cannot be told to be this guest's, if they cannot: another guest the app knows has
   * the same type and VMID (two nodes), or they are in more than one namespace (several
   * nodes sharing one server). Matching is by type and VMID only (found in review): then the app says so
   * rather than call the guest backed up or not.
   */
  unclear: string | null;
}
export interface BackupOverview {
  config: BackupConfigView | null;
  readAt: string | null; ok: boolean; error: string | null; groupsAt: string | null;
  guests: GuestBackup[];
  groups: BackupGroup[];
}

/** Each guest the inventory knows, with its newest backup (matched by type and VMID). */
export async function backupOverview(ctx: AppContext): Promise<BackupOverview> {
  const config = await getBackupConfig(ctx);
  const st = config ? await readRow<StoredStatus>(ctx, STATUS_KEY) : null;
  const guests: GuestBackup[] = [];
  if (config && st?.groupsAt) {
    const now = ctx.clock.now().getTime();
    const items = await ctx.db.select().from(inventoryItems).where(isNull(inventoryItems.vanishedAt));
    const byGuest = new Map((await ctx.db.select({ id: targets.id, guestItemId: targets.guestItemId }).from(targets)).filter((t) => t.guestItemId).map((t) => [t.guestItemId!, t.id]));
    const guestItems = items.filter((i) => (i.kind === 'vm' || i.kind === 'lxc') && !i.data.template && Number.isInteger(Number(i.data.vmid)));
    const sameKey = new Map<string, number>();
    for (const g of guestItems) { const k = `${g.kind === 'lxc' ? 'ct' : 'vm'}/${Number(g.data.vmid)}`; sameKey.set(k, (sameKey.get(k) ?? 0) + 1); }
    for (const g of guestItems) {
      const type = g.kind === 'lxc' ? 'ct' : 'vm';
      const vmid = Number(g.data.vmid);
      const mine = st.groups.filter((x) => x.type === type && x.id === String(vmid)).sort((a, b) => (a.last < b.last ? 1 : -1));
      const newest = mine[0];
      const ageDays = newest ? (now - Date.parse(newest.last)) / DAY : null;
      // Namespaces, not datastores: a second datastore of the same backups (a mirror) is normal.
      const places = [...new Set(mine.map((x) => x.ns || 'the root namespace'))].sort();
      const unclear = (sameKey.get(`${type}/${vmid}`) ?? 0) > 1 ? `another guest the app knows is also ${type}/${vmid}`
        : places.length > 1 ? `${type}/${vmid} has backups in the namespaces ${places.join(' and ')}` : null;
      guests.push({
        itemId: g.id, name: g.name, vmid, type, targetId: byGuest.get(g.id) ?? null,
        last: newest?.last ?? null, ageDays, verified: newest?.verified ?? null, store: newest?.store ?? null,
        count: mine.reduce((n, x) => n + x.count, 0), lacking: !unclear && (!newest || (ageDays ?? 0) > config.maxAgeDays), unclear,
      });
    }
    guests.sort((a, b) => Number(b.lacking) - Number(a.lacking) || a.vmid - b.vmid);
  }
  return { config, readAt: st?.at ?? null, ok: st?.ok ?? false, error: st?.error ?? null, groupsAt: st?.groupsAt ?? null, guests, groups: st?.groups ?? [] };
}

const ago = (days: number) => (days < 1 ? 'less than a day' : `${Math.floor(days)} day${Math.floor(days) === 1 ? '' : 's'}`);

/** The Status page's reasons (item 37): too old or missing is a reason; a fresh backup says so quietly. */
addStatusReasons(async (ctx) => {
  const out = new Map<string, StatusReason[]>();
  const o = await backupOverview(ctx);
  if (!o.config || !o.groupsAt) return out;
  for (const g of o.guests) {
    if (!g.targetId) continue;
    const r: StatusReason = g.unclear
      ? { state: 'attention', label: 'Backup unclear', text: `Its backups cannot be told apart: ${g.unclear}; this version matches backups by VMID only`, at: o.groupsAt, jobId: null, when: 'read' }
      : !g.last
      ? { state: 'attention', label: 'No backup', text: `No backup on the backup server (${o.config.host})`, at: o.groupsAt, jobId: null, when: 'read' }
      : g.lacking
        ? { state: 'attention', label: 'Backup too old', text: `Last backup ${ago(g.ageDays!)} old, older than the ${o.config.maxAgeDays} days you set${g.verified === 'ok' ? '; verified' : g.verified === 'failed' ? '; its verification FAILED' : '; not verified'}`, at: g.last, jobId: null, when: 'at' }
        : g.verified === 'failed'
          ? { state: 'attention', label: 'Backup failed verify', text: `The last backup's verification failed on the backup server`, at: g.last, jobId: null, when: 'at' }
          : { state: 'ok', label: 'Healthy', text: `Last backup ${ago(g.ageDays!)} old${g.verified === 'ok' ? ', verified' : ', not verified yet'}`, at: g.last, jobId: null, when: 'at' };
    out.set(g.targetId, [r]);
  }
  return out;
});

/** For the overview's verdict: how many guests lack a backup newer than the owner's limit, and a server that cannot be read. */
export async function backupAttention(ctx: AppContext): Promise<Array<{ key: string; title: string; detail: string }>> {
  const o = await backupOverview(ctx);
  if (!o.config) return [];
  const items: Array<{ key: string; title: string; detail: string }> = [];
  if (!o.ok && o.readAt) items.push({ key: 'backups_unreadable', title: 'The backup server cannot be read', detail: `${o.error ?? ''}${o.groupsAt ? ` The backups shown were read ${o.groupsAt.slice(0, 16).replace('T', ' ')} UTC.` : ''}` });
  const unclear = o.guests.filter((g) => g.unclear);
  if (unclear.length) items.push({ key: 'backups_unclear', title: `${unclear.length} ${unclear.length === 1 ? 'guest' : 'guests'} whose backups cannot be told apart`, detail: `${unclear.slice(0, 3).map((g) => `${g.name} (${g.unclear})`).join(', ')}. Backups are matched by VMID only.` });
  const lacking = o.guests.filter((g) => g.lacking);
  if (lacking.length) {
    items.push({
      key: 'backups_old', title: `${lacking.length} ${lacking.length === 1 ? 'guest has' : 'guests have'} no backup newer than ${o.config.maxAgeDays} days`,
      detail: `${lacking.slice(0, 4).map((g) => `${g.name} (${g.last ? `${ago(g.ageDays!)} old` : 'none'})`).join(', ')}${lacking.length > 4 ? ` and ${lacking.length - 4} more` : ''}.`,
    });
  }
  return items;
}
