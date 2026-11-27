// Item 55: signing in to a tool that holds the keys to every machine. The second factor (set up, sign-in
// with a code and with a recovery code), the step-up guard on every route of its table and its five
// minutes, the tripwire for a secret stored outside the table, sessions, the sign-in log, the device-cookie
// throttle and the console's way back in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { createTestContext, TEST_DATABASE_URL, type TestContext } from '../test/helpers';
import { buildApp } from './app';
import { ensureSetupToken } from '../auth/sessions';
import { auditLog, recoveryCodes, sessions, settings, signIns, users } from '../db/schema';
import { software } from '../modules/software';
import { base32Decode, hotp, totpAt, totpStep } from '../auth/totp';
import { STEP_UP_CODE, STEP_UP_ROUTES } from '../auth/step-up';
import { pruneSignIns } from '../auth/signin-log';
import { disableSecondFactorFromConsole } from '../auth/console';
import { DEVICE_COOKIE } from '../auth/devices';

let ctx: TestContext;
let app: FastifyInstance;
const PASSWORD = 'correct horse battery';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0';
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A browser: an address, a user agent and a cookie jar. */
class Browser {
  jar = new Map<string, string>();
  constructor(public ip: string, public ua = FIREFOX) {}
  async req(method: Method, url: string, payload?: unknown): Promise<LightMyRequestResponse> {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.inject({
      method, url, remoteAddress: this.ip, payload: payload as object,
      headers: { 'x-liminal': '1', 'user-agent': this.ua, ...(cookie ? { cookie } : {}) },
    });
    const raw = res.headers['set-cookie'];
    for (const c of raw ? (Array.isArray(raw) ? raw : [raw]) : []) {
      const [kv] = c.split(';');
      const at = kv.indexOf('=');
      const name = kv.slice(0, at).trim();
      const value = kv.slice(at + 1);
      if (!value || /max-age=0/i.test(c)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return res;
  }
  signedIn() {
    return this.req('GET', '/api/v1/auth/state').then((r) => r.json().user !== null);
  }
}

const owner = new Browser('10.5.0.1');
let secret: Buffer;
let wrongPasswordBody = '';
let recovery: string[] = [];

const codeNow = () => totpAt(secret, ctx.clock.now().getTime());
const nextStep = () => ctx.clock.advance(30_000);

/** Password, then (when asked) the code: returns the last response. */
async function signIn(b: Browser, opts: { password?: string; username?: string; code?: string | (() => string) } = {}) {
  const res = await b.req('POST', '/api/v1/auth/login', { username: opts.username ?? 'owner', password: opts.password ?? PASSWORD });
  if (res.statusCode !== 200 || !res.json().secondFactor) return res;
  const code = typeof opts.code === 'function' ? opts.code() : opts.code ?? codeNow();
  return b.req('POST', '/api/v1/auth/login/code', { challenge: res.json().challenge, code });
}

async function logRows() {
  return ctx.db.select().from(signIns).orderBy(signIns.id);
}

before(async () => {
  // The software module is on, so its routes on the step-up table exist here (item 58).
  ctx = await createTestContext({}, [], [software]);
  await ctx.db.insert(settings).values({ key: 'modules.enabled', value: { software: true } });
  await ctx.modules.start();
  app = await buildApp(ctx, { logger: false });
  // Routes that store a secret without being on the step-up table (the tripwire's test), and one that only
  // moves an existing one.
  app.post('/api/v1/test/seal', async () => ({ sealed: ctx.box.seal('a new secret', 'test:1').length > 0 }));
  const existing = ctx.box.seal('kept', 'test:a');
  app.post('/api/v1/test/reseal', async () => ({ moved: ctx.box.open(ctx.box.reseal(existing, 'test:a', 'test:b'), 'test:b') === 'kept' }));
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await owner.req('POST', '/api/v1/auth/setup', { token, username: 'owner', password: PASSWORD });
  assert.equal(res.statusCode, 200, res.body);
});
after(async () => {
  await app.close();
  await ctx.close();
});

test('without a second factor sign-in is one step; the browser gets a device cookie; the log has every attempt', async () => {
  assert.ok(owner.jar.has(DEVICE_COOKIE), 'setup makes the first browser a device');
  const wrong = await owner.req('POST', '/api/v1/auth/login', { username: 'owner', password: 'not the password' });
  assert.equal(wrong.statusCode, 401);
  wrongPasswordBody = wrong.body;
  const unknown = await new Browser('10.5.0.2').req('POST', '/api/v1/auth/login', { username: 'Somebody-Else', password: 'not the password' });
  assert.equal(unknown.body, wrongPasswordBody, 'an unknown user name answers the same');
  const ok = await signIn(owner);
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().user.username, 'owner');
  const rows = await logRows();
  // The first-run setup signed the owner in too.
  assert.deepEqual(rows.map((r) => r.result), ['success', 'wrong_password', 'unknown_user', 'success']);
  assert.equal(rows[2].username, 'Somebody-Else', 'the name as typed');
  assert.equal(rows[3].browser, 'Firefox 133 on Linux');
  assert.equal(rows[3].ip, '10.5.0.1');
  assert.ok(rows[3].sessionId, 'the sign-in names the session it made');
});

test('the second factor is set up from Settings: a QR code and the secret once, switched on only by a current code', async () => {
  const other = new Browser('10.5.0.9', EDGE);
  assert.equal((await signIn(other)).statusCode, 200);
  assert.equal((await owner.req('GET', '/api/v1/auth/second-factor')).json().enabled, false);

  const start = await owner.req('POST', '/api/v1/auth/second-factor/setup', { password: PASSWORD });
  assert.equal(start.statusCode, 200, start.body);
  const s = start.json();
  assert.match(s.secret, /^[A-Z2-7]{32}$/);
  assert.ok(s.uri.startsWith(`otpauth://totp/`) && s.uri.includes(`secret=${s.secret}`) && s.uri.includes(':owner?'));
  assert.ok(s.qr.length >= 21 && s.qr.every((row: string) => row.length === s.qr.length && /^[01]+$/.test(row)), 'a square matrix');
  secret = base32Decode(s.secret);
  // Sealed like the other secrets, bound to its user.
  const [row] = await ctx.db.select().from(users).where(eq(users.username, 'owner'));
  assert.ok(row.totpSecret?.startsWith('v1.') && !row.totpSecret.includes(s.secret));
  assert.equal(ctx.box.open(row.totpSecret!, `user:${row.id}:totp`), s.secret);
  assert.throws(() => ctx.box.open(row.totpSecret!, 'user:someone-else:totp'));
  // Not on yet: the next sign-in needs no code, and the state says it waits.
  assert.equal((await owner.req('GET', '/api/v1/auth/second-factor')).json().pending, true);
  assert.equal((await signIn(new Browser('10.5.0.3'))).json().user.username, 'owner');

  const bad = await owner.req('POST', '/api/v1/auth/second-factor/enable', { code: '000000' === codeNow() ? '111111' : '000000' });
  assert.equal(bad.statusCode, 403);
  assert.equal((await owner.req('GET', '/api/v1/auth/second-factor')).json().enabled, false);

  const on = await owner.req('POST', '/api/v1/auth/second-factor/enable', { code: codeNow() });
  assert.equal(on.statusCode, 200, on.body);
  recovery = on.json().recoveryCodes;
  assert.equal(recovery.length, 10);
  assert.ok(recovery.every((c) => /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(c)));
  assert.equal(new Set(recovery).size, 10);
  assert.ok(on.json().otherSessionsEnded >= 2, 'sessions opened with the password alone end');
  assert.equal(await other.signedIn(), false);
  assert.equal(await owner.signedIn(), true, 'this one stays');
  // Only an HMAC of each recovery code is kept.
  const stored = await ctx.db.select().from(recoveryCodes).where(eq(recoveryCodes.userId, row.id));
  assert.equal(stored.length, 10);
  assert.ok(stored.every((r) => !recovery.some((c) => r.codeHash.includes(c.replace(/-/g, '')))));
  const state = (await owner.req('GET', '/api/v1/auth/second-factor')).json();
  assert.deepEqual([state.enabled, state.pending, state.recoveryCodesLeft], [true, false, 10]);
  // Set up again while it is on: refused (turn it off first). The code just typed counts as this session's
  // step-up, so the answer is the conflict, not a request for a code.
  assert.equal((await owner.req('POST', '/api/v1/auth/second-factor/setup', { password: PASSWORD })).statusCode, 409);
  assert.ok((await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'auth.second_factor_enabled'))).length === 1);
});

