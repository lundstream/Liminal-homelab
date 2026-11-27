// Item 42: notification channels next to mail: ntfy and Discord webhooks, for the same events that are
// mailed at once, with the same wording. The address of a channel (an ntfy topic, a Discord webhook)
// is a secret: sealed, never returned (only its origin is shown), never logged; an error never names
// it. Each event remembers its delivery to each channel, so a failure is retried and then given up,
// as mail is. A channel only gets events raised after it was added.
import crypto from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { events, jobs, settings } from '../db/schema';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { redactSecrets } from '../lib/redact';
import { openJobSecrets, redactValues } from '../jobs/secrets';
import { BRAND } from '../brand';
import { isLocalAddress } from './llm';
import { mailBaseUrl } from './mail';
import { composeEventMail, FAILURES, IMMEDIATE, immediateLabel } from './notify';

export type ChannelKind = 'ntfy' | 'discord';
interface StoredChannel { id: string; kind: ChannelKind; name: string; enabled: boolean; createdAt: string; url: string; token: string | null; hint: string }
export interface ChannelView { id: string; kind: ChannelKind; name: string; enabled: boolean; createdAt: string; hint: string; hasToken: boolean }
export class ChannelError extends Error {}

const KEY = 'notify.channels';
const MAX_ATTEMPTS = 6;
const DAY = 86400_000;
const DISCORD_HOSTS = ['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com'];
const seal = (id: string) => `channel:${id}`;

async function readAll(ctx: Pick<AppContext, 'db'>): Promise<StoredChannel[]> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, KEY));
  return Array.isArray(row?.value) ? (row!.value as StoredChannel[]) : [];
}
async function writeAll(ctx: Pick<AppContext, 'db' | 'clock'>, list: StoredChannel[], userId: string | null) {
  await ctx.db.insert(settings).values({ key: KEY, value: list as unknown as object, updatedBy: userId, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value: list as unknown as object, updatedBy: userId, updatedAt: ctx.clock.now() } });
}
const view = (c: StoredChannel): ChannelView => ({ id: c.id, kind: c.kind, name: c.name, enabled: c.enabled, createdAt: c.createdAt, hint: c.hint, hasToken: !!c.token });

/** The address checked for its kind; returns what may be shown of it (the origin, never the topic or the token). */
export function checkChannelUrl(kind: ChannelKind, raw: string): { url: string; hint: string } {
  let u: URL;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new ChannelError(kind === 'ntfy' ? 'The address is the topic\'s URL, like https://ntfy.example.com/my-topic' : 'Paste the webhook URL Discord gave you');
  }
  if (u.username || u.password) throw new ChannelError('No user name or password in the address');
  if (u.search || u.hash) throw new ChannelError('The address without ? or #');
  if (kind === 'discord') {
    if (u.protocol !== 'https:' || !DISCORD_HOSTS.includes(u.hostname) || !/^\/api\/webhooks\/\d{5,30}\/[A-Za-z0-9_-]{20,200}\/?$/.test(u.pathname)) {
      throw new ChannelError('A Discord webhook looks like https://discord.com/api/webhooks/<number>/<token>');
    }
  } else {
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocalAddress(u.toString()))) throw new ChannelError('An ntfy server outside your own network only over https');
    const parts = u.pathname.split('/').filter(Boolean);
    if (!parts.length || !/^[A-Za-z0-9_-]{1,64}$/.test(parts[parts.length - 1])) throw new ChannelError('The address ends with the topic: letters, digits, - and _, like https://ntfy.example.com/my-topic');
  }
  return { url: u.toString().replace(/\/$/, ''), hint: `${u.origin}/…` };
}

export async function listChannels(ctx: Pick<AppContext, 'db'>): Promise<ChannelView[]> {
  return (await readAll(ctx)).map(view);
}

export async function addChannel(ctx: AppContext, userId: string, input: { kind: ChannelKind; name: string; url: string; token?: string | null }): Promise<ChannelView> {
  if (input.kind !== 'ntfy' && input.kind !== 'discord') throw new ChannelError('The kind is ntfy or Discord');
  const name = String(input.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) throw new ChannelError('Give the channel a name');
  const list = await readAll(ctx);
  if (list.length >= 10) throw new ChannelError('At most 10 channels');
  const { url, hint } = checkChannelUrl(input.kind, input.url);
  const id = crypto.randomUUID();
  const token = input.kind === 'ntfy' && input.token ? String(input.token).trim().slice(0, 300) : null;
  const c: StoredChannel = { id, kind: input.kind, name, enabled: true, createdAt: ctx.clock.now().toISOString(), url: ctx.box.seal(url, seal(id)), token: token ? ctx.box.seal(token, `${seal(id)}:token`) : null, hint };
  await writeAll(ctx, [...list, c], userId);
  await audit(ctx, { userId, action: 'channel.add', subjectType: 'settings', subjectId: id, details: { kind: c.kind, name, at: hint } });
  return view(c);
}

