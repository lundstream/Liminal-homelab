// Item 65 (brief continuation 10): the second outside review (ChatGPT, reading main b7083fc without running it) said a
// setup token, an address's password or signature, and a second factor could each be got around, and that the demo's
// command line could reach a real database. Each test makes the reported case happen; they failed on b7083fc.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { createTestContext, TEST_DATABASE_URL, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { buildApp } from './app';
import { ensureSetupToken, setupTokenPath } from '../auth/sessions';
import { auditLog, sessions, users } from '../db/schema';
import { base32Decode, totpAt } from '../auth/totp';
import { STEP_UP_CODE } from '../auth/step-up';
import { httpCheck } from '../providers/health';
import { jobLogText } from './routes/jobs';
import { seedDemoWorld } from '../providers/fake/world';
import type { TargetRow } from '../services/targets';

const serverDir = path.resolve(import.meta.dirname, '..', '..');
const PASSWORD = 'correct horse battery';
const SECRET_URL = 'https://admin:hunter2-pass@nas.lan:5001/health?sig=SIGNATURE-c10-abc&expires=1764300000';
let ctx: TestContext;
let app: FastifyInstance;
let docker01: TargetRow;
let userId = '';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
class Browser {
  jar = new Map<string, string>();
  async req(method: Method, url: string, payload?: unknown): Promise<LightMyRequestResponse> {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.inject({ method, url, remoteAddress: '10.6.0.1', payload: payload as object, headers: { 'x-liminal': '1', ...(cookie ? { cookie } : {}) } });
    const raw = res.headers['set-cookie'];
    for (const c of raw ? (Array.isArray(raw) ? raw : [raw]) : []) {
      const [kv] = c.split(';');
      const at = kv.indexOf('=');
      if (!kv.slice(at + 1) || /max-age=0/i.test(c)) this.jar.delete(kv.slice(0, at).trim());
      else this.jar.set(kv.slice(0, at).trim(), kv.slice(at + 1));
    }
    return res;
  }
}
const owner = new Browser();

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
});
after(async () => {
  await app?.close();
  await ctx.close();
});

// ---- a. the setup token never in the log -------------------------------------------------------------------------

test('65a: before the first owner exists, the start writes where to find the setup token, never the token', async () => {
  // The database has no user (reset by createTestContext): the real server starts on it and its whole output is read.
  const dataDir = fs.mkdtempSync(path.join(ctx.cfg.dataDir, 'start-'));
  const keyFile = path.join(dataDir, 'secret.key');
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: serverDir,
    env: {
      ...process.env, NODE_ENV: 'development', DATABASE_URL: TEST_DATABASE_URL, HOST: '127.0.0.1', PORT: '0',
      LIMINAL_DATA_DIR: dataDir, LIMINAL_SECRET_KEY_FILE: keyFile, LIMINAL_DISABLE_BACKGROUND: '1', LIMINAL_DEV_FAKES: '0',
      LIMINAL_TRIVY_CACHE: path.join(dataDir, 'trivy'), LIMINAL_RUNNING_STATE: path.join(dataDir, 'running.json'), LIMINAL_SELF_UPDATE_DIR: path.join(dataDir, 'su'),
    },
  });
  let out = '';
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  try {
    for (let i = 0; i < 600 && !/listening on/.test(out) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(out, /listening on/, out.slice(-2000));
  } finally {
    child.kill();
  }
  const token = fs.readFileSync(setupTokenPath(dataDir), 'utf8').trim();
  assert.ok(token.length >= 20, 'a token was made');
  assert.ok(!out.includes(token), 'the setup token is not in the log');
  assert.match(out, /cli\.js setup-token/, 'the log says how to print it on the machine');
  // Nothing else of a credential: not the secret key, not the database's password in its address.
  const key = fs.readFileSync(keyFile, 'utf8').trim();
  assert.ok(key.length > 10 && !out.includes(key), 'the secret key is not in the log');
  assert.ok(!out.includes(TEST_DATABASE_URL), 'the database address with its password is not in the log');
});

