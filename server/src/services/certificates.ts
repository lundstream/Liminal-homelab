// Item 50: a watch on the TLS certificates of the endpoints the app already talks to (each Proxmox
// node's API, the backup server of Settings, Backups, the app's own certificate file) and of the
// addresses the owner adds by hand as host and port. Nothing is ever discovered: no scan, no range, no
// subnet, only what the app knows and what the owner typed. For an address, the connection is a TLS
// handshake that reads the certificate and closes; nothing else is sent (the reader is
// transport/tls-cert.ts, registered in index.ts: services never import transports). The app's own
// certificate is read from its file, without a connection. Days left, issuer and names are shown in
// Settings, Certificates; fewer days left than the owner's number (21 by default) is a line on the
// overview, a reason on the Status page and one notification per certificate and stage.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { settings, targets } from '../db/schema';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { redactSecrets } from '../lib/redact';
import { certificateFromPem, type CertificateInfo } from '../lib/x509';
import { emitEvent } from '../jobs/engine';
import { getBackupConfig } from './backups';
import { getSetting, getState, setSetting, setState } from './settings';
import { mailBaseUrl } from './mail';
import { addStatusReasons, addStatusSection, type CoreStatusSection, type StatusReason } from './machine-status';

const MANUAL_KEY = 'certificates.manual';
const RESULTS_STATE = 'certificates.results';
const DAY = 86400_000;
/** How often the background task reads every certificate. */
export const CHECK_INTERVAL_HOURS = 6;
const TIMEOUT_MS = 10_000;
const MAX_MANUAL = 50;
/** A failing read is a line on the overview only after this long (a machine that sleeps at night is not news). */
const FAILING_LINE_MS = DAY;

export type CertificateSource = 'proxmox' | 'backup' | 'self' | 'manual';
export const SOURCE_LABEL: Record<CertificateSource, string> = { proxmox: 'Proxmox node', backup: 'Backup server', self: 'This app', manual: 'Added by you' };

export interface CertificateReaderOptions { host: string; port: number; timeoutMs?: number }
export type CertificateReader = (o: CertificateReaderOptions) => Promise<CertificateInfo>;

let reader: CertificateReader | null = null;
/** Set once at start by the composition root (index.ts); tests set the real one or a fake. */
export function setCertificateReader(r: CertificateReader | null) {
  reader = r;
}

export interface Endpoint {
  /** "host:port" (lower case, an IPv6 address in brackets), or "self" for the app's own file. */
  key: string;
  source: CertificateSource;
  name: string;
  host: string | null;
  port: number | null;
  targetId: string | null;
  /** The owner's entry for this address, also when the app knows it from elsewhere. */
  manualId: string | null;
}
export interface ManualEntry { id: string; host: string; port: number; label: string; addedAt: string }
interface StoredResult {
  host: string | null; port: number | null;
  /** The last attempt. */
  checkedAt: string; ok: boolean; error: string | null;
  /** The first failure of the failures since the last good read. */
  failingSince: string | null;
  /** The last certificate read, kept when a later read fails. */
  cert: CertificateInfo | null; certAt: string | null;
}
export type CertificateStage = 'ok' | 'expiring' | 'expired' | 'unknown';
export interface CertificateView extends Endpoint {
  sourceLabel: string;
  checkedAt: string | null; ok: boolean | null; error: string | null; failingSince: string | null;
  cert: CertificateInfo | null; certAt: string | null;
  /** Whole days until notAfter; for an expired one, minus the whole days since. */
  daysLeft: number | null;
  stage: CertificateStage;
  notYetValid: boolean;
}
export interface CertificateOverview {
  warnDays: number; intervalHours: number; checkedAt: string | null;
  certificates: CertificateView[];
  manual: ManualEntry[];
}

export class CertificateError extends Error {}

