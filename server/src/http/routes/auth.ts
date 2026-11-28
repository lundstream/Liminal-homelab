import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../../context';
import { users } from '../../db/schema';
import { audit } from '../../lib/audit';
import { hashPassword, verifyPassword, passwordProblem, getDummyHash } from '../../auth/password';
import {
  createSession, deleteSession, deleteUserSessions, SESSION_COOKIE, userCount,
  checkSetupToken, removeSetupToken,
} from '../../auth/sessions';
import { HttpError, badRequest } from '../errors';
import { Semaphore } from '../../lib/semaphore';
import { FailureLimiter, SETUP_RULES, SIGN_IN_RULES, SignInThrottle, type ThrottleKeys } from '../../auth/ratelimit';
import { DEMO_PASSWORD, DEMO_USER } from '../../demo/account';
import { DEVICE_COOKIE, DEVICE_MAX_AGE_SECONDS, issueDeviceCookie, readDeviceCookie } from '../../auth/devices';
import { finishSignIn, recordSignIn, signedInFromBefore } from '../../auth/signin-log';
import { secondFactorState, verifySecondFactor } from '../../auth/second-factor';
import type { SignInResult } from '../../db/schema';
import { accountRoutes } from './account';
import { publicDemoInfo } from '../../demo/public';

// Password hashing is memory-hard (128 MiB each); cap concurrent hashes.
const hashSlots = new Semaphore(2);

/** Item 55: a correct password waiting for its second factor. In memory, like the limits (D-103). */
interface Challenge {
  userId: string;
  username: string;
  typed: string;
  keys: ThrottleKeys;
  ip: string;
  expiresAt: number;
  wrong: number;
  logId: number | null;
  began: Began;
}

/**
 * Item 65d (the second outside review): the account as a sign-in found it when it began. The session is made only if
 * the account is still so, read again inside the transaction that makes it: a password changed, or a second factor
 * switched on or off, while the password was being checked ends the sign-in instead of making a session from a stale
 * copy (one that would skip the second factor the owner had just turned on).
 */