test('the code is asked only after the right password; a wrong password answers exactly as before', async () => {
  nextStep(); // the code typed to switch it on was this step's
  const b = new Browser('10.5.1.1');
  const wrong = await b.req('POST', '/api/v1/auth/login', { username: 'owner', password: 'not the password' });
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.body, wrongPasswordBody, 'nothing tells an attacker that a code would come next');
  const unknown = await b.req('POST', '/api/v1/auth/login', { username: 'nobody', password: 'not the password' });
  assert.equal(unknown.body, wrongPasswordBody);

  const step1 = await b.req('POST', '/api/v1/auth/login', { username: 'owner', password: PASSWORD });
  assert.equal(step1.statusCode, 200);
  assert.equal(step1.json().secondFactor, true);
  assert.equal(step1.json().user, undefined);
  assert.equal(b.jar.has('liminal_session'), false, 'no session before the code');
  const challenge = step1.json().challenge;
  const badCode = await b.req('POST', '/api/v1/auth/login/code', { challenge, code: codeNow() === '123456' ? '654321' : '123456' });
  assert.equal(badCode.statusCode, 401);
  assert.match(badCode.json().error, /Wrong code/);
  const good = await b.req('POST', '/api/v1/auth/login/code', { challenge, code: codeNow() });
  assert.equal(good.statusCode, 200, good.body);
  assert.equal(good.json().user.username, 'owner');
  assert.equal(await b.signedIn(), true);
  // The same code (the same step) never twice, even on a new challenge from the right password.
  const replay = await signIn(new Browser('10.5.1.2'), { code: codeNow() });
  assert.equal(replay.statusCode, 401, 'the step was used');
  // The next step works; one step back is still accepted once it is newer than the last used one.
  ctx.clock.advance(60_000);
  const back = await signIn(new Browser('10.5.1.3'), { code: () => hotp(secret, totpStep(ctx.clock.now().getTime()) - 1) });
  assert.equal(back.statusCode, 200, back.body);
  const twoBack = await signIn(new Browser('10.5.1.4'), { code: () => hotp(secret, totpStep(ctx.clock.now().getTime()) - 2) });
  assert.equal(twoBack.statusCode, 401, 'two steps back is too old');
  // One row per sign-in that reached the code (asked, then how it ended), one per wrong code.
  const results = (await logRows()).filter((r) => r.ip?.startsWith('10.5.1.')).map((r) => r.result);
  assert.deepEqual(results, ['wrong_password', 'unknown_user', 'success', 'wrong_code', 'code_asked', 'wrong_code', 'success', 'code_asked', 'wrong_code']);
});