const clean = (s: unknown, n: number) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
/** Pretend machines (development fakes, the demo) have no certificate and are never connected to. */
export const isPretend = (address: string) => address.trim().toLowerCase().startsWith('fake:');
/** A host as a key and for the reader: lower case, an IPv6 address in brackets. */
function hostForm(address: string): string {
  const a = address.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  return net.isIPv6(a) ? `[${a}]` : a;
}
const keyOf = (host: string, port: number) => `${hostForm(host)}:${port}`;
/** The key an address is stored and read under. */
export const certificateKey = keyOf;
const msg = (err: unknown) => clean(redactSecrets(errorMessage(err)), 300);

/**
 * A host the owner typed: one host name or one IP address, nothing else. Never a URL, a path, a user,
 * a wildcard, a range or a subnet (nothing is ever expanded or looked for); the port has its own field.
 */
export function checkManualHost(raw: unknown): string {
  const h = String(raw ?? '').trim().toLowerCase();
  if (!h) throw new CertificateError('Give a host name or an IP address');
  if (h.length > 253) throw new CertificateError('The host name is too long');
  if (isPretend(h)) throw new CertificateError('An address that starts with fake: is a pretend machine and has no certificate');
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(h)) throw new CertificateError('Only the host name or IP address, without https:// or a path');
  if (/^[0-9a-f.:]+\/\d{1,3}$/.test(h) || /^[0-9.]+-[0-9.]+$/.test(h)) throw new CertificateError('One address, not a range or a subnet: nothing is ever scanned');
  if (/[*?]/.test(h)) throw new CertificateError('One address, without wildcards: nothing is ever scanned');
  if (/[/\\@#\s,;]/.test(h)) throw new CertificateError('Only the host name or IP address, without a path, a user or spaces');
  const bare = h.replace(/^\[(.*)\]$/, '$1');
  if (net.isIPv6(bare)) return `[${bare}]`;
  if (net.isIPv4(bare)) return bare;
  if (h.includes(':')) throw new CertificateError('The port goes in its own field');
  if (/^[0-9.]+$/.test(h)) throw new CertificateError('Not a valid IP address');
  const name = h.replace(/\.$/, '');
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(name)) throw new CertificateError('Not a valid host name: letters, digits, hyphens and dots');
  // Also what a URL can hold: a name ending in a number must be an IP address there.
  try {
    if (!new URL(`https://${name}/`).hostname) throw new Error('no host');
  } catch {
    throw new CertificateError('Not a valid host name or IP address');
  }
  return name;
}

export function checkPort(raw: unknown): number {
  const p = Number(raw);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new CertificateError('The port is a number from 1 to 65535 (443 for most web interfaces)');
  return p;
}

async function readManual(ctx: Pick<AppContext, 'db'>): Promise<ManualEntry[]> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, MANUAL_KEY));
  return Array.isArray(row?.value) ? (row!.value as ManualEntry[]) : [];
}
async function writeManual(ctx: Pick<AppContext, 'db' | 'clock'>, list: ManualEntry[], userId: string) {
  await ctx.db.insert(settings).values({ key: MANUAL_KEY, value: list as unknown as object, updatedBy: userId, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value: list as unknown as object, updatedBy: userId, updatedAt: ctx.clock.now() } });
}

/**
 * Every endpoint whose certificate is watched: only what the app already talks to, and what the owner
 * added. An address known twice is read once, under its first source (Proxmox, backup server, own,
 * added by hand). Pretend addresses (fake:) are left out everywhere.
 */