// ---- b. an HTTP check's address without its user part or query values --------------------------------------------

async function signedInApp() {
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await owner.req('POST', '/api/v1/auth/setup', { token, username: 'owner', password: PASSWORD });
  assert.equal(res.statusCode, 200, res.body);
  [{ id: userId }] = await ctx.db.select({ id: users.id }).from(users);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
}

test('65b: an HTTP check with a password and a signed query is never written whole to the audit log or the API', async () => {
  await signedInApp();
  const r = await owner.req('POST', `/api/v1/targets/${docker01.id}/health-checks`, { kind: 'http', config: { url: SECRET_URL, expectStatus: 200 } });
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(!r.body.includes('hunter2') && !r.body.includes('SIGNATURE-c10'), `the answer shows no secret: ${r.body}`);
  const audit = await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'health_check.create'));
  const text = JSON.stringify(audit.map((a) => a.details));
  assert.ok(text.includes('nas.lan'), `the audit names the address: ${text}`);
  assert.ok(!text.includes('hunter2') && !text.includes('admin:') && !text.includes('SIGNATURE-c10'), `no password or signature in the audit: ${text}`);
  const list = await owner.req('GET', `/api/v1/targets/${docker01.id}/health-checks`);
  assert.ok(!list.body.includes('hunter2') && !list.body.includes('SIGNATURE-c10'), `the list shows no secret: ${list.body}`);
  assert.match(list.body, /nas\.lan:5001\/health\?sig=…&expires=…/);
});