test('a recovery code signs in once, typed any way, and only once', async () => {
  nextStep();
  const b = new Browser('10.5.2.1');
  const typed = ` ${recovery[0].toLowerCase().replace(/-/g, ' ')} `;
  const res = await signIn(b, { code: typed });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().recoveryCodesLeft, 9);
  const again = await signIn(new Browser('10.5.2.2'), { code: recovery[0] });
  assert.equal(again.statusCode, 401);
  const rows = (await logRows()).filter((r) => r.ip?.startsWith('10.5.2.'));
  assert.deepEqual(rows.map((r) => r.result), ['recovery_code', 'code_asked', 'wrong_code']);
  const login = (await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'auth.login'))).at(-1)!;
  assert.deepEqual(login.details, { secondFactor: 'recovery code' });
});

test('a code challenge ends after five wrong codes, after five minutes, and when used from another address', async () => {
  nextStep();
  const b = new Browser('10.5.3.1');
  // A browser the owner signed in from, so its wrong codes spend its own budget, not the user name's.
  assert.equal((await signIn(b)).statusCode, 200);
  await b.req('POST', '/api/v1/auth/logout');
  nextStep();
  const start = async () => (await b.req('POST', '/api/v1/auth/login', { username: 'owner', password: PASSWORD })).json().challenge as string;
  let challenge = await start();
  const wrongCode = () => (codeNow() === '000000' ? '111111' : '000000');
  for (let i = 1; i <= 5; i++) {
    const r = await b.req('POST', '/api/v1/auth/login/code', { challenge, code: wrongCode() });
    assert.equal(r.statusCode, 401);
    assert.equal(!!r.json().details?.restart, i === 5, `try ${i}`);
  }
  assert.equal((await b.req('POST', '/api/v1/auth/login/code', { challenge, code: codeNow() })).statusCode, 401);
  challenge = await start();
  ctx.clock.advance(5 * 60_000 + 1000);
  const late = await b.req('POST', '/api/v1/auth/login/code', { challenge, code: codeNow() });
  assert.equal(late.statusCode, 401);
  assert.equal(late.json().details?.restart, true);
  challenge = await start();
  const elsewhere = await new Browser('10.5.3.2').req('POST', '/api/v1/auth/login/code', { challenge, code: codeNow() });
  assert.equal(elsewhere.statusCode, 401);
  assert.equal((await b.req('POST', '/api/v1/auth/login/code', { challenge, code: codeNow() })).statusCode, 401, 'and it is gone');
  ctx.clock.advance(15 * 60_000);
});

const fill = (url: string) => url.replace(/:id\b/g, crypto.randomUUID()).replace(/:name\b/g, 'nvd');
const bodyFor = (url: string) =>
  url.startsWith('/api/v1/schedules') ? { secrets: { token: 'a long enough secret' } }
    : url.startsWith('/api/v1/scripts') ? { params: [{ name: 'token', secret: true, default: 'a secret default' }] }
      : {};
const isStepUp = (r: LightMyRequestResponse) => r.statusCode === 403 && r.json().code === STEP_UP_CODE;