export async function certificateEndpoints(ctx: AppContext): Promise<Endpoint[]> {
  const out: Endpoint[] = [];
  const byKey = new Map<string, Endpoint>();
  const add = (e: Endpoint) => {
    if (byKey.has(e.key)) return byKey.get(e.key)!;
    byKey.set(e.key, e);
    out.push(e);
    return e;
  };
  const nodes = await ctx.db.select().from(targets).where(eq(targets.kind, 'proxmox'));
  for (const t of nodes.sort((a, b) => a.name.localeCompare(b.name))) {
    if (isPretend(t.address)) continue;
    const port = Number(t.settings?.apiPort ?? 8006);
    add({ key: keyOf(t.address, port), source: 'proxmox', name: t.name, host: hostForm(t.address), port, targetId: t.id, manualId: null });
  }
  const b = await getBackupConfig(ctx);
  if (b && !isPretend(b.host)) add({ key: keyOf(b.host, b.port), source: 'backup', name: 'Backup server', host: hostForm(b.host), port: b.port, targetId: null, manualId: null });
  // The app's own certificate: the file it serves, read without a connection. None without TLS.
  if (ctx.cfg.tls) add({ key: 'self', source: 'self', name: 'This app', host: null, port: null, targetId: null, manualId: null });
  for (const m of await readManual(ctx)) {
    if (isPretend(m.host)) continue;
    const e = add({ key: keyOf(m.host, m.port), source: 'manual', name: m.label || `${m.host}:${m.port}`, host: hostForm(m.host), port: m.port, targetId: null, manualId: m.id });
    e.manualId = m.id;
  }
  return out;
}

/** Each read goes through here, one after another: a Check now never races the background task. */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn);
  chain = p.catch(() => undefined);
  return p;
}

async function readOne(ctx: AppContext, e: Endpoint, prev: StoredResult | undefined): Promise<StoredResult> {
  const at = ctx.clock.now().toISOString();
  try {
    let cert: CertificateInfo;
    if (e.source === 'self') {
      const file = ctx.cfg.tls?.cert;
      if (!file) throw new Error('The app serves no TLS');
      let pem: Buffer;
      try {
        pem = await fs.promises.readFile(file);
      } catch (err) {
        throw new Error(`The certificate file ${file} cannot be read (${(err as NodeJS.ErrnoException).code ?? errorMessage(err)})`);
      }
      cert = certificateFromPem(pem);
    } else {
      if (!reader) throw new Error('No certificate reader is set up');
      cert = await reader({ host: e.host!, port: e.port!, timeoutMs: TIMEOUT_MS });
    }
    return { host: e.host, port: e.port, checkedAt: at, ok: true, error: null, failingSince: null, cert, certAt: at };
  } catch (err) {
    // The last good certificate stays, with when it was read; the failure is said beside it.
    return {
      host: e.host, port: e.port, checkedAt: at, ok: false, error: msg(err),
      failingSince: prev && !prev.ok && prev.failingSince ? prev.failingSince : at,
      cert: prev?.cert ?? null, certAt: prev?.certAt ?? null,
    };
  }
}

/**
 * Reads every certificate (four at a time), or with `only` the one endpoint of that key (an address
 * just added), stores the results, and notifies what fell under the owner's number of days or expired.
 * Results of endpoints that are gone are dropped. Never in the demo.
 */
export function checkCertificates(ctx: AppContext, opts: { only?: string } = {}): Promise<void> {
  return serial(async () => {
    if (ctx.cfg.demo) return;
    const all = await certificateEndpoints(ctx);
    const list = opts.only ? all.filter((e) => e.key === opts.only) : all;
    const prev = (await getState<Record<string, StoredResult>>(ctx, RESULTS_STATE)) ?? {};
    const next: Record<string, StoredResult> = opts.only ? Object.fromEntries(Object.entries(prev).filter(([k]) => all.some((e) => e.key === k))) : {};
    const queue = [...list];
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let e = queue.shift(); e; e = queue.shift()) next[e.key] = await readOne(ctx, e, prev[e.key]);
    }));
    await setState(ctx, RESULTS_STATE, next);
    await notifyCertificates(ctx);
  });
}

function stageOf(cert: CertificateInfo | null, now: number, warnDays: number): CertificateStage {
  if (!cert) return 'unknown';
  const left = Date.parse(cert.notAfter) - now;
  return left <= 0 ? 'expired' : left < warnDays * DAY ? 'expiring' : 'ok';
}
const RANK: Record<CertificateStage, number> = { expired: 0, expiring: 1, unknown: 2, ok: 3 };

