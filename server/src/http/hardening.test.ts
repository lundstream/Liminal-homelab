// Item 12: rate-limited sign-in, setup and password change; every successful
// change leaves an audit entry with its user; the audit log API. Item 57: the
// checks apply to the route matched, however its path was escaped.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { buildApp } from './app';
import { ensureSetupToken } from '../auth/sessions';
import { auditLog, users } from '../db/schema';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let token = '';
const PASSWORD = 'correct horse battery';

const post = (url: string, payload: unknown, ip = '10.0.0.1', withCookie = false) =>
  app.inject({ method: 'POST', url, remoteAddress: ip, headers: { 'x-liminal': '1', ...(withCookie ? { cookie } : {}) }, payload: payload as object });
const login = (password: string, ip = '10.0.0.1', username = 'owner') => post('/api/v1/auth/login', { username, password }, ip);

before(async () => {
  ctx = await createTestContext();
  app = await buildApp(ctx, { logger: false });
  // A route that changes something but writes no audit entry of its own.
  app.post('/api/v1/test/unaudited/:thing', async () => ({ ok: true }));
  token = ensureSetupToken(ctx.cfg.dataDir);
});
after(async () => {
  await app.close();
  await ctx.close();
});

test('guessing the setup token is cut off', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await post('/api/v1/auth/setup', { token: `wrong-${i}`, username: 'owner', password: PASSWORD })).statusCode, 403);
  const limited = await post('/api/v1/auth/setup', { token, username: 'owner', password: PASSWORD });
  assert.equal(limited.statusCode, 429);
  // Another address is not affected, and the window ends.
  ctx.clock.advance(15 * 60_000);
  const ok = await post('/api/v1/auth/setup', { token, username: 'owner', password: PASSWORD });
  assert.equal(ok.statusCode, 200, ok.body);
  cookie = String(ok.headers['set-cookie']).split(';')[0];
});

test('five failed sign-ins from one address lock it out for the window, even with the right password', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('wrong password')).statusCode, 401);
  const limited = await login(PASSWORD);
  assert.equal(limited.statusCode, 429);
  assert.match(limited.json().error, /Too many failed attempts\. Try again in 15 minute/);
  assert.ok(Number(limited.headers['retry-after']) > 0);
  // Another address can still sign in.
  assert.equal((await login(PASSWORD, '10.0.0.2')).statusCode, 200);
  ctx.clock.advance(15 * 60_000);
  assert.equal((await login(PASSWORD)).statusCode, 200);
  const failed = await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'auth.login_failed'));
  assert.equal(failed.length, 5);
  assert.equal(failed.at(-1)!.details?.limited, true);
});

test('a successful sign-in clears the count; failures across addresses delay the user name for clients without a device cookie', async () => {
  for (let i = 0; i < 4; i++) await login('wrong password', '10.0.1.1');
  assert.equal((await login(PASSWORD, '10.0.1.1')).statusCode, 200);
  for (let i = 0; i < 4; i++) assert.equal((await login('wrong password', '10.0.1.1')).statusCode, 401);

  ctx.clock.advance(15 * 60_000);
  // Item 55 replaced D-103's 15-minute lock of the user name: five free, then a short delay that grows
  // (http/signin.test.ts has the rest: its cap, and that a device the owner signed in from is not delayed).
  for (let i = 0; i < 6; i++) assert.equal((await login('wrong password', `10.0.2.${i}`)).statusCode, 401);
  const delayed = await login(PASSWORD, '10.0.3.1');
  assert.equal(delayed.statusCode, 429, 'a client without a device cookie waits');
  assert.equal(delayed.headers['retry-after'], '30');
  ctx.clock.advance(15 * 60_000);
});

test('the current password cannot be guessed through the change form', async () => {
  const s = await login(PASSWORD, '10.0.4.1');
  cookie = String(s.headers['set-cookie']).split(';')[0];
  for (let i = 0; i < 5; i++) {
    assert.equal((await post('/api/v1/auth/password', { currentPassword: 'nope', newPassword: 'another long password 1' }, '10.0.4.1', true)).statusCode, 403);
  }
  assert.equal((await post('/api/v1/auth/password', { currentPassword: PASSWORD, newPassword: 'another long password 1' }, '10.0.4.1', true)).statusCode, 429);
});

