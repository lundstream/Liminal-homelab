import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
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

// Password hashing is memory-hard (128 MiB each); cap concurrent hashes.
const hashSlots = new Semaphore(2);

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const cookieOpts = (maxAge: number) => ({
    path: '/',
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: ctx.cfg.tls !== null,
    maxAge,
  });

  app.get('/api/auth/state', async (req) => {
    const setupRequired = (await userCount(ctx.db)) === 0;
    return { setupRequired, user: req.user };
  });

  app.post<{ Body: { token: string; username: string; password: string } }>('/api/auth/setup', {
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
    if (!checkSetupToken(ctx.cfg.dataDir, req.body.token)) throw new HttpError(403, 'Setup token is not valid');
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

  app.post<{ Body: { username: string; password: string } }>('/api/auth/login', {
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
    const [user] = await ctx.db.select().from(users)
      .where(sql`lower(${users.username}) = lower(${req.body.username})`).limit(1);
    const ok = await hashSlots.run(() => verifyPassword(req.body.password, user?.passwordHash ?? '').then(async (r) => {
      if (!user) await verifyPassword(req.body.password, await getDummyHash());
      return r;
    }));
    if (!user || !ok) {
      await audit(ctx, { userId: user?.id ?? null, action: 'auth.login_failed', details: { username: req.body.username.slice(0, 64) }, ip: req.ip });
      throw new HttpError(401, 'Wrong username or password');
    }
    await ctx.db.update(users).set({ lastLoginAt: ctx.clock.now() }).where(eq(users.id, user.id));
    const s = await createSession(ctx.db, user.id, { ip: req.ip, userAgent: req.headers['user-agent'] }, ctx.clock.now());
    await audit(ctx, { userId: user.id, action: 'auth.login', ip: req.ip });
    reply.setCookie(SESSION_COOKIE, s.token, cookieOpts(s.maxAgeSeconds));
    return { user: { id: user.id, username: user.username } };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await deleteSession(ctx.db, req.cookies[SESSION_COOKIE]);
    if (req.user) await audit(ctx, { userId: req.user.id, action: 'auth.logout', ip: req.ip });
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.post<{ Body: { currentPassword: string; newPassword: string } }>('/api/auth/password', {
    schema: {
      body: {
        type: 'object',
        required: ['currentPassword', 'newPassword'],
        properties: { currentPassword: { type: 'string', maxLength: 1024 }, newPassword: { type: 'string', maxLength: 1024 } },
      },
    },
  }, async (req, reply) => {
    const me = req.user!;
    const [user] = await ctx.db.select().from(users).where(eq(users.id, me.id));
    if (!user || !(await hashSlots.run(() => verifyPassword(req.body.currentPassword, user.passwordHash)))) {
      throw new HttpError(403, 'Current password is wrong');
    }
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