test('every route on the step-up table asks again; a code counts five minutes, on that session only', async () => {
  nextStep();
  const a = new Browser('10.5.4.1');
  const other = new Browser('10.5.4.2', EDGE);
  assert.equal((await signIn(a)).statusCode, 200);
  nextStep();
  assert.equal((await signIn(other)).statusCode, 200);
  const routes = STEP_UP_ROUTES.filter((r) => !(r.method === 'DELETE' && r.url === '/api/v1/auth/second-factor'));
  for (const r of STEP_UP_ROUTES) {
    const res = await a.req(r.method, fill(r.url), r.method === 'DELETE' ? undefined : bodyFor(r.url));
    assert.ok(isStepUp(res), `${r.method} ${r.url}: ${res.statusCode} ${res.body}`);
    assert.match(res.json().error, /authenticator app/);
  }
  // A route whose rule looks at the body: without a secret it needs no code. A new script always does
  // (item 58: new code that runs as root), secret or not.
  assert.equal(isStepUp(await a.req('POST', '/api/v1/schedules', { name: 'x' })), false);
  assert.equal(isStepUp(await a.req('POST', '/api/v1/scripts', { name: 'x', params: [{ name: 'p', secret: true }] })), true);

  const wrong = await a.req('POST', '/api/v1/auth/step-up', { code: '999999' === codeNow() ? '888888' : '999999' });
  assert.equal(wrong.statusCode, 403);
  assert.equal(wrong.json().code, undefined, 'a wrong code is not a request for one');
  nextStep();
  const ok = await a.req('POST', '/api/v1/auth/step-up', { code: codeNow() });
  assert.equal(ok.statusCode, 200, ok.body);
  for (const r of routes) {
    const res = await a.req(r.method, fill(r.url), r.method === 'DELETE' ? undefined : bodyFor(r.url));
    assert.equal(isStepUp(res), false, `${r.method} ${r.url} after the code: ${res.body}`);
    if (r.url.endsWith('/recovery-codes')) recovery = res.json().recoveryCodes;
    const elsewhere = await other.req(r.method, fill(r.url), r.method === 'DELETE' ? undefined : bodyFor(r.url));
    assert.ok(isStepUp(elsewhere), `${r.method} ${r.url} on another session`);
  }
  ctx.clock.advance(4 * 60_000 + 50_000);
  assert.equal(isStepUp(await a.req('POST', '/api/v1/trust', {})), false, 'still inside the five minutes');
  ctx.clock.advance(15_000);
  for (const r of STEP_UP_ROUTES) {
    const res = await a.req(r.method, fill(r.url), r.method === 'DELETE' ? undefined : bodyFor(r.url));
    assert.ok(isStepUp(res), `${r.method} ${r.url} five minutes later`);
  }
  const audited = await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'auth.step_up'));
  assert.equal(audited.length, 1);
  assert.ok((await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'auth.step_up_failed'))).length >= 1);
});

test('a recovery code works for the step-up too, and new recovery codes replace the old ones', async () => {
  const a = new Browser('10.5.5.1');
  nextStep();
  assert.equal((await signIn(a)).statusCode, 200);
  const left = (await a.req('GET', '/api/v1/auth/second-factor')).json().recoveryCodesLeft as number;
  const up = await a.req('POST', '/api/v1/auth/step-up', { code: recovery[1] });
  assert.equal(up.statusCode, 200, up.body);
  assert.equal(up.json().recoveryCodesLeft, left - 1);
  const fresh = await a.req('POST', '/api/v1/auth/second-factor/recovery-codes');
  assert.equal(fresh.statusCode, 200, fresh.body);
  const next = fresh.json().recoveryCodes as string[];
  assert.equal(next.length, 10);
  assert.equal((await signIn(new Browser('10.5.5.2'), { code: recovery[2] })).statusCode, 401, 'an old code stopped working');
  recovery = next;
  assert.equal((await a.req('GET', '/api/v1/auth/second-factor')).json().recoveryCodesLeft, 10);
  ctx.clock.advance(15 * 60_000);
});

test('a secret stored by a request that is not on the step-up table is refused; moving one is not storing one', async () => {
  const res = await owner.req('POST', '/api/v1/test/seal', {});
  assert.equal(res.statusCode, 500);
  assert.ok(ctx.log.lines.some((l) => l.includes('/api/v1/test/seal stores a secret (test) but is not on the step-up table')), ctx.log.lines.slice(-3).join('\n'));
  const moved = await owner.req('POST', '/api/v1/test/reseal', {});
  assert.equal(moved.statusCode, 200, moved.body);
  assert.equal(moved.json().moved, true);
  // Outside a request (the seed, a migration, a job) the box seals as always.
  assert.ok(ctx.box.seal('x', 'test:2').startsWith('v1.'));
});

