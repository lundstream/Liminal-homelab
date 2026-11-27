import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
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
import { FailureLimiter, LOGIN_RULES, SETUP_RULES } from '../../auth/ratelimit';
import { DEMO_PASSWORD, DEMO_USER } from '../../demo/account';
import { publicDemoInfo } from '../../demo/public';

// Password hashing is memory-hard (128 MiB each); cap concurrent hashes.
const hashSlots = new Semaphore(2);

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  // Item 12: failed attempts are limited per address and per user name. Item 57: in the public demo per
  // address only: its one account is shared and its password is public, so a limit per user name would
  // only let one visitor lock every other out (demo/public.ts limits all its sign-ins per address).
  const loginLimit = new FailureLimiter(ctx.clock, ctx.cfg.publicDemo ? { ip: LOGIN_RULES.ip, user: { max: Infinity, windowMs: LOGIN_RULES.user.windowMs } } : LOGIN_RULES);
  const setupLimit = new FailureLimiter(ctx.clock, SETUP_RULES);
  const passwordLimit = new FailureLimiter(ctx.clock, { user: { max: 5, windowMs: 15 * 60_000 } });
  const refuse = (reply: FastifyReply, retryAfterSeconds: number): never => {
    reply.header('Retry-After', String(retryAfterSeconds));
    throw new HttpError(429, `Too many failed attempts. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`);
  };

  const cookieOpts = (maxAge: number) => ({
    path: '/',
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: ctx.cfg.tls !== null,
    maxAge,
  });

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
    reply.setCookie(SESSION_COOKIE, s.token, cookieOpts(s.maxAgeSeconds));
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
    const keys = { ip: req.ip, user: req.body.username.trim().toLowerCase().slice(0, 64) };
    const limit = loginLimit.check(keys);
    if (!limit.allowed) refuse(reply, limit.retryAfterSeconds);
    const [user] = await ctx.db.select().from(users)
      .where(sql`lower(${users.username}) = lower(${req.body.username})`).limit(1);
    const ok = await hashSlots.run(() => verifyPassword(req.body.password, user?.passwordHash ?? '').then(async (r) => {
      if (!user) await verifyPassword(req.body.password, await getDummyHash());
      return r;
    }));
    if (!user || !ok) {
      const reached = loginLimit.fail(keys);
      await audit(ctx, { userId: user?.id ?? null, action: 'auth.login_failed', details: { username: req.body.username.slice(0, 64), limited: reached }, ip: req.ip });
      if (reached) ctx.log.warn('sign-in limit reached', { ip: req.ip });
      throw new HttpError(401, 'Wrong username or password');
    }
    loginLimit.succeed(keys);
    await ctx.db.update(users).set({ lastLoginAt: ctx.clock.now() }).where(eq(users.id, user.id));
    const s = await createSession(ctx.db, user.id, { ip: req.ip, userAgent: req.headers['user-agent'] }, ctx.clock.now());
    await audit(ctx, { userId: user.id, action: 'auth.login', ip: req.ip });
    reply.setCookie(SESSION_COOKIE, s.token, cookieOpts(s.maxAgeSeconds));
    return { user: { id: user.id, username: user.username } };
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
}