export async function certificateOverview(ctx: AppContext): Promise<CertificateOverview> {
  const warnDays = await getSetting(ctx, 'certificates.warnDays');
  const results = (await getState<Record<string, StoredResult>>(ctx, RESULTS_STATE)) ?? {};
  const now = ctx.clock.now().getTime();
  const certificates = (await certificateEndpoints(ctx)).map((e): CertificateView => {
    const r = results[e.key];
    // A result for another address under the same key (the app's own file) is not this one's.
    const mine = r && r.host === e.host && r.port === e.port ? r : undefined;
    const cert = mine?.cert ?? null;
    const left = cert ? Date.parse(cert.notAfter) - now : null;
    return {
      ...e, sourceLabel: SOURCE_LABEL[e.source],
      checkedAt: mine?.checkedAt ?? null, ok: mine ? mine.ok : null, error: mine?.error ?? null, failingSince: mine?.failingSince ?? null,
      cert, certAt: mine?.certAt ?? null,
      daysLeft: left === null ? null : left > 0 ? Math.floor(left / DAY) : -Math.floor(-left / DAY) || 0,
      stage: stageOf(cert, now, warnDays),
      notYetValid: !!cert && Date.parse(cert.notBefore) > now,
    };
  });
  certificates.sort((a, b) => RANK[a.stage] - RANK[b.stage] || (a.cert && b.cert ? a.cert.notAfter.localeCompare(b.cert.notAfter) : 0) || a.name.localeCompare(b.name));
  const checked = certificates.map((c) => c.checkedAt).filter((x): x is string => !!x).sort();
  return { warnDays, intervalHours: CHECK_INTERVAL_HOURS, checkedAt: checked[checked.length - 1] ?? null, certificates, manual: await readManual(ctx) };
}

// ---------------------------------------------------------------------------
// The owner's part: the number of days, the addresses added by hand.
// ---------------------------------------------------------------------------

/**
 * Item 60f: the demo reads no certificate, so its pretend home has two made-up ones to show the page with, as if read
 * from two addresses the owner added: a NAS with a self-signed certificate that expires soon, and a reverse proxy with
 * one from the home's own certificate authority. Only the demo's seed calls this; nothing here connects anywhere.
 */
export async function seedDemoCertificates(ctx: AppContext, userId: string): Promise<void> {
  const now = ctx.clock.now();
  const at = (days: number) => new Date(now.getTime() + days * DAY).toISOString();
  const fingerprint = (s: string) => crypto.createHash('sha256').update(`demo:${s}`).digest('hex').toUpperCase().match(/../g)!.join(':');
  const pretend = [
    { label: 'NAS', host: 'nas.home.arpa', port: 5001, cert: { subject: 'CN=nas.home.arpa', issuer: 'CN=nas.home.arpa', names: ['nas.home.arpa'], notBefore: at(-355), notAfter: at(10), fingerprint256: fingerprint('nas'), selfSigned: true } },
    { label: 'Reverse proxy', host: 'proxy.home.arpa', port: 443, cert: { subject: 'CN=proxy.home.arpa', issuer: 'O=Home, CN=Home Root CA', names: ['proxy.home.arpa', 'git.home.arpa', 'files.home.arpa'], notBefore: at(-30), notAfter: at(335), fingerprint256: fingerprint('proxy'), selfSigned: false } },
  ];
  const results = (await getState<Record<string, StoredResult>>(ctx, RESULTS_STATE)) ?? {};
  const list: ManualEntry[] = [];
  for (const p of pretend) {
    list.push({ id: crypto.randomUUID(), host: p.host, port: p.port, label: p.label, addedAt: at(-12) });
    results[keyOf(p.host, p.port)] = { host: p.host, port: p.port, checkedAt: at(0), ok: true, error: null, failingSince: null, cert: p.cert, certAt: at(0) };
  }
  await writeManual(ctx, list, userId);
  await setState(ctx, RESULTS_STATE, results);
}