test('every box.seal in the code is accounted for, and every route that reaches one is on the step-up table', () => {
  // Where a new secret is sealed, and the routes that get there. A new call site fails this test until it is
  // added here, and its routes to the table in auth/step-up.ts.
  const EXPECTED: Record<string, { calls: number; routes: string[] }> = {
    'auth/second-factor.ts': { calls: 1, routes: ['POST /api/v1/auth/second-factor/setup'] },
    'modules/host.ts': { calls: 1, routes: ['PUT /api/v1/modules/:id/endpoints/:name'] },
    'services/backups.ts': { calls: 1, routes: ['PUT /api/v1/backups'] },
    'services/channels.ts': { calls: 2, routes: ['POST /api/v1/channels'] },
    'services/credentials.ts': { calls: 2, routes: ['POST /api/v1/credentials', 'PATCH /api/v1/credentials/:id', 'POST /api/v1/targets'] },
    'services/llm.ts': { calls: 1, routes: ['PUT /api/v1/settings/llm'] },
    'services/mail.ts': { calls: 1, routes: ['PUT /api/v1/settings/mail'] },
    'services/schedules.ts': { calls: 1, routes: ['POST /api/v1/schedules', 'PUT /api/v1/schedules/:id'] },
    'services/scripts.ts': { calls: 1, routes: ['POST /api/v1/scripts', 'POST /api/v1/scripts/:id/versions'] },
  };
  const root = path.resolve(import.meta.dirname, '..');
  const found: Record<string, number> = {};
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !p.includes(`${path.sep}test${path.sep}`)) {
        const rel = path.relative(root, p).split(path.sep).join('/');
        if (rel === 'lib/secretbox.ts') continue;
        const n = (fs.readFileSync(p, 'utf8').match(/\.(seal|sealJson)\(/g) ?? []).length;
        if (n) found[rel] = n;
      }
    }
  };
  walk(root);
  assert.deepEqual(found, Object.fromEntries(Object.entries(EXPECTED).map(([f, e]) => [f, e.calls])), 'a call to box.seal appeared or went: account for it here and in auth/step-up.ts');
  const table = new Set(STEP_UP_ROUTES.map((r) => `${r.method} ${r.url}`));
  for (const [file, e] of Object.entries(EXPECTED)) for (const r of e.routes) assert.ok(table.has(r), `${r} (seals in ${file}) is not on the step-up table`);
  // And every route on the table exists.
  for (const r of STEP_UP_ROUTES) assert.ok(app.hasRoute({ method: r.method, url: r.url }), `${r.method} ${r.url} is not a route`);
});

test('sessions: the list says which is this one; End ends one, End all others the rest', async () => {
  nextStep();
  const a = new Browser('10.5.6.1', EDGE);
  const b = new Browser('10.5.6.2');
  const c = new Browser('10.5.6.3');
  for (const x of [a, b, c]) {
    nextStep();
    assert.equal((await signIn(x)).statusCode, 200);
  }
  const list = (await a.req('GET', '/api/v1/auth/sessions')).json().sessions as Array<{ id: string; current: boolean; ip: string; browser: string; createdAt: string; lastSeenAt: string; hidden: boolean }>;
  const mine = list.filter((s) => s.current);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].browser, 'Edge 142 on Windows');
  assert.equal(mine[0].ip, '10.5.6.1');
  assert.ok(list.every((s) => s.createdAt && s.lastSeenAt && !s.hidden));
  assert.ok(!JSON.stringify(list).includes((await ctx.db.select().from(sessions))[0].id), 'never the token hash');
  const bId = list.find((s) => s.ip === '10.5.6.2')!.id;
  const end = await a.req('DELETE', `/api/v1/auth/sessions/${bId}`);
  assert.equal(end.statusCode, 200);
  assert.equal(end.json().current, false);
  assert.equal(await b.signedIn(), false);
  assert.equal(await c.signedIn(), true);
  assert.equal((await a.req('DELETE', `/api/v1/auth/sessions/${bId}`)).statusCode, 404);
  const others = await a.req('POST', '/api/v1/auth/sessions/end-others');
  assert.ok(others.json().ended >= 1);
  assert.equal(await c.signedIn(), false);
  assert.equal(await owner.signedIn(), false);
  assert.equal(await a.signedIn(), true);
  const left = (await a.req('GET', '/api/v1/auth/sessions')).json().sessions;
  assert.equal(left.length, 1);
  // Ending this one is signing out.
  const self = await a.req('DELETE', `/api/v1/auth/sessions/${left[0].id}`);
  assert.equal(self.json().current, true);
  assert.equal(await a.signedIn(), false);
  const actions = (await ctx.db.select().from(auditLog)).map((x) => x.action);
  assert.ok(actions.includes('auth.session_ended') && actions.includes('auth.sessions_ended'));
});

