import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { buildApp } from './app';
import { ensureSetupToken } from '../auth/sessions';
import { auditLog } from '../db/schema';

let ctx: TestContext;
let app: FastifyInstance;
const H = { 'x-liminal': '1' };

before(async () => {
  ctx = await createTestContext();
  app = await buildApp(ctx, { logger: false });
});
after(async () => {
  await app.close();
  await ctx.close();
});

function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : String(raw);
  return first.split(';')[0];
}

test('setup requires the setup token and creates the admin', async () => {
  const state = await app.inject({ method: 'GET', url: '/api/v1/auth/state' });
  assert.equal(state.json().setupRequired, true);

  const token = ensureSetupToken(ctx.cfg.dataDir);
  const bad = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: H, payload: { token: 'nope', username: 'owner', password: 'correct horse battery' } });
  assert.equal(bad.statusCode, 403);

  const weak = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: H, payload: { token, username: 'owner', password: 'short' } });
  assert.equal(weak.statusCode, 400);

  const ok = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: H, payload: { token, username: 'owner', password: 'correct horse battery' } });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.ok(cookieFrom(ok).startsWith('liminal_session='));

  const again = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: H, payload: { token, username: 'intruder', password: 'correct horse battery' } });
  assert.equal(again.statusCode, 409);
});

test('protected routes need a session; mutations need the X-Liminal header', async () => {
  const anon = await app.inject({ method: 'POST', url: '/api/v1/auth/password', headers: H, payload: {} });
  assert.equal(anon.statusCode, 401);

  const noHeader = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'owner', password: 'correct horse battery' } });
  assert.equal(noHeader.statusCode, 403);
});

test('login, wrong password, logout', async () => {
  const wrong = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: H, payload: { username: 'owner', password: 'wrong password!!' } });
  assert.equal(wrong.statusCode, 401);

  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: H, payload: { username: 'OWNER', password: 'correct horse battery' } });
  assert.equal(res.statusCode, 200);
  const cookie = cookieFrom(res);

  const state = await app.inject({ method: 'GET', url: '/api/v1/auth/state', headers: { cookie } });
  assert.equal(state.json().user.username, 'owner');

  await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { ...H, cookie } });
  const after = await app.inject({ method: 'GET', url: '/api/v1/auth/state', headers: { cookie } });
  assert.equal(after.json().user, null);

  const actions = (await ctx.db.select().from(auditLog)).map((a) => a.action);
  assert.ok(actions.includes('auth.login_failed'));
  assert.ok(actions.includes('auth.login'));
  assert.ok(actions.includes('auth.logout'));
  // Every user-initiated audit row carries the user id.
  const login = (await ctx.db.select().from(auditLog)).find((a) => a.action === 'auth.login');
  assert.ok(login?.userId);
});