test('65b: the check\'s name in the job log, its step output and the text export carries no password or signature', async () => {
  const server = http.createServer((_req, res) => { res.statusCode = 503; res.end(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  try {
    const port = (server.address() as { port: number }).port;
    const line = await httpCheck(`http://admin:hunter2-pass@127.0.0.1:${port}/health?sig=SIGNATURE-c10-abc&x=1`, 200);
    assert.equal(line.ok, false);
    assert.ok(line.name.includes(`127.0.0.1:${port}/health`), line.name);
    assert.ok(!line.name.includes('hunter2') && !line.name.includes('SIGNATURE-c10'), `named without its secrets: ${line.name}`);
  } finally {
    server.close();
  }
  // An address with a user part that reaches a log line some other way is redacted when the log is written or exported.
  const now = new Date();
  const text = jobLogText(
    { id: 'j', type: 'patch', status: 'failed', dryRun: false, targetId: 't', subject: '', zoneId: 'z', executor: 'core', trigger: 'manual', summary: `FAILED: HTTP ${SECRET_URL}: status 503`, error: null, plan: null, createdAt: now, startedAt: now, finishedAt: now } as never,
    null, [], [{ id: 1, jobId: 'j', seq: null, level: 'warn', ts: now, message: `FAILED: HTTP ${SECRET_URL}: status 503` }] as never,
  );
  assert.ok(!text.includes('hunter2'), `the export carries no password: ${text}`);
});

// ---- c. a health check asks for a fresh code -----------------------------------------------------------------------

test('65c: with the second factor on and no fresh code, a command check that would run on the machine is refused', async () => {
  const start = await owner.req('POST', '/api/v1/auth/second-factor/setup', { password: PASSWORD });
  assert.equal(start.statusCode, 200, start.body);
  const secret = base32Decode(start.json().secret);
  const on = await owner.req('POST', '/api/v1/auth/second-factor/enable', { code: totpAt(secret, ctx.clock.now().getTime()) });
  assert.equal(on.statusCode, 200, on.body);
  ctx.clock.advance(6 * 60_000); // the fresh-code period (five minutes) is over
  const r = await owner.req('POST', `/api/v1/targets/${docker01.id}/health-checks`, { kind: 'command', config: { command: 'curl -fsS http://127.0.0.1/ >/dev/null', expectExit: 0 } });
  assert.equal(r.statusCode, 403, r.body);
  assert.equal(r.json().code, STEP_UP_CODE);
  // Turned off again for the next test (as the console command does).
  await ctx.db.update(users).set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null }).where(eq(users.id, userId));
});

// ---- d. a sign-in that began before the second factor went on -----------------------------------------------------

test('65d: a password sign-in that read the account before the second factor went on makes no password-only session', async () => {
  // The sign-in's first read of the account is let through; right after it, the owner turns the second factor on and
  // ends the other sessions (as the enable route does), while this sign-in is still checking the password.
  let changed = false;
  const realSelect = ctx.db.select.bind(ctx.db);
  const racing = new Proxy(ctx.db, {
    get(t, p, recv) {
      if (p !== 'select') return Reflect.get(t, p, recv);
      return (...a: unknown[]) => {
        const b = (realSelect as (...x: unknown[]) => { from: (tb: unknown) => PromiseLike<unknown[]> & object }).apply(t, a);
        return new Proxy(b, {
          get(bt, bp, br) {
            const v = Reflect.get(bt, bp, br);
            if (bp !== 'from' || typeof v !== 'function') return v;
            return (table: unknown) => {
              const q = (v as (x: unknown) => object).call(bt, table);
              if (table !== users || changed) return q;
              return new Proxy(q, {
                get(qt, qp, qr) {
                  const qv = Reflect.get(qt, qp, qr);
                  if (typeof qv === 'function' && qp !== 'then') {
                    return (...x: unknown[]) => {
                      const out = (qv as (...y: unknown[]) => unknown).apply(qt, x);
                      return out === qt ? qr : out;
                    };
                  }
                  if (qp !== 'then') return qv;
                  return (ok: (x: unknown) => unknown, bad: (e: unknown) => unknown) => (qt as unknown as PromiseLike<Array<{ passwordHash?: string }>>).then(async (rows) => {
                    if (!changed && rows.some((row) => row.passwordHash)) {
                      changed = true;
                      await ctx.db.update(users).set({ totpSecret: 'v1.not-used-here', totpEnabledAt: ctx.clock.now() }).where(eq(users.id, userId));
                      await ctx.db.delete(sessions).where(eq(sessions.userId, userId));
                    }
                    return rows;
                  }).then(ok, bad);
                },
              });
            };
          },
        });
      };
    },
  });
  const raceApp = await buildApp({ ...ctx, db: racing } as TestContext, { logger: false });
  try {
    const res = await raceApp.inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress: '10.6.0.2', headers: { 'x-liminal': '1' }, payload: { username: 'owner', password: PASSWORD } });
    assert.ok(changed, 'the second factor went on while the sign-in was under way');
    assert.notEqual(res.statusCode, 200, `no session from the stale copy: ${res.body}`);
    assert.equal((await ctx.db.select().from(sessions).where(eq(sessions.userId, userId))).length, 0, 'no session was made');
  } finally {
    await raceApp.close();
    await ctx.db.update(users).set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null }).where(eq(users.id, userId));
  }
});

// ---- e. the demo's command line ------------------------------------------------------------------------------------

test('65e: in demo mode every administrative command is refused before a database is opened', async () => {
  const [before] = await ctx.db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId));
  for (const args of [['reset-password', 'owner'], ['disable-2fa', 'owner'], ['setup-token']]) {
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
      cwd: serverDir, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'development', LIMINAL_DATA_DIR: ctx.cfg.dataDir, LIMINAL_DEMO: '1' },
    });
    assert.equal(run.status, 1, `${args[0]}: ${run.stdout} ${run.stderr}`);
    assert.match(run.stderr, /This is the demo: its administration commands are switched off/);
    assert.doesNotMatch(run.stdout, /New password/);
  }
  const [afterRun] = await ctx.db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId));
  assert.equal(afterRun.passwordHash, before.passwordHash, 'the password was not reset');
});
