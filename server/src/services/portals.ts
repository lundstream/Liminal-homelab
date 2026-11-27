// Item 41: Portals, a page of links to the home's admin interfaces, grouped. The owner adds, edits,
// groups and removes them; the app suggests only what it already knows (each Proxmox node it is
// connected to, the backup server of Settings, Backups, its own address), never by scanning. The
// server never fetches or probes an address: they are links for the browser, http or https only.
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { settings, targets } from '../db/schema';
import { audit } from '../lib/audit';
import { getBackupConfig } from './backups';
import { getMailConfig } from './mail';
import { BRAND } from '../brand';

const LIST_KEY = 'portals.list';
const WALL_KEY = 'portals.wall';
const MAX = 100;

export interface Portal { id: string; group: string; name: string; url: string; note: string }
export interface PortalInput { group?: string; name: string; url: string; note?: string }
export class PortalError extends Error {}

const clean = (s: unknown, n: number) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** An address for a link: http or https, a host, no user name or password; returned as the URL parser writes it. */
export function checkPortalUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new PortalError('The address must be a URL like https://pve.lan:8006');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new PortalError('Only http and https addresses');
  if (!u.hostname) throw new PortalError('The address needs a host');
  if (u.username || u.password) throw new PortalError('No user name or password in the address: it would be shown to anyone who sees the page');
  if (u.toString().length > 500) throw new PortalError('The address is too long');
  return u.toString();
}

function check(input: PortalInput): Omit<Portal, 'id'> {
  const name = clean(input.name, 60);
  if (!name) throw new PortalError('Give the link a name');
  return { group: clean(input.group, 40) || 'Other', name, url: checkPortalUrl(input.url), note: clean(input.note, 200) };
}

async function readList(ctx: Pick<AppContext, 'db'>): Promise<Portal[]> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, LIST_KEY));
  return Array.isArray(row?.value) ? (row!.value as Portal[]) : [];
}
async function write(ctx: Pick<AppContext, 'db' | 'clock'>, key: string, value: unknown, userId: string) {
  await ctx.db.insert(settings).values({ key, value: value as object, updatedBy: userId, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value: value as object, updatedBy: userId, updatedAt: ctx.clock.now() } });
}

export async function showOnWall(ctx: Pick<AppContext, 'db'>): Promise<boolean> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, WALL_KEY));
  return row?.value === true;
}

/** What the app already knows and is not in the list yet: never found by looking around the network. */
export async function suggestions(ctx: AppContext, list: Portal[]): Promise<Array<Omit<Portal, 'id'> & { source: string }>> {
  const out: Array<Omit<Portal, 'id'> & { source: string }> = [];
  for (const t of await ctx.db.select().from(targets).where(eq(targets.kind, 'proxmox'))) {
    const port = Number((t.settings as { apiPort?: number })?.apiPort ?? 8006);
    try {
      out.push({ group: 'Proxmox', name: t.name, url: checkPortalUrl(`https://${t.address.includes(':') && !t.address.startsWith('[') ? `[${t.address}]` : t.address}:${port}/`), note: 'Proxmox VE', source: 'a Proxmox node under Targets' });
    } catch { /* an address that makes no link (a fake: one in development) */ }
  }
  const b = await getBackupConfig(ctx);
  if (b) {
    try {
      out.push({ group: 'Backups', name: 'Proxmox Backup Server', url: checkPortalUrl(`https://${b.host}:${b.port}/`), note: '', source: 'Settings, Backups' });
    } catch { /* a host no link can hold must not break the page (found in review) */ }
  }
  const base = (await getMailConfig(ctx)).baseUrl;
  if (base) {
    try {
      out.push({ group: 'This app', name: BRAND.shortName, url: checkPortalUrl(base), note: '', source: 'the app address in Settings, Mail' });
    } catch { /* not a link */ }
  }
  const have = new Set(list.map((p) => p.url));
  return out.filter((s) => !have.has(s.url));
}

export async function portals(ctx: AppContext) {
  const list = await readList(ctx);
  return { portals: list, wall: await showOnWall(ctx), suggestions: await suggestions(ctx, list) };
}

export async function addPortal(ctx: AppContext, userId: string, input: PortalInput): Promise<Portal> {
  const list = await readList(ctx);
  if (list.length >= MAX) throw new PortalError(`At most ${MAX} links`);
  const p: Portal = { id: crypto.randomUUID(), ...check(input) };
  await write(ctx, LIST_KEY, [...list, p], userId);
  await audit(ctx, { userId, action: 'portal.add', subjectType: 'settings', subjectId: p.id, details: { group: p.group, name: p.name, url: p.url } });
  return p;
}

export async function updatePortal(ctx: AppContext, userId: string, id: string, input: PortalInput): Promise<Portal> {
  const list = await readList(ctx);
  const i = list.findIndex((p) => p.id === id);
  if (i < 0) throw new PortalError('No such link');
  const p: Portal = { id, ...check(input) };
  list[i] = p;
  await write(ctx, LIST_KEY, list, userId);
  await audit(ctx, { userId, action: 'portal.update', subjectType: 'settings', subjectId: id, details: { group: p.group, name: p.name, url: p.url } });
  return p;
}

export async function removePortal(ctx: AppContext, userId: string, id: string): Promise<void> {
  const list = await readList(ctx);
  if (!list.some((p) => p.id === id)) throw new PortalError('No such link');
  await write(ctx, LIST_KEY, list.filter((p) => p.id !== id), userId);
  await audit(ctx, { userId, action: 'portal.remove', subjectType: 'settings', subjectId: id, details: {} });
}

export async function setShowOnWall(ctx: AppContext, userId: string, show: boolean): Promise<void> {
  await write(ctx, WALL_KEY, show, userId);
  await audit(ctx, { userId, action: 'portal.wall', subjectType: 'settings', subjectId: null, details: { show } });
}