test('the sign-in log: newest first, page by page, 90 days; a delayed attempt is logged once a minute', async () => {
  nextStep();
  const a = new Browser('10.5.7.1');
  assert.equal((await signIn(a)).statusCode, 200);
  // A stranger at one address: five failures, then delays, logged once a minute however often it tries.
  const s = new Browser('10.5.7.9', 'curl/8.5.0');
  for (let i = 0; i < 5; i++) await s.req('POST', '/api/v1/auth/login', { username: 'owner', password: `guess ${i}` });
  for (let i = 0; i < 4; i++) assert.equal((await s.req('POST', '/api/v1/auth/login', { username: 'owner', password: 'guess' })).statusCode, 429);
  const delayed = (await logRows()).filter((r) => r.ip === '10.5.7.9');
  assert.deepEqual(delayed.map((r) => r.result), ['wrong_password', 'wrong_password', 'wrong_password', 'wrong_password', 'wrong_password', 'delayed']);
  assert.equal(delayed[0].browser, 'curl 8');
  const page1 = (await a.req('GET', '/api/v1/auth/sign-ins?limit=4')).json();
  assert.equal(page1.entries.length, 4);
  assert.equal(page1.more, true);
  assert.ok(page1.entries[0].id > page1.entries[1].id, 'newest first');
  assert.equal(page1.entries[0].result, 'delayed');
  const page2 = (await a.req('GET', `/api/v1/auth/sign-ins?limit=4&before=${page1.entries[3].id}`)).json();
  assert.ok(page2.entries.every((e: { id: number }) => e.id < page1.entries[3].id));
  const all = (await a.req('GET', '/api/v1/auth/sign-ins?limit=200')).json().entries as Array<{ result: string }>;
  for (const r of ['success', 'recovery_code', 'code_asked', 'wrong_password', 'wrong_code', 'unknown_user', 'delayed']) {
    assert.ok(all.some((e) => e.result === r), `${r} is in the log`);
  }
  // Kept 90 days.
  const total = (await logRows()).length;
  await ctx.db.update(signIns).set({ ts: new Date(ctx.clock.now().getTime() - 91 * 86400_000) }).where(eq(signIns.ip, '10.5.7.9'));
  assert.equal(await pruneSignIns(ctx), 6);
  assert.equal((await logRows()).length, total - 6);
  ctx.clock.advance(15 * 60_000);
});

test('device cookies: strangers\' failures from many addresses never delay the owner\'s browser, and delay others at most five minutes', async () => {
  nextStep();
  const trusted = new Browser('10.5.8.1');
  assert.equal((await signIn(trusted)).statusCode, 200);
  assert.ok(trusted.jar.has(DEVICE_COOKIE));
  await trusted.req('POST', '/api/v1/auth/logout');
  // Thirty failures, each from a new address.
  const delays: number[] = [];
  for (let i = 0; i < 30; i++) {
    const r = await new Browser(`10.6.0.${i + 1}`).req('POST', '/api/v1/auth/login', { username: 'OWNER', password: `guess ${i}` });
    if (r.statusCode === 429) {
      delays.push(Number(r.headers['retry-after']));
      ctx.clock.advance(Number(r.headers['retry-after']) * 1000);
    } else {
      assert.equal(r.statusCode, 401);
    }
  }
  assert.ok(delays.length > 0, 'strangers are slowed down');
  assert.ok(delays.every((d) => d > 0 && d <= 300), `capped at five minutes: ${delays.join(' ')}`);
  assert.deepEqual(delays.slice(0, 5), [30, 60, 120, 240, 300], 'growing');
  // A stranger now: delayed. The owner's browser, from yet another address: straight in.
  assert.equal((await new Browser('10.6.1.1').req('POST', '/api/v1/auth/login', { username: 'owner', password: PASSWORD })).statusCode, 429);
  trusted.ip = '10.6.9.9';
  nextStep();
  const ok = await signIn(trusted);
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().user.username, 'owner');
  // A cookie that was changed, or one made for another user name, is no device cookie.
  const forged = new Browser('10.6.1.2');
  const value = trusted.jar.get(DEVICE_COOKIE)!;
  forged.jar.set(DEVICE_COOKIE, value.slice(0, -2) + (value.endsWith('AA') ? 'BB' : 'AA'));
  assert.equal((await forged.req('POST', '/api/v1/auth/login', { username: 'owner', password: PASSWORD })).statusCode, 429);
  // Never for good: once the delay has passed, a stranger with the right password gets the code step.
  ctx.clock.advance(300_000);
  const later = await new Browser('10.6.1.3').req('POST', '/api/v1/auth/login', { username: 'owner', password: PASSWORD });
  assert.equal(later.statusCode, 200, later.body);
  ctx.clock.advance(15 * 60_000);
});