test('a change without its own audit entry still leaves one, with the user and the route', async () => {
  const before = await ctx.db.select().from(auditLog);
  const res = await post('/api/v1/test/unaudited/abc', {}, '10.0.4.1', true);
  assert.equal(res.statusCode, 200);
  // The entry is written once the response has gone out (onResponse), so wait for it.
  let added: Array<typeof auditLog.$inferSelect> = [];
  for (let i = 0; i < 40 && !added.length; i++) {
    await new Promise((r) => setTimeout(r, 25));
    added = (await ctx.db.select().from(auditLog)).filter((a) => !before.some((b) => b.id === a.id));
  }
  assert.equal(added.length, 1);
  const [owner] = await ctx.db.select().from(users).where(eq(users.username, 'owner'));
  assert.equal(added[0].action, 'api.post');
  assert.equal(added[0].userId, owner.id);
  assert.equal(added[0].subjectId, '/api/v1/test/unaudited/:thing');
  assert.deepEqual(added[0].details, { status: 200, params: { thing: 'abc' } });

  // A route that writes its own entry gets no second one.
  const n = (await ctx.db.select().from(auditLog)).length;
  const put = await app.inject({ method: 'PUT', url: '/api/v1/settings/general', remoteAddress: '10.0.4.1', headers: { 'x-liminal': '1', cookie }, payload: { 'scan.intervalHours': 12 } });
  assert.equal(put.statusCode, 200, put.body);
  await new Promise((r) => setTimeout(r, 300));
  const latest = (await ctx.db.select().from(auditLog)).slice(n);
  assert.deepEqual(latest.map((a) => a.action), ['settings.general']);
});

test('the audit log lists entries newest first, by kind, page by page', async () => {
  const get = (q: string) => app.inject({ method: 'GET', url: `/api/v1/audit${q}`, headers: { cookie } });
  const all = (await get('?limit=3')).json();
  assert.equal(all.entries.length, 3);
  assert.equal(all.more, true);
  assert.ok(all.entries[0].id > all.entries[1].id);
  const older = (await get(`?limit=3&before=${all.entries[2].id}`)).json();
  assert.ok(older.entries.every((e: { id: number }) => e.id < all.entries[2].id));
  const auth = (await get('?action=auth.')).json();
  assert.ok(auth.entries.length > 0);
  assert.ok(auth.entries.every((e: { action: string }) => e.action.startsWith('auth.')));
  assert.ok(auth.entries.some((e: { username: string | null }) => e.username === 'owner'));
  assert.equal((await get('?action=bad%27')).statusCode, 400);
});

test('an escaped address that runs an API route gets the same checks (found by the public demo\'s attack, item 57)', async () => {
  // The router decodes %61 to "a": these run /api/v1/audit and /api/v1/targets. Before the fix the first answered 200
  // with the audit log to anyone, and the second skipped the X-Liminal check.
  for (const url of ['/%61pi/v1/audit', '/api/v1/%61udit', '/%61%70%69/v1/targets']) {
    assert.equal((await app.inject({ method: 'GET', url })).statusCode, 401, url);
  }
  assert.equal((await app.inject({ method: 'POST', url: '/%61pi/v1/targets', payload: {} })).statusCode, 403, 'a change without the header');
  assert.equal((await app.inject({ method: 'GET', url: '/%61pi/v1/audit', headers: { cookie } })).statusCode, 200, 'with a session it is the same route');
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/heal%74h' })).statusCode, 200, 'a public route stays public');
});

test('paths from before /api/v1 answer 404, with or without a session', async () => {
  assert.equal((await app.inject({ method: 'GET', url: '/api/health' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/jobs', headers: { cookie } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', payload: {} })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/health' })).statusCode, 200);
});

test('a percent-escaped path reaches its route with every check: no session, no read; no header, no change', async () => {
  // Found in item 57: the router decodes `%61` to `a`, and the checks looked at the raw URL only, so
  // `/%61pi/v1/audit` answered the audit log without a session.
  for (const url of ['/%61pi/v1/audit', '/%61%70%69/v1/audit', '/api/v1/%61udit', '/%61pi/v1/targets', '/%61pi/v1/credentials', '/%61pi/v1/jobs']) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 401, `${url}: ${res.body.slice(0, 120)}`);
  }
  const noHeader = await app.inject({ method: 'PUT', url: '/%61pi/v1/settings/general', headers: { cookie }, payload: { 'scan.intervalHours': 13 } });
  assert.equal(noHeader.statusCode, 403, 'the X-Liminal check applies too');
  assert.equal(noHeader.json().error, 'Missing X-Liminal header');
  // With a session it is the same route, answered as usual; a public route stays public.
  assert.equal((await app.inject({ method: 'GET', url: '/%61pi/v1/audit?limit=1', headers: { cookie } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/%61pi/v1/health' })).statusCode, 200);
});