export async function setChannelEnabled(ctx: AppContext, userId: string, id: string, enabled: boolean): Promise<ChannelView> {
  const list = await readAll(ctx);
  const c = list.find((x) => x.id === id);
  if (!c) throw new ChannelError('No such channel');
  c.enabled = enabled;
  await writeAll(ctx, list, userId);
  await audit(ctx, { userId, action: 'channel.enable', subjectType: 'settings', subjectId: id, details: { enabled } });
  return view(c);
}

export async function removeChannel(ctx: AppContext, userId: string, id: string): Promise<void> {
  const list = await readAll(ctx);
  if (!list.some((x) => x.id === id)) throw new ChannelError('No such channel');
  await writeAll(ctx, list.filter((x) => x.id !== id), userId);
  await audit(ctx, { userId, action: 'channel.remove', subjectType: 'settings', subjectId: id, details: {} });
}

/**
 * Sends one message. ntfy: its JSON publishing (the topic and title in the body, so nothing is a
 * header); Discord: the webhook with mentions switched off, so a text that says @everyone pings no one.
 * No redirect is followed; 15 seconds at most. An error says what happened, never the address.
 */
async function post(ctx: AppContext, c: StoredChannel, title: string, text: string, severity: string, others: StoredChannel[] = []): Promise<void> {
  const url = ctx.box.open(c.url, seal(c.id));
  const token = c.token ? ctx.box.open(c.token, `${seal(c.id)}:token`) : null;
  const u = new URL(url);
  let target: string;
  let body: unknown;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (c.kind === 'ntfy') {
    const parts = u.pathname.split('/').filter(Boolean);
    const topic = parts.pop()!;
    target = `${u.origin}/${parts.join('/')}${parts.length ? '/' : ''}`;
    body = { topic, title: title.slice(0, 250), message: text.slice(0, 3800), priority: severity === 'critical' ? 5 : severity === 'warning' ? 4 : 3, tags: [severity === 'critical' ? 'rotating_light' : 'bell'] };
    if (token) headers.authorization = `Bearer ${token}`;
  } else {
    target = url;
    const content = `**${title}**\n${text}`;
    body = { content: content.length > 1990 ? `${content.slice(0, 1985)}\n…` : content, allowed_mentions: { parse: [] } };
  }
  // Every channel's address, path parts and token are cut out of any error: a server's answer may
  // echo a topic, and not only its own (found in a test).
  const secrets = [url, token ?? '', u.pathname, ...u.pathname.split('/')];
  for (const o of others) {
    try {
      const ou = new URL(ctx.box.open(o.url, seal(o.id)));
      secrets.push(ou.toString(), ou.pathname, ...ou.pathname.split('/'));
      if (o.token) secrets.push(ctx.box.open(o.token, `${seal(o.id)}:token`));
    } catch { /* unreadable: nothing to cut */ }
  }
  const cut = [...new Set(secrets.filter((x) => x && x.length > 3 && !['/api', 'api', 'webhooks'].includes(x)))].sort((a, b) => b.length - a.length);
  const clean = (s: string) => redactSecrets(cut.reduce((acc, v) => acc.split(v).join('[address]'), s));
  let res: Response;
  try {
    res = await fetch(target, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    throw new Error(clean(`${c.kind === 'ntfy' ? 'ntfy' : 'Discord'} at ${u.origin} could not be reached: ${cause?.code ?? cause?.message ?? errorMessage(err)}`));
  }
  if (res.status < 200 || res.status >= 300) {
    // Only the service's short reason (ntfy's "error", Discord's "message"), never the whole answer.
    let t = '';
    try {
      const j = JSON.parse(await res.text()) as { error?: unknown; message?: unknown };
      t = String(j.error ?? j.message ?? '').replace(/\s+/g, ' ').slice(0, 120);
    } catch { /* not JSON: the status says enough */ }
    throw new Error(clean(`${c.kind === 'ntfy' ? 'ntfy' : 'Discord'} at ${u.origin} answered HTTP ${res.status}${res.status >= 300 && res.status < 400 ? ' (a redirect; not followed)' : ''}${t ? `: ${t}` : ''}`));
  }
}

/** Settings' "Send a test". */
export async function testChannel(ctx: AppContext, userId: string, id: string): Promise<void> {
  const c = (await readAll(ctx)).find((x) => x.id === id);
  if (!c) throw new ChannelError('No such channel');
  try {
    await post(ctx, c, `${BRAND.name}: test notification`, `This is a test from ${BRAND.name}. Rollbacks, stopped jobs, approvals and the other events that are mailed at once will come here too.`, 'info', await readAll(ctx));
  } finally {
    await audit(ctx, { userId, action: 'channel.test', subjectType: 'settings', subjectId: id, details: {} });
  }
}

type Delivery = { status: 'sent' | 'failed' | 'retry'; attempts: number; at: string; error: string | null };

/**
 * The events mailed at once, to every channel that is on: grouped like mail, the same text. Only
 * events raised after a channel was added and in the last day; each retried with growing delays,
 * then given up. Runs beside the mail, whether or not mail is set up.
 */
export async function deliverChannels(ctx: AppContext): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  const all = await readAll(ctx);
  const channels = all.filter((c) => c.enabled);
  if (!channels.length) return out;
  const now = ctx.clock.now();
  const labelOf = await immediateLabel(ctx);
  // Only the events that may go out at once, newest first: older ones that were sent never crowd out a
  // new rollback (found in review: the oldest 500 of a busy day were read before filtering).
  const since = new Date(Math.max(now.getTime() - DAY, Math.min(...channels.map((c) => Date.parse(c.createdAt)))));
  const kinds = [...Object.keys(IMMEDIATE), ...Object.keys(FAILURES)];
  const recent = (await ctx.db.select().from(events)
    .where(and(gte(events.createdAt, since), or(inArray(events.type, kinds), eq(events.mailNow, true))))
    .orderBy(desc(events.createdAt)).limit(500)).reverse().filter((e) => labelOf(e));
  if (!recent.length) return out;
  const base = await mailBaseUrl(ctx);
  const jobIds = [...new Set(recent.map((e) => e.jobId).filter((x): x is string => !!x))];
  const jobRows = jobIds.length ? await ctx.db.select({ id: jobs.id, params: jobs.params }).from(jobs).where(inArray(jobs.id, jobIds)) : [];
  const secretValues = jobRows.flatMap((j) => Object.values(openJobSecrets(ctx, j)));
  for (const c of channels) {
    const due = recent.filter((e) => {
      if (e.createdAt.getTime() < Date.parse(c.createdAt)) return false;
      const d = (e.channels as Record<string, Delivery>)[c.id];
      if (!d) return true;
      if (d.status !== 'retry') return false;
      return now.getTime() - Date.parse(d.at) >= 60_000 * 2 ** Math.max(0, d.attempts - 1);
    });
    const groups = new Map<string, typeof due>();
    for (const e of due) groups.set(labelOf(e)!, [...(groups.get(labelOf(e)!) ?? []), e]);
    for (const [label, group] of groups) {
      const m = composeEventMail(group, label, base, { footer: false });
      const severity = group.some((e) => e.severity === 'critical') ? 'critical' : group.some((e) => e.severity === 'warning') ? 'warning' : 'info';
      let d: (e: (typeof group)[number]) => Delivery;
      try {
        await post(ctx, c, redactSecrets(redactValues(m.subject, secretValues)), redactSecrets(redactValues(`${m.text}\n\n${BRAND.name}${base ? `: ${base}/` : ''}`, secretValues)), severity, all);
        d = (e) => ({ status: 'sent', attempts: ((e.channels as Record<string, Delivery>)[c.id]?.attempts ?? 0) + 1, at: now.toISOString(), error: null });
        out.sent += group.length;
      } catch (err) {
        const message = errorMessage(err).slice(0, 300);
        d = (e) => {
          const attempts = ((e.channels as Record<string, Delivery>)[c.id]?.attempts ?? 0) + 1;
          return { status: attempts >= MAX_ATTEMPTS ? 'failed' : 'retry', attempts, at: now.toISOString(), error: message };
        };
        ctx.log.warn('notification channel failed', { channel: c.name, kind: c.kind, err: message });
        out.failed += group.length;
      }
      for (const e of group) {
        // Merged in the database: another channel's record of the same event stays (found in a test).
        await ctx.db.update(events).set({ channels: sql`${events.channels} || ${JSON.stringify({ [c.id]: d(e) })}::jsonb` }).where(eq(events.id, e.id));
      }
    }
  }
  return out;
}

/** The last deliveries per channel, for Settings: what was sent, what failed and why. */
export async function channelDeliveries(ctx: AppContext): Promise<Record<string, Array<{ title: string; status: string; at: string; error: string | null }>>> {
  const out: Record<string, Array<{ title: string; status: string; at: string; error: string | null }>> = {};
  const rows = await ctx.db.select({ title: events.title, channels: events.channels }).from(events)
    .where(gte(events.createdAt, new Date(ctx.clock.now().getTime() - 7 * DAY))).orderBy(asc(events.createdAt)).limit(500);
  for (const r of rows) {
    for (const [id, d] of Object.entries(r.channels as Record<string, Delivery>)) {
      (out[id] ??= []).push({ title: r.title, status: d.status, at: d.at, error: d.error });
    }
  }
  for (const id of Object.keys(out)) out[id] = out[id].slice(-10).reverse();
  return out;
}