interface Began {
  passwordHash: string;
  totpEnabledAt: number | null;
}
const beganOf = (u: { passwordHash: string; totpEnabledAt: Date | null }): Began => ({ passwordHash: u.passwordHash, totpEnabledAt: u.totpEnabledAt?.getTime() ?? null });
export const ACCOUNT_CHANGED = 'The account changed while you were signing in (its password or its second factor): sign in again.';
const CHALLENGE_TTL_MS = 5 * 60_000;
const CHALLENGE_TRIES = 5;

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  // Item 55: sign-in failures slow down guessing per address and, for clients without a device cookie,
  // per user name; never for good, and never for a browser the owner signed in from (auth/ratelimit.ts).
  const throttle = new SignInThrottle(ctx.clock, { ...SIGN_IN_RULES, perUser: !ctx.cfg.demo });
  const setupLimit = new FailureLimiter(ctx.clock, SETUP_RULES);
  const passwordLimit = new FailureLimiter(ctx.clock, { user: { max: 5, windowMs: 15 * 60_000 } });
  const challenges = new Map<string, Challenge>();
  // A delayed attempt is logged at most once a minute per address and user name, so a loop cannot fill the log.
  const delayedLogged = new Map<string, number>();
  const refuse = (reply: FastifyReply, retryAfterSeconds: number): never => {
    reply.header('Retry-After', String(retryAfterSeconds));
    const wait = retryAfterSeconds < 120 ? `${retryAfterSeconds} seconds` : `${Math.ceil(retryAfterSeconds / 60)} minute(s)`;
    throw new HttpError(429, `Too many failed attempts. Try again in ${wait}.`);
  };

  const cookieOpts = (maxAge: number) => ({
    path: '/',
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: ctx.cfg.tls !== null,
    maxAge,
  });
  // The device cookie goes only to the sign-in routes.
  const deviceCookieOpts = { ...cookieOpts(DEVICE_MAX_AGE_SECONDS), path: '/api/v1/auth' };

  const log = (req: FastifyRequest, typed: string, userId: string | null, result: SignInResult, sessionId?: string | null) =>
    recordSignIn(ctx, { username: typed, userId, ip: req.ip, userAgent: req.headers['user-agent'], result, sessionId });

  const logDelayed = async (req: FastifyRequest, typed: string, keys: ThrottleKeys) => {
    const k = `${keys.ip}|${keys.user}`;
    const now = ctx.clock.now().getTime();
    if ((delayedLogged.get(k) ?? 0) > now - 60_000) return;
    delayedLogged.set(k, now);
    if (delayedLogged.size > 10_000) for (const [key, t] of delayedLogged) if (t <= now - 60_000) delayedLogged.delete(key);
    await log(req, typed, null, 'delayed');
  };

  /** A full sign-in: the session, the device cookie, the log and the audit entry. */
  const signedIn = async (req: FastifyRequest, reply: FastifyReply, user: { id: string; username: string }, how: { typed: string; keys: ThrottleKeys; result: 'success' | 'recovery_code'; logId?: number | null; began: Began }) => {
    // Item 65d: read again, locked, in the transaction that makes the session; the second factor's switch-on takes the
    // same row lock and ends the other sessions in its own transaction, so one of the two always sees the other.
    const s = await ctx.db.transaction(async (tx) => {
      const [now] = await tx.select({ passwordHash: users.passwordHash, totpEnabledAt: users.totpEnabledAt }).from(users).where(eq(users.id, user.id)).for('update');
      const is = now ? beganOf(now) : null;
      if (!is || is.passwordHash !== how.began.passwordHash || is.totpEnabledAt !== how.began.totpEnabledAt) return null;
      await tx.update(users).set({ lastLoginAt: ctx.clock.now() }).where(eq(users.id, user.id));
      return createSession(tx, user.id, { ip: req.ip, userAgent: req.headers['user-agent'] }, ctx.clock.now());
    });
    if (!s) {
      await audit(ctx, { userId: user.id, action: 'auth.login_account_changed', ip: req.ip });
      throw new HttpError(401, ACCOUNT_CHANGED, { restart: true });
    }
    throttle.succeed(how.keys);
    if (how.logId) await finishSignIn(ctx, how.logId, how.result, s.publicId);
    else await log(req, how.typed, user.id, how.result, s.publicId);
    await audit(ctx, { userId: user.id, action: 'auth.login', details: how.result === 'recovery_code' ? { secondFactor: 'recovery code' } : undefined, ip: req.ip });
    reply.setCookie(SESSION_COOKIE, s.token, cookieOpts(s.maxAgeSeconds));
    reply.setCookie(DEVICE_COOKIE, issueDeviceCookie(ctx.box, user.username, ctx.clock.now()), deviceCookieOpts);
  };

  const keysFor = async (req: FastifyRequest, typed: string): Promise<ThrottleKeys> => {
    const user = typed.trim().toLowerCase().slice(0, 64);
    const device = readDeviceCookie(ctx.box, req.cookies[DEVICE_COOKIE], ctx.clock.now());
    if (device && device.user === user) return { ip: req.ip, user, device: device.nonce };
    // Item 58: an address this user signed in from before (the sign-in log) is not delayed by failures for the
    // name from other addresses; its own per-address limit stays. Not in the demo, where every visitor shares one
    // account (and the name has no delay).
    const known = !ctx.cfg.demo && (await signedInFromBefore(ctx, user, req.ip));
    return { ip: req.ip, user, device: null, known };
  };

  app.get('/api/v1/auth/state', async (req) => {
    const setupRequired = (await userCount(ctx.db)) === 0;
    // Item 44: the demo says so on every page, and its sign-in page names the one demo account. Item 57:
    // the public demo's label also says when it starts again from the beginning.
    const pub = publicDemoInfo(ctx.cfg);
    return { setupRequired, user: req.user, demo: ctx.cfg.demo ? { username: DEMO_USER, password: DEMO_PASSWORD, ...(pub ? { public: pub } : {}) } : null };
  });

  app.post<{ Body: { token: string; username: string; password: string } }>('/api/v1/auth/setup', {
    schema: {
      body: {
        type: 'object',
        required: ['token', 'username', 'password'],
        properties: {
          token: { type: 'string', maxLength: 200 },
          username: { type: 'string', minLength: 2, maxLength: 64, pattern: '^[A-Za-z0-9._-]+$' },
          password: { type: 'string', maxLength: 1024 },
        },
      },
    },
  }, async (req, reply) => {
    if ((await userCount(ctx.db)) > 0) throw new HttpError(409, 'Setup is already complete');
    const setupKeys = { ip: req.ip };
    const sl = setupLimit.check(setupKeys);
    if (!sl.allowed) refuse(reply, sl.retryAfterSeconds);
    if (!checkSetupToken(ctx.cfg.dataDir, req.body.token)) {
      setupLimit.fail(setupKeys);
      throw new HttpError(403, 'Setup token is not valid');
    }
    const problem = passwordProblem(req.body.password);
    if (problem) throw badRequest(problem);
    const hash = await hashSlots.run(() => hashPassword(req.body.password));
    const [user] = await ctx.db.insert(users).values({ username: req.body.username, passwordHash: hash }).returning();
    removeSetupToken(ctx.cfg.dataDir);
    await audit(ctx, { userId: user.id, action: 'user.setup', subjectType: 'user', subjectId: user.id, ip: req.ip });
    const s = await createSession(ctx.db, user.id, { ip: req.ip, userAgent: req.headers['user-agent'] }, ctx.clock.now());
    await log(req, user.username, user.id, 'success', s.publicId);
    reply.setCookie(SESSION_COOKIE, s.token, cookieOpts(s.maxAgeSeconds));
    reply.setCookie(DEVICE_COOKIE, issueDeviceCookie(ctx.box, user.username, ctx.clock.now()), deviceCookieOpts);
    return { user: { id: user.id, username: user.username } };
  });

  app.post<{ Body: { username: string; password: string } }>('/api/v1/auth/login', {
    schema: {
      body: {
        type: 'object',
        required: ['username', 'password'],
        properties: {
          username: { type: 'string', maxLength: 64 },
          password: { type: 'string', maxLength: 1024 },
        },
      },
    },
  }, async (req, reply) => {
    const typed = req.body.username.slice(0, 64);
    const keys = await keysFor(req, typed);
    const limit = throttle.check(keys);
    if (!limit.allowed) {
      await logDelayed(req, typed, keys);
      refuse(reply, limit.retryAfterSeconds);
    }
    // Item 58: the attempt counts as a failure before the password is checked, in the same tick as the check,
    // so requests sent at the same moment cannot all pass it. A sign-in that completes clears it (signedIn); a
    // right password still waiting for its code keeps it until the code is right.
    const { limited } = throttle.fail(keys);
    const [user] = await ctx.db.select().from(users)
      .where(sql`lower(${users.username}) = lower(${req.body.username})`).limit(1);
    const ok = await hashSlots.run(() => verifyPassword(req.body.password, user?.passwordHash ?? '').then(async (r) => {
      if (!user) await verifyPassword(req.body.password, await getDummyHash());
      return r;
    }));
    if (!user || !ok) {
      await log(req, typed, user?.id ?? null, user ? 'wrong_password' : 'unknown_user');
      await audit(ctx, { userId: user?.id ?? null, action: 'auth.login_failed', details: { username: typed, limited }, ip: req.ip });
      if (limited) ctx.log.warn('sign-in delayed after repeated failures', { ip: req.ip, trusted: limit.trusted });
      throw new HttpError(401, 'Wrong username or password');
    }
    // Item 55: the second factor is asked only now that the password was right; before, every answer is the
    // same whether it is on or not.
    if (user.totpEnabledAt) {
      const now = ctx.clock.now().getTime();
      for (const [k, c] of challenges) if (c.expiresAt <= now) challenges.delete(k);
      const challenge = crypto.randomBytes(32).toString('base64url');
      const logId = await log(req, typed, user.id, 'code_asked');
      challenges.set(challenge, { userId: user.id, username: user.username, typed, keys, ip: req.ip, expiresAt: now + CHALLENGE_TTL_MS, wrong: 0, logId, began: beganOf(user) });
      return { secondFactor: true, challenge };
    }
    await signedIn(req, reply, user, { typed, keys, result: 'success', began: beganOf(user) });
    return { user: { id: user.id, username: user.username } };
  });

  app.post<{ Body: { challenge: string; code: string } }>('/api/v1/auth/login/code', {
    schema: {
      body: {
        type: 'object',
        required: ['challenge', 'code'],
        properties: { challenge: { type: 'string', maxLength: 100 }, code: { type: 'string', maxLength: 64 } },
      },
    },
  }, async (req, reply) => {
    const c = challenges.get(req.body.challenge);
    if (!c || c.expiresAt <= ctx.clock.now().getTime() || c.ip !== req.ip) {
      if (c) challenges.delete(req.body.challenge);
      throw new HttpError(401, 'The sign-in has expired: enter the password again.', { restart: true });
    }
    const limit = throttle.check(c.keys);
    if (!limit.allowed) {
      await logDelayed(req, c.typed, c.keys);
      refuse(reply, limit.retryAfterSeconds);
    }
    // Item 58: counted before the code is checked, in the same tick as the check: codes sent at the same moment
    // each take a try, and the fifth closes the challenge for the ones still in flight. A right code clears the
    // count (signedIn).
    throttle.fail(c.keys);
    c.wrong++;
    const last = c.wrong >= CHALLENGE_TRIES;
    if (last) challenges.delete(req.body.challenge);
    const how = await verifySecondFactor(ctx, c.userId, req.body.code);
    if (!how) {
      await log(req, c.typed, c.userId, 'wrong_code');
      await audit(ctx, { userId: c.userId, action: 'auth.login_code_failed', ip: req.ip });
      if (last) throw new HttpError(401, 'Wrong code, and too many of them: enter the password again.', { restart: true });
      throw new HttpError(401, 'Wrong code. Type the code your authenticator app shows now, or a recovery code.');
    }
    challenges.delete(req.body.challenge);
    await signedIn(req, reply, { id: c.userId, username: c.username }, { typed: c.typed, keys: c.keys, result: how === 'recovery' ? 'recovery_code' : 'success', logId: c.logId, began: c.began });
    const state = await secondFactorState(ctx, c.userId);
    return { user: { id: c.userId, username: c.username }, recoveryCodesLeft: how === 'recovery' ? state.recoveryCodesLeft : undefined };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    await deleteSession(ctx.db, req.cookies[SESSION_COOKIE]);
    if (req.user) await audit(ctx, { userId: req.user.id, action: 'auth.logout', ip: req.ip });
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.post<{ Body: { currentPassword: string; newPassword: string } }>('/api/v1/auth/password', {
    schema: {
      body: {
        type: 'object',
        required: ['currentPassword', 'newPassword'],
        properties: { currentPassword: { type: 'string', maxLength: 1024 }, newPassword: { type: 'string', maxLength: 1024 } },
      },
    },
  }, async (req, reply) => {
    const me = req.user!;
    const pwKeys = { user: me.id };
    const pl = passwordLimit.check(pwKeys);
    if (!pl.allowed) refuse(reply, pl.retryAfterSeconds);
    const [user] = await ctx.db.select().from(users).where(eq(users.id, me.id));
    if (!user || !(await hashSlots.run(() => verifyPassword(req.body.currentPassword, user.passwordHash)))) {
      passwordLimit.fail(pwKeys);
      await audit(ctx, { userId: me.id, action: 'auth.password_change_failed', ip: req.ip });
      throw new HttpError(403, 'Current password is wrong');
    }
    passwordLimit.succeed(pwKeys);
    const problem = passwordProblem(req.body.newPassword);
    if (problem) throw badRequest(problem);
    const hash = await hashSlots.run(() => hashPassword(req.body.newPassword));
    await ctx.db.update(users).set({ passwordHash: hash }).where(eq(users.id, me.id));
    await deleteUserSessions(ctx.db, me.id);
    await audit(ctx, { userId: me.id, action: 'auth.password_changed', ip: req.ip });
    const s = await createSession(ctx.db, me.id, { ip: req.ip, userAgent: req.headers['user-agent'] }, ctx.clock.now());
    reply.setCookie(SESSION_COOKIE, s.token, cookieOpts(s.maxAgeSeconds));
    return { ok: true };
  });

  // Item 55: the second factor, step-up, sessions and the sign-in log.
  await accountRoutes(app, ctx);
}