export async function setWarnDays(ctx: AppContext, userId: string, days: unknown): Promise<number> {
  const d = Number(days);
  if (!Number.isInteger(d) || d < 1 || d > 365) throw new CertificateError('The number of days is a whole number from 1 to 365');
  await setSetting(ctx, userId, 'certificates.warnDays', d);
  await audit(ctx, { userId, action: 'certificates.settings', subjectType: 'settings', subjectId: null, details: { warnDays: d } });
  return d;
}

export async function addManualCertificate(ctx: AppContext, userId: string, input: { host: unknown; port: unknown; label?: unknown }): Promise<ManualEntry> {
  if (ctx.cfg.demo) throw new CertificateError('The demo reads no certificates');
  const host = checkManualHost(input.host);
  const port = checkPort(input.port);
  const label = clean(input.label, 60);
  const list = await readManual(ctx);
  if (list.length >= MAX_MANUAL) throw new CertificateError(`At most ${MAX_MANUAL} addresses`);
  const key = keyOf(host, port);
  const known = (await certificateEndpoints(ctx)).find((e) => e.key === key);
  if (known) throw new CertificateError(`Already watched: ${known.name}, ${{ proxmox: 'a Proxmox node', backup: 'the backup server', self: 'this app', manual: 'added by you' }[known.source]}`);
  const m: ManualEntry = { id: crypto.randomUUID(), host, port, label, addedAt: ctx.clock.now().toISOString() };
  await writeManual(ctx, [...list, m], userId);
  await audit(ctx, { userId, action: 'certificates.add', subjectType: 'settings', subjectId: m.id, details: { host, port, label } });
  return m;
}

export async function removeManualCertificate(ctx: AppContext, userId: string, id: string): Promise<void> {
  const list = await readManual(ctx);
  const m = list.find((x) => x.id === id);
  if (!m) throw new CertificateError('No such address');
  await writeManual(ctx, list.filter((x) => x.id !== id), userId);
  // Its result goes with it, unless the address is still known from elsewhere.
  await serial(async () => {
    const results = (await getState<Record<string, StoredResult>>(ctx, RESULTS_STATE)) ?? {};
    const key = keyOf(m.host, m.port);
    if (results[key] && !(await certificateEndpoints(ctx)).some((e) => e.key === key)) {
      delete results[key];
      await setState(ctx, RESULTS_STATE, results);
    }
  });
  await audit(ctx, { userId, action: 'certificates.remove', subjectType: 'settings', subjectId: id, details: { host: m.host, port: m.port } });
}

// ---------------------------------------------------------------------------
// What the owner is told: words, the overview, the Status page, notifications.
// ---------------------------------------------------------------------------

const days = (n: number) => (n <= 0 ? 'less than a day' : `${n} day${n === 1 ? '' : 's'}`);
/** An expired certificate's daysLeft (0 or less) as "today", "1 day ago", "7 days ago". */
const ago = (n: number) => (n >= 0 ? 'today' : `${-n} day${n === -1 ? '' : 's'} ago`);
const dateOf = (iso: string) => `${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(iso))} UTC`;
const dayOf = (iso: string) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const names = (list: string[], max = 4) => list.slice(0, max).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '');
const where = (c: Endpoint) => (c.host ? `${c.host}:${c.port}` : 'its certificate file');

/**
 * "pve-p1 (Proxmox node)", "the backup server (...)", "this app's own certificate", "nas (nas.lan:5001)";
 * at the start of a sentence "The" and "This", never a machine's name changed.
 */
function who(c: CertificateView, start = false): string {
  if (c.source === 'proxmox') return `${c.name} (Proxmox node)`;
  if (c.source === 'backup') return `${start ? 'The' : 'the'} backup server (${where(c)})`;
  if (c.source === 'self') return `${start ? 'This' : 'this'} app's own certificate`;
  return c.name === where(c) ? c.name : `${c.name} (${where(c)})`;
}