test('turning the second factor off needs a fresh code; then sign-in is one step again', async () => {
  nextStep();
  const a = new Browser('10.5.9.1');
  assert.equal((await signIn(a)).statusCode, 200);
  assert.ok(isStepUp(await a.req('DELETE', '/api/v1/auth/second-factor')));
  nextStep();
  assert.equal((await a.req('POST', '/api/v1/auth/step-up', { code: codeNow() })).statusCode, 200);
  const off = await a.req('DELETE', '/api/v1/auth/second-factor');
  assert.equal(off.statusCode, 200, off.body);
  const [u] = await ctx.db.select().from(users).where(eq(users.username, 'owner'));
  assert.equal(u.totpSecret, null);
  assert.equal((await ctx.db.select().from(recoveryCodes).where(eq(recoveryCodes.userId, u.id))).length, 0);
  const one = await new Browser('10.5.9.2').req('POST', '/api/v1/auth/login', { username: 'owner', password: PASSWORD });
  assert.equal(one.json().user.username, 'owner');
  // With it off, the table's routes need no code.
  assert.equal(isStepUp(await a.req('POST', '/api/v1/trust', {})), false);
  assert.equal((await a.req('POST', '/api/v1/auth/step-up', { code: '123456' })).statusCode, 409);
});

test('lost device: the console turns the second factor off and ends every session, and writes it down', async () => {
  // On again, with a session.
  const a = new Browser('10.5.10.1');
  assert.equal((await signIn(a)).statusCode, 200);
  const s = (await a.req('POST', '/api/v1/auth/second-factor/setup', { password: PASSWORD })).json();
  secret = base32Decode(s.secret);
  nextStep();
  assert.equal((await a.req('POST', '/api/v1/auth/second-factor/enable', { code: codeNow() })).statusCode, 200);
  assert.equal(await a.signedIn(), true);

  const r = await disableSecondFactorFromConsole(ctx.db, 'OWNER');
  assert.deepEqual(r, { username: 'owner', wasOn: true });
  assert.equal(await a.signedIn(), false, 'every session ended');
  const [u] = await ctx.db.select().from(users).where(eq(users.username, 'owner'));
  assert.deepEqual([u.totpSecret, u.totpEnabledAt, u.totpLastStep], [null, null, null]);
  const entry = (await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'auth.second_factor_disabled_cli')))[0];
  assert.equal(entry.userId, null);
  assert.equal(entry.subjectId, u.id);
  assert.equal((await new Browser('10.5.10.2').req('POST', '/api/v1/auth/login', { username: 'owner', password: PASSWORD })).json().user.username, 'owner');
  await assert.rejects(disableSecondFactorFromConsole(ctx.db, 'nobody'), /no user named nobody/);
});

test('the console command itself: node cli.js disable-2fa <user>', async () => {
  // On again, then the real command line against this test database.
  const a = new Browser('10.5.11.1');
  assert.equal((await signIn(a)).statusCode, 200);
  const s = (await a.req('POST', '/api/v1/auth/second-factor/setup', { password: PASSWORD })).json();
  secret = base32Decode(s.secret);
  nextStep();
  assert.equal((await a.req('POST', '/api/v1/auth/second-factor/enable', { code: codeNow() })).statusCode, 200);
  const serverDir = path.resolve(import.meta.dirname, '..', '..');
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'disable-2fa', 'owner'], {
    cwd: serverDir, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'development', LIMINAL_DATA_DIR: ctx.cfg.dataDir },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /The second factor of owner is off and every session of owner has ended/);
  assert.equal(await a.signedIn(), false);
  const [u] = await ctx.db.select().from(users).where(and(eq(users.username, 'owner')));
  assert.equal(u.totpEnabledAt, null);
  const usage = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'disable-2fa'], {
    cwd: serverDir, encoding: 'utf8', timeout: 60_000, env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'development', LIMINAL_DATA_DIR: ctx.cfg.dataDir },
  });
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /usage: disable-2fa <username>/);
});

// ---- Item 58: found by the review ------------------------------------------------------------------------

/** Codes that are wrong now: none of the steps around this moment. */
function wrongCodes(n: number): string[] {
  const now = ctx.clock.now().getTime();
  const valid = new Set([-2, -1, 0, 1, 2].map((d) => totpAt(secret, now + d * 30_000)));
  return Array.from({ length: n + 10 }, (_, i) => String(100_000 + i * 7919).padStart(6, '0')).filter((c) => !valid.has(c)).slice(0, n);
}

