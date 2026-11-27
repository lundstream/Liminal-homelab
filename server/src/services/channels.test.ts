// Item 42: ntfy and Discord next to mail. The same events as immediate mail, the same words; the
// address is a secret (sealed, never returned, never in an error or a log); failures retried, then
// given up; a redirect not followed; Discord mentions switched off. fetch is replaced: nothing leaves.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { events, settings, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { emitEvent } from '../jobs/engine';
import { checkChannelUrl, ChannelError, deliverChannels } from './channels';
import { composeEventMail } from './notify';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
const sent: Array<{ url: string; body: any; headers: Record<string, string>; redirect?: string }> = [];
let answer: () => Response = () => new Response('{}', { status: 200 });
const realFetch = globalThis.fetch;
const NTFY = 'https://ntfy.example.org/liminal-7f3a9c';
const DISCORD = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789_-ABCD';

before(async () => {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')), headers: init?.headers as Record<string, string>, redirect: init?.redirect });
    return answer();
  }) as typeof fetch;
  ctx = await createTestContext();
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
});
after(async () => {
  globalThis.fetch = realFetch;
  await app.close();
  await ctx.close();
});
beforeEach(() => { sent.length = 0; answer = () => new Response('{}', { status: 200 }); });
const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

test('addresses: Discord only its own https webhooks; ntfy over https, or http on the own network', () => {
  for (const bad of ['http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz', 'https://evil.example/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz', 'https://discord.com/api/other/1/2', 'javascript:alert(1)']) {
    assert.throws(() => checkChannelUrl('discord', bad), ChannelError, bad);
  }
  for (const bad of ['http://ntfy.sh/topic', 'https://ntfy.sh/', 'https://u:p@ntfy.sh/topic', 'https://ntfy.sh/topic?x=1', 'ftp://ntfy.lan/topic']) {
    assert.throws(() => checkChannelUrl('ntfy', bad), ChannelError, bad);
  }
  assert.deepEqual(checkChannelUrl('ntfy', 'http://192.168.1.220:8090/lab-topic'), { url: 'http://192.168.1.220:8090/lab-topic', hint: 'http://192.168.1.220:8090/…' });
  assert.equal(checkChannelUrl('discord', DISCORD).hint, 'https://discord.com/…');
});

test('the address is sealed and never comes back; only its origin is shown', async () => {
  assert.equal((await call('POST', '/api/v1/channels', { kind: 'ntfy', name: 'Phone', url: NTFY, token: 'tk_secret_token_42' })).statusCode, 200);
  assert.equal((await call('POST', '/api/v1/channels', { kind: 'discord', name: 'Homelab', url: DISCORD })).statusCode, 200);
  const r = await call('GET', '/api/v1/channels');
  assert.ok(!r.body.includes('liminal-7f3a9c') && !r.body.includes('abcdefghijklmnop') && !r.body.includes('tk_secret'), r.body);
  assert.deepEqual(r.json().channels.map((c: { hint: string }) => c.hint), ['https://ntfy.example.org/…', 'https://discord.com/…']);
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, 'notify.channels'));
  assert.ok(!JSON.stringify(row.value).includes('liminal-7f3a9c'), 'sealed at rest');
  const audits = await ctx.db.execute(`select details::text as d from audit_log where action = 'channel.add'` as never);
  assert.ok(!JSON.stringify(audits).includes('liminal-7f3a9c'), 'not in the audit log either');
});

test('the events mailed at once go to every channel, with the mail\'s words; older events do not', async () => {
  ctx.clock.advance(1000);
  await emitEvent(ctx, { type: 'rollback_performed', severity: 'critical', title: 'lab-linux: update rolled back', body: 'The health check failed; rolled back to snapshot liminal_x. Tell @everyone.' });
  await emitEvent(ctx, { type: 'job_succeeded', severity: 'info', title: 'not an immediate event', body: 'x' });
  const r = await deliverChannels(ctx);
  assert.deepEqual(r, { sent: 2, failed: 0 });
  const ntfy = sent.find((s) => s.url.startsWith('https://ntfy.example.org'))!;
  assert.equal(ntfy.url, 'https://ntfy.example.org/', 'JSON publishing to the server, the topic in the body');
  assert.equal(ntfy.body.topic, 'liminal-7f3a9c');
  assert.equal(ntfy.body.title, 'lab-linux: update rolled back');
  assert.equal(ntfy.body.priority, 5);
  assert.equal(ntfy.headers.authorization, 'Bearer tk_secret_token_42');
  assert.equal(ntfy.redirect, 'manual', 'a redirect is never followed');
  const [e] = await ctx.db.select().from(events).where(eq(events.type, 'rollback_performed'));
  const mail = composeEventMail([e], 'updates rolled back', '', { footer: false });
  assert.ok(ntfy.body.message.startsWith(mail.text.trim()), 'the same words as the mail');
  const discord = sent.find((s) => s.url.startsWith('https://discord.com'))!;
  assert.ok(discord.body.content.startsWith('**lab-linux: update rolled back**\nlab-linux: update rolled back\n\nThe health check failed'));
  assert.deepEqual(discord.body.allowed_mentions, { parse: [] }, '@everyone pings no one');
  // Delivered once: nothing again on the next round.
  sent.length = 0;
  assert.deepEqual(await deliverChannels(ctx), { sent: 0, failed: 0 });
  assert.equal(sent.length, 0);
});