/** Where a certificate is renewed, and what to confirm in the app afterwards. */
function renewHint(c: CertificateView, file: string | null): string {
  if (c.source === 'proxmox') return 'Renew it on the node (System, Certificates in its web interface); the app pins the certificate, so confirm the new fingerprint under Targets afterwards.';
  if (c.source === 'backup') return 'Renew it on the backup server (Configuration, Certificates in its web interface), then confirm the new fingerprint in Settings, Backups.';
  if (c.source === 'self') return `Replace ${file ?? 'the certificate file'} and its key with new ones and restart the app: it reads them when it starts (docs/certificates.md).`;
  return 'Renew it where it is served.';
}

/** For the overview's verdict (D-100): expired, fewer days left than the owner's number, unreadable for a day. */
export async function certificateAttention(ctx: AppContext): Promise<Array<{ key: string; severity: 'critical' | 'warning'; title: string; detail: string }>> {
  const o = await certificateOverview(ctx);
  const now = ctx.clock.now().getTime();
  const items: Array<{ key: string; severity: 'critical' | 'warning'; title: string; detail: string }> = [];
  const expired = o.certificates.filter((c) => c.stage === 'expired');
  if (expired.length) {
    items.push({
      key: 'certificates_expired', severity: 'critical',
      title: `${plural(expired.length, 'certificate has', 'certificates have')} expired`,
      detail: `${names(expired.map((c, i) => `${who(c, i === 0)}, expired ${ago(c.daysLeft!)} (${dayOf(c.cert!.notAfter)})`))}. Browsers and other clients refuse an expired certificate; renew it where it is served.`,
    });
  }
  const expiring = o.certificates.filter((c) => c.stage === 'expiring');
  if (expiring.length) {
    items.push({
      key: 'certificates_expiring', severity: 'warning',
      title: `${plural(expiring.length, 'certificate expires', 'certificates expire')} in fewer than ${o.warnDays} days`,
      detail: `${names(expiring.map((c, i) => `${who(c, i === 0)}, ${days(c.daysLeft!)} left (${dayOf(c.cert!.notAfter)})`))}. Renew before it expires; the app checks again every ${o.intervalHours} hours.`,
    });
  }
  // A Proxmox node that does not answer is said by its discovery already.
  const unread = o.certificates.filter((c) => c.ok === false && c.source !== 'proxmox' && c.failingSince && now - Date.parse(c.failingSince) > FAILING_LINE_MS);
  if (unread.length) {
    items.push({
      key: 'certificates_unread', severity: 'warning',
      title: `${plural(unread.length, 'certificate', 'certificates')} could not be read for more than a day`,
      detail: `${names(unread.map((c, i) => `${who(c, i === 0)}: ${c.error}`), 2)}.${unread.some((c) => c.cert) ? ' What was read before is still shown, with its date.' : ''}`,
    });
  }
  return items;
}

/** One event per certificate and stage (the dedupe key holds its fingerprint): first under the number of days, then expired. */
export async function notifyCertificates(ctx: AppContext): Promise<void> {
  const o = await certificateOverview(ctx);
  const base = await mailBaseUrl(ctx);
  for (const c of o.certificates) {
    if (!c.cert || (c.stage !== 'expiring' && c.stage !== 'expired')) continue;
    const expired = c.stage === 'expired';
    const issued = `Issued by ${c.cert.issuer}${c.cert.names.length ? ` for ${names(c.cert.names, 5)}` : ''}${c.cert.selfSigned ? ' (self-signed)' : ''}.`;
    const stale = c.ok === false ? ` The last check failed (${c.error}); this is the certificate read ${dateOf(c.certAt!)}.` : '';
    await emitEvent(ctx, {
      type: expired ? 'certificate_expired' : 'certificate_expiring', severity: expired ? 'critical' : 'warning', targetId: c.targetId,
      title: expired ? `${c.name}: certificate expired` : `${c.name}: certificate expires in ${days(c.daysLeft!)}`,
      body: `${expired ? `The certificate of ${who(c)} expired on ${dateOf(c.cert.notAfter)}.`
        : `The certificate of ${who(c)} expires on ${dateOf(c.cert.notAfter)}, in ${days(c.daysLeft!)}: fewer than the ${o.warnDays} days set in Settings, Certificates.`} `
        + `${issued}${stale} ${renewHint(c, ctx.cfg.tls?.cert ?? null)}\nCertificates: ${base ? `${base}/settings#certificates` : 'Settings, Certificates'}`,
      dedupeKey: `certificate:${c.stage}:${c.key}:${c.cert.fingerprint256}`,
    });
  }
}