test('item 58: codes sent at the same moment each take a try, so a burst cannot get past the limits', async () => {
  ctx.clock.advance(15 * 60_000);
  const a = new Browser('10.7.0.1');
  assert.equal((await signIn(a)).statusCode, 200);
  const s = (await a.req('POST', '/api/v1/auth/second-factor/setup', { password: PASSWORD })).json();
  secret = base32Decode(s.secret);
  nextStep();
  assert.equal((await a.req('POST', '/api/v1/auth/second-factor/enable', { code: codeNow() })).statusCode, 200);
  nextStep();

  // The sign-in: the right password, then 61 codes at once on its challenge, the right one 46th.
  const b = new Browser('10.7.0.2');
  const first = await b.req('POST', '/api/v1/auth/login', { username: 'owner', password: PASSWORD });
  assert.equal(first.json().secondFactor, true);
  const wrong = wrongCodes(60);
  const burst = [...wrong.slice(0, 45), codeNow(), ...wrong.slice(45)];
  const answers = await Promise.all(burst.map((code) => b.req('POST', '/api/v1/auth/login/code', { challenge: first.json().challenge, code })));
  assert.ok(answers.every((r) => r.statusCode !== 200), `the right code, 46th of 61 at once, did not sign in: ${answers.map((r) => r.statusCode).join(' ')}`);
  const tested = (await logRows()).filter((r) => r.ip === '10.7.0.2' && r.result === 'wrong_code').length;
  assert.ok(tested <= 5, `${tested} codes were tested`);
  assert.equal(await b.signedIn(), false);

  // The step-up: a signed-in session, 61 codes at once, the right one 46th.
  ctx.clock.advance(15 * 60_000);
  const c = new Browser('10.7.0.3');
  assert.equal((await signIn(c)).statusCode, 200);
  nextStep();
  const wrong2 = wrongCodes(60);
  const ups = await Promise.all([...wrong2.slice(0, 45), codeNow(), ...wrong2.slice(45)].map((code) => c.req('POST', '/api/v1/auth/step-up', { code })));
  assert.equal(ups[45].statusCode, 429, 'the right code was not even tried');
  assert.ok(ups.filter((r) => r.statusCode === 403).length <= 5, `${ups.filter((r) => r.statusCode === 403).length} wrong codes were tested`);
  assert.ok(!ups.some((r) => r.statusCode === 200));
  ctx.clock.advance(15 * 60_000);
});

test('item 58: setting up the second factor asks for the password, so a stolen session is not enough', async () => {
  await disableSecondFactorFromConsole(ctx.db, 'owner');
  const a = new Browser('10.7.1.1');
  assert.equal((await signIn(a)).statusCode, 200);
  assert.equal((await a.req('POST', '/api/v1/auth/second-factor/setup', {})).statusCode, 400);
  const wrong = await a.req('POST', '/api/v1/auth/second-factor/setup', { password: 'not the password' });
  assert.equal(wrong.statusCode, 403);
  assert.equal(wrong.json().secret, undefined);
  assert.equal((await a.req('GET', '/api/v1/auth/second-factor')).json().pending, false, 'no secret was made');
  for (let i = 0; i < 4; i++) assert.equal((await a.req('POST', '/api/v1/auth/second-factor/setup', { password: `guess ${i}` })).statusCode, 403);
  assert.equal((await a.req('POST', '/api/v1/auth/second-factor/setup', { password: PASSWORD })).statusCode, 429, 'five wrong ones: a delay, even for the right one');
  ctx.clock.advance(15 * 60_000);
  const ok = await a.req('POST', '/api/v1/auth/second-factor/setup', { password: PASSWORD });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.match(ok.json().secret, /^[A-Z2-7]{32}$/);
});

test('item 58: an address the owner signed in from before is never held off by failures elsewhere; a new one can be', async () => {
  ctx.clock.advance(15 * 60_000);
  // The owner signed in from 10.7.2.1 before, in another browser.
  assert.equal((await signIn(new Browser('10.7.2.1'))).statusCode, 200);
  // Someone fails for the name from three addresses, again each time a delay ends, for an hour.
  const end = ctx.clock.now().getTime() + 60 * 60_000;
  let failures = 0;
  for (let i = 0; ctx.clock.now().getTime() < end; i++) {
    const r = await new Browser(`10.8.${i % 3}.1`).req('POST', '/api/v1/auth/login', { username: 'owner', password: `guess ${i}` });
    if (r.statusCode === 401) failures++;
    ctx.clock.advance(r.statusCode === 429 ? Number(r.headers['retry-after']) * 1000 : 1000);
  }
  assert.ok(failures >= 15, `${failures} failures`);
  ctx.clock.advance(5 * 60_000);
  assert.equal((await new Browser('10.8.9.9').req('POST', '/api/v1/auth/login', { username: 'owner', password: 'one more guess' })).statusCode, 401);
  // A new browser, no device cookie, at the address the owner signed in from: straight in.
  const home = await signIn(new Browser('10.7.2.1'));
  assert.equal(home.statusCode, 200, home.body);
  // A new browser at an address the owner never signed in from waits while the failures go on (README, D-219).
  assert.equal((await new Browser('10.7.2.2').req('POST', '/api/v1/auth/login', { username: 'owner', password: PASSWORD })).statusCode, 429);
  ctx.clock.advance(15 * 60_000);
});