test('a failure is retried with growing delays, then given up; the address is in no error and no log', async () => {
  answer = () => new Response('{"error":"forbidden for liminal-7f3a9c"}', { status: 403 });
  ctx.clock.advance(1000);
  await emitEvent(ctx, { type: 'approval_needed', severity: 'warning', title: 'A job waits for your approval', body: 'lab-win: patch' });
  let r = await deliverChannels(ctx);
  assert.equal(r.failed, 2);
  const [e] = await ctx.db.select().from(events).where(eq(events.type, 'approval_needed'));
  const d = Object.values(e.channels as Record<string, { status: string; error: string }>);
  assert.ok(d.every((x) => x.status === 'retry'));
  const errors = d.map((x) => x.error).join(' ');
  assert.match(errors, /ntfy at https:\/\/ntfy\.example\.org answered HTTP 403/);
  assert.ok(!errors.includes('liminal-7f3a9c') && !errors.includes('abcdefghijklmnop'), errors);
  assert.ok(!JSON.stringify(ctx.log.lines ?? []).includes('liminal-7f3a9c'), 'not in the log');
  r = await deliverChannels(ctx);
  assert.equal(r.failed, 0, 'waits a minute before trying again');
  for (let i = 0; i < 8; i++) { ctx.clock.advance(40 * 60_000); await deliverChannels(ctx); }
  const [after] = await ctx.db.select().from(events).where(eq(events.id, e.id));
  assert.ok(Object.values(after.channels as Record<string, { status: string }>).every((x) => x.status === 'failed'), 'given up after six tries');

  answer = () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } });
  ctx.clock.advance(1000);
  await emitEvent(ctx, { type: 'deadline_missed', severity: 'warning', title: 'Deadline missed', body: 'x' });
  await deliverChannels(ctx);
  const [dl] = await ctx.db.select().from(events).where(eq(events.type, 'deadline_missed'));
  assert.match(Object.values(dl.channels as Record<string, { error: string }>)[0].error, /HTTP 302 \(a redirect; not followed\)/);
});

test('a channel switched off gets nothing; removed, it is gone', async () => {
  const list = (await call('GET', '/api/v1/channels')).json().channels as Array<{ id: string }>;
  for (const c of list) assert.equal((await call('PUT', `/api/v1/channels/${c.id}`, { enabled: false })).statusCode, 200);
  ctx.clock.advance(1000);
  await emitEvent(ctx, { type: 'target_unreachable', severity: 'critical', title: 'pve: unreachable', body: 'x' });
  sent.length = 0;
  assert.deepEqual(await deliverChannels(ctx), { sent: 0, failed: 0 });
  assert.equal(sent.length, 0);
  for (const c of list) assert.equal((await call('DELETE', `/api/v1/channels/${c.id}`)).statusCode, 200);
  assert.deepEqual((await call('GET', '/api/v1/channels')).json().channels, []);
  void users;
});
test('a busy day never crowds out a new event (found in review)', async () => {
  const ch = (await call('POST', '/api/v1/channels', { kind: 'ntfy', name: 'Busy', url: 'https://ntfy.example.org/busy-topic' })).json().channel;
  ctx.clock.advance(60_000);
  // 550 events of the day, all delivered already, and many that are never sent at once.
  const at = ctx.clock.now();
  const done = { [ch.id]: { status: 'sent' as const, attempts: 1, at: at.toISOString(), error: null } };
  await ctx.db.insert(events).values(Array.from({ length: 550 }, (_, i) => ({ type: 'rollback_performed', severity: 'critical' as const, title: `old ${i}`, body: 'x', createdAt: new Date(at.getTime() + i), channels: done })));
  await ctx.db.insert(events).values(Array.from({ length: 300 }, (_, i) => ({ type: 'job_succeeded', severity: 'info' as const, title: `fine ${i}`, body: 'x', createdAt: new Date(at.getTime() + 600 + i) })));
  ctx.clock.advance(60_000);
  await emitEvent(ctx, { type: 'rollback_performed', severity: 'critical', title: 'the new rollback', body: 'x' });
  sent.length = 0;
  const r = await deliverChannels(ctx);
  assert.equal(r.sent, 1);
  assert.equal(sent[0].body.title, 'the new rollback');
  await call('DELETE', `/api/v1/channels/${ch.id}`);
});