/** The Status page (D-198): a Proxmox node's certificate is a reason on its row. */
addStatusReasons(async (ctx) => {
  const out = new Map<string, StatusReason[]>();
  const o = await certificateOverview(ctx);
  for (const c of o.certificates) {
    if (c.source !== 'proxmox' || !c.targetId || !c.cert) continue;
    const stale = c.ok === false ? ` (as read ${dateOf(c.certAt!)}; the last check failed: ${c.error})` : '';
    const r: StatusReason = c.stage === 'expired'
      ? { state: 'problem', label: 'Certificate expired', short: `Its API certificate expired ${ago(c.daysLeft!)}`, text: `Its API certificate expired ${ago(c.daysLeft!)}${stale}; renew it on the node (System, Certificates), then confirm the new fingerprint under Targets`, at: c.cert.notAfter, when: 'expired', jobId: null }
      : c.stage === 'expiring'
        ? { state: 'attention', label: 'Certificate expires', short: `Its API certificate expires in ${days(c.daysLeft!)}`, text: `Its API certificate expires in ${days(c.daysLeft!)}, fewer than the ${o.warnDays} days you set${stale}`, at: c.cert.notAfter, when: 'expires', jobId: null }
        : { state: 'ok', label: 'Healthy', text: `Its API certificate is valid for ${days(c.daysLeft!)} more`, at: c.cert.notAfter, when: 'until', jobId: null };
    out.set(c.targetId, [r]);
  }
  return out;
});

/** The other certificates (the backup server, this app, the addresses added by hand) as a section below the machines. */
addStatusSection(async (ctx): Promise<CoreStatusSection | null> => {
  const o = await certificateOverview(ctx);
  const rows = o.certificates.filter((c) => c.source !== 'proxmox');
  if (!rows.length) return null;
  const STATE = { expired: 'critical', expiring: 'warning', unknown: 'unknown', ok: 'ok' } as const;
  const LABEL = { expired: 'expired', expiring: 'expires soon', unknown: 'not read', ok: 'valid' } as const;
  return {
    module: 'core', moduleName: 'Settings', title: 'Certificates', link: '/settings#certificates', linkText: 'Settings, Certificates',
    note: `The backup server, this app and the addresses you added; a Proxmox node's certificate is on its row above. Read every ${o.intervalHours} hours: a TLS handshake that reads the certificate and sends nothing else.`,
    // The time goes beside the text (the browser shows it in its own time zone, D-198), never in it.
    rows: rows.map((c) => (!c.cert
      ? { name: c.name, state: STATE[c.stage], label: LABEL[c.stage], link: null, at: c.checkedAt, when: 'checked', text: c.error ? `Could not be read: ${c.error}` : 'Not checked yet' }
      : {
        name: c.name, state: STATE[c.stage], label: LABEL[c.stage], link: null, at: c.cert.notAfter, when: c.stage === 'expired' ? 'expired' : 'until',
        text: `${c.host ? where(c) : 'Its certificate file'}: ${c.stage === 'expired' ? `expired ${ago(c.daysLeft!)}` : `${days(c.daysLeft!)} left`}; issued by ${c.cert.issuer}${c.ok === false ? `; the last check failed: ${c.error}` : ''}`,
      })),
  };
});
