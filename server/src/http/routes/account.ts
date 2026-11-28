// Item 55: Settings, Account: the second factor, asking for it again (step-up), the signed-in sessions and
// the sign-in log. In the demo (one shared account) the second factor and ending other sessions are refused
// by the allow-list (demo/policy.ts), and nobody sees another visitor's address, browser or typed name.
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { audit } from '../../lib/audit';
import { HttpError } from '../errors';
import { FailureLimiter } from '../../auth/ratelimit';
import { endOtherSessions, endSession, listSessions, markStepUp, SESSION_COOKIE } from '../../auth/sessions';
import {
  beginSetup, confirmSetup, disableSecondFactor, replaceRecoveryCodes, secondFactorState, verifySecondFactor,
} from '../../auth/second-factor';
import { STEP_UP_WINDOW_MS } from '../../auth/step-up';
import { listSignIns, shortBrowser } from '../../auth/signin-log';
import { verifyPassword } from '../../auth/password';
import { users } from '../../db/schema';
import { Semaphore } from '../../lib/semaphore';
import { DEMO_USER } from '../../demo/account';

// A password check costs a 128 MiB hash: one at a time here.
const passwordSlot = new Semaphore(1);

const codeBody = {
  type: 'object', required: ['code'], additionalProperties: false,
  properties: { code: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;

export async function accountRoutes(app: FastifyInstance, ctx: AppContext) {
  // Wrong codes and passwords from a signed-in session (setup, enable, step-up): 5 per user in 15 minutes.
  const codeLimit = new FailureLimiter(ctx.clock, { user: { max: 5, windowMs: 15 * 60_000 } });
  /**
   * Item 58: takes a try before the code is checked, in the same tick as the check, so codes sent at the same
   * moment cannot all pass it; a right one clears the count.
   */
  const takeTry = (userId: string, reply: { header: (k: string, v: string) => unknown }, what = 'wrong codes') => {
    const c = codeLimit.check({ user: userId });
    if (!c.allowed) {
      reply.header('Retry-After', String(c.retryAfterSeconds));
      throw new HttpError(429, `Too many ${what}. Try again in ${Math.ceil(c.retryAfterSeconds / 60)} minute(s).`);
    }
    codeLimit.fail({ user: userId });
  };

  // ---- the second factor ------------------------------------------------------------------------------
  app.get('/api/v1/auth/second-factor', async (req) => {
    const s = await secondFactorState(ctx, req.user!.id);
    return { ...s, stepUpMinutes: STEP_UP_WINDOW_MS / 60_000 };
  });

  /**
   * A new secret, shown once: the QR code, the text and the URI. Switched on only by /enable. Item 58: it asks
   * for the password, as a password change does: whoever sets up the second factor decides who can sign in
   * from then on, so a stolen session must not be enough.
   */
  app.post<{ Body: { password: string } }>('/api/v1/auth/second-factor/setup', {
    schema: { body: { type: 'object', required: ['password'], additionalProperties: false, properties: { password: { type: 'string', maxLength: 1024 } } } },
  }, async (req, reply) => {
    const me = req.user!;
    takeTry(me.id, reply, 'wrong passwords or codes');
    const [row] = await ctx.db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, me.id));
    if (!row || !(await passwordSlot.run(() => verifyPassword(req.body.password, row.hash)))) {
      await audit(ctx, { userId: me.id, action: 'auth.second_factor_setup_failed', ip: req.ip });
      throw new HttpError(403, 'Wrong password. Type the password you sign in with.');
    }
    codeLimit.succeed({ user: me.id });
    const start = await beginSetup(ctx, me);
    await audit(ctx, { userId: req.user!.id, action: 'auth.second_factor_setup', subjectType: 'user', subjectId: req.user!.id, ip: req.ip });
    return start;
  });

  app.post<{ Body: { code: string } }>('/api/v1/auth/second-factor/enable', { schema: { body: codeBody } }, async (req, reply) => {
    const me = req.user!;
    takeTry(me.id, reply);
    // Every other session was opened with the password alone: they end, as at a password change, in the same
    // transaction that turns the factor on (item 65d).
    const done = await confirmSetup(ctx, me.id, req.body.code, req.authSession!.id);
    if (!done) {
      await audit(ctx, { userId: me.id, action: 'auth.second_factor_enable_failed', ip: req.ip });
      throw new HttpError(403, 'Wrong code. Type the six digits your authenticator app shows now for this account.');
    }
    codeLimit.succeed({ user: me.id });
    const { codes, otherSessionsEnded: ended } = done;
    // The code just typed counts as the step-up for the next minutes, on this session.
    await markStepUp(ctx.db, req.authSession!.id, ctx.clock.now());
    await audit(ctx, { userId: me.id, action: 'auth.second_factor_enabled', subjectType: 'user', subjectId: me.id, details: { otherSessionsEnded: ended }, ip: req.ip });
    return { recoveryCodes: codes, otherSessionsEnded: ended };
  });

  /** On the step-up table: ten new recovery codes, shown once; the old ones stop working. */
  app.post('/api/v1/auth/second-factor/recovery-codes', async (req) => {
    const me = req.user!;
    if (!(await secondFactorState(ctx, me.id)).enabled) throw new HttpError(409, 'The second factor is off');
    const codes = await replaceRecoveryCodes(ctx, me.id);
    await audit(ctx, { userId: me.id, action: 'auth.recovery_codes_replaced', subjectType: 'user', subjectId: me.id, ip: req.ip });
    return { recoveryCodes: codes };
  });

  /** On the step-up table: the second factor off. */
  app.delete('/api/v1/auth/second-factor', async (req) => {
    const me = req.user!;
    const was = await disableSecondFactor(ctx.db, me.id);
    await audit(ctx, { userId: me.id, action: 'auth.second_factor_disabled', subjectType: 'user', subjectId: me.id, details: { wasSet: was }, ip: req.ip });
    return { ok: true };
  });

  /** A code (or a recovery code) for the dangerous actions; it counts five minutes on this session. */
  app.post<{ Body: { code: string } }>('/api/v1/auth/step-up', { schema: { body: codeBody } }, async (req, reply) => {
    const me = req.user!;
    if (!req.authSession?.secondFactor) throw new HttpError(409, 'The second factor is off: nothing to confirm');
    takeTry(me.id, reply);
    const how = await verifySecondFactor(ctx, me.id, req.body.code);
    if (!how) {
      await audit(ctx, { userId: me.id, action: 'auth.step_up_failed', ip: req.ip });
      throw new HttpError(403, 'Wrong code. Type the code your authenticator app shows now, or a recovery code.');
    }
    codeLimit.succeed({ user: me.id });
    const now = ctx.clock.now();
    await markStepUp(ctx.db, req.authSession.id, now);
    await audit(ctx, { userId: me.id, action: 'auth.step_up', details: { with: how === 'recovery' ? 'recovery code' : 'app code' }, ip: req.ip });
    const left = how === 'recovery' ? (await secondFactorState(ctx, me.id)).recoveryCodesLeft : undefined;
    return { ok: true, validUntil: new Date(now.getTime() + STEP_UP_WINDOW_MS).toISOString(), recoveryCodesLeft: left };
  });

  // ---- sessions ---------------------------------------------------------------------------------------
  app.get('/api/v1/auth/sessions', async (req) => {
    const rows = await listSessions(ctx.db, req.user!.id, ctx.clock.now());
    return {
      sessions: rows.map((s) => {
        const current = s.id === req.authSession?.id;
        // The demo has one account for every visitor: only the asking session is shown as it is.
        const hidden = ctx.cfg.demo && !current;
        return {
          id: s.publicId, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, current, hidden,
          ip: hidden ? null : s.ip, browser: hidden ? null : shortBrowser(s.userAgent),
        };
      }),
    };
  });

  app.delete<{ Params: { id: string } }>('/api/v1/auth/sessions/:id', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } } },
  }, async (req, reply) => {
    const me = req.user!;
    const current = req.authSession?.publicId === req.params.id;
    if (!(await endSession(ctx.db, me.id, req.params.id))) throw new HttpError(404, 'No such session: it may have ended already');
    await audit(ctx, { userId: me.id, action: 'auth.session_ended', subjectType: 'session', subjectId: req.params.id, details: { current }, ip: req.ip });
    if (current) reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true, current };
  });

  app.post('/api/v1/auth/sessions/end-others', async (req) => {
    const me = req.user!;
    const ended = await endOtherSessions(ctx.db, me.id, req.authSession!.id);
    await audit(ctx, { userId: me.id, action: 'auth.sessions_ended', details: { ended }, ip: req.ip });
    return { ended };
  });

  // ---- the sign-in log --------------------------------------------------------------------------------
  app.get<{ Querystring: { before?: number; limit?: number } }>('/api/v1/auth/sign-ins', {
    schema: {
      querystring: {
        type: 'object', additionalProperties: false,
        properties: { before: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 200 } },
      },
    },
  }, async (req) => {
    const page = await listSignIns(ctx, { before: req.query.before, limit: req.query.limit ?? 50 });
    return {
      more: page.more,
      entries: page.entries.map((e) => {
        // In the demo only the asking visitor's own sign-in shows its address and browser, and a name typed
        // by someone else is shown only when it is the demo account's.
        const mine = !!e.sessionId && e.sessionId === req.authSession?.publicId;
        const hidden = ctx.cfg.demo && !mine;
        const nameShown = !hidden || e.username.trim().toLowerCase() === DEMO_USER;
        return {
          id: e.id, ts: e.ts, result: e.result, hidden, mine,
          username: nameShown ? e.username : null,
          ip: hidden ? null : e.ip,
          browser: hidden ? null : e.browser,
        };
      }),
    };
  });
}
