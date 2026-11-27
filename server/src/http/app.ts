import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type { AppContext } from '../context';
import { VERSION } from '../config';
import { resolveSession, SESSION_COOKIE, type SessionInfo, type SessionUser } from '../auth/sessions';
import { authRoutes } from './routes/auth';
import { apiRoutes } from './routes';
import { HttpError } from './errors';
import { errorMessage } from '../lib/log';
import { audit } from '../lib/audit';
import { auditLog } from '../db/schema';
import { and, eq, gt, or, sql } from 'drizzle-orm';
import { demoRefusal } from '../demo/policy';
import { installPublicDemo } from '../demo/public';
import { requestScope, sealTripwire, STEP_UP_CODE, STEP_UP_MESSAGE, stepUpFresh, stepUpRule } from '../auth/step-up';
import { selfCheck } from '../services/health';

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
    /** Item 55: the request's own session (its row, public id, step-up time, second factor on). */
    authSession: SessionInfo | null;
    /** The newest audit id when a mutating request started (item 12). */
    auditMark?: number;
  }
  interface FastifyInstance {
    /** Item 57: in the public demo, every route registered (for the test that keeps reads reviewed). */
    publicDemoRoutes?: string[];
  }
}

/** Paths under /api that work without a session. */
const PUBLIC_API = new Set(['/api/v1/health', '/api/v1/auth/state', '/api/v1/auth/login', '/api/v1/auth/login/code', '/api/v1/auth/setup']);
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function latestAuditId(ctx: AppContext): Promise<number> {
  const [row] = await ctx.db.select({ id: sql<number>`coalesce(max(${auditLog.id}), 0)::bigint` }).from(auditLog);
  return Number(row?.id ?? 0);
}

/**
 * Whether a request runs an API route. Found while attacking the public demo (item 57): the router decodes %XX, so
 * "/%61pi/v1/audit" runs /api/v1/audit while its raw address does not start with /api/v1/, and the session check, the
 * header check and the demo's policy were skipped (the audit log was readable without signing in, on every
 * installation). Decided by the route that will run as well as by the address.
 */
export function isApi(req: { url: string; routeOptions: { url?: string } }): boolean {
  return req.url.startsWith('/api/v1/') || (req.routeOptions.url ?? '').startsWith('/api/v1/');
}

export async function buildApp(ctx: AppContext, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  // HTTPS when the install script provided a certificate (always in production).
  const app = Fastify({
    logger: opts.logger === false ? false : { level: process.env.HTTP_LOG_LEVEL ?? 'warn' },
    // Item 57: the public demo stands behind its edge, whose X-Forwarded-For names the visitor; it is
    // trusted from the edge's own address alone. Everywhere else, and without that address, nobody's.
    trustProxy: ctx.cfg.publicDemo?.edgeAddress ? [ctx.cfg.publicDemo.edgeAddress] : false,
    bodyLimit: 2 * 1024 * 1024,
    ...(ctx.cfg.tls ? { https: { cert: fs.readFileSync(ctx.cfg.tls.cert), key: fs.readFileSync(ctx.cfg.tls.key) } } : {}),
  }) as unknown as FastifyInstance;

  await app.register(cookie);
  app.decorateRequest('user', null);
  app.decorateRequest('authSession', null);
  app.decorateRequest('auditMark', undefined);
  // Item 57: before any route, so the limits wrap the routes they guard.
  if (ctx.cfg.publicDemo) app.decorate('publicDemoRoutes', installPublicDemo(app, ctx).routes);

  // Item 55: every request runs in a scope that knows its route, so a secret sealed by a route that is not
  // on the step-up table is refused (auth/step-up.ts). Callback style, so the hooks and the handler after it
  // run inside the scope.
  app.addHook('onRequest', (req, _reply, done) => {
    requestScope.run({ method: req.method, url: req.routeOptions.url ?? req.url.split('?')[0], onTable: false }, done);
  });
  const removeTripwire = ctx.box.onSeal((context) => sealTripwire(context));
  app.addHook('onClose', async () => {
    removeTripwire();
  });

  app.addHook('onRequest', async (req, reply) => {
    // Only /api/v1 has sessions and checks; other /api paths fall through to a plain 404.
    if (!isApi(req)) return;
    const url = req.url.split('?')[0];
    const resolved = await resolveSession(ctx.db, req.cookies[SESSION_COOKIE], ctx.clock.now());
    req.user = resolved?.user ?? null;
    req.authSession = resolved?.session ?? null;
    // Mutating API calls must come from our own UI: SameSite=Strict cookies plus
    // a custom header that a cross-site form cannot set.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-liminal'] !== '1') {
      return reply.code(403).send({ error: 'Missing X-Liminal header' });
    }
    if (!PUBLIC_API.has(req.routeOptions.url ?? url) && !req.user) {
      return reply.code(401).send({ error: 'Not signed in' });
    }
    // Item 44 (D-206): the demo lets through only what stays inside its pretend home; item 57: the
    // public demo only what replays it, and it hides the reads that show other visitors.
    const refusal = ctx.cfg.demo || ctx.cfg.publicDemo ? demoRefusal(req.method, req.routeOptions.url, !!ctx.cfg.publicDemo) : null;
    if (refusal) return reply.code(403).send({ error: refusal });
    if (MUTATING.has(req.method)) req.auditMark = await latestAuditId(ctx);
  });

  // Item 55: with the second factor on, the dangerous actions need a code entered on this session in the last
  // five minutes. Once the body is parsed, so a rule can look at it (a schedule that sets a secret), and
  // before it is validated, so nothing about the route is answered first.
  app.addHook('preValidation', async (req, reply) => {
    if (!isApi(req)) return;
    const rule = stepUpRule(req.method, req.routeOptions.url, req.body);
    const scope = requestScope.getStore();
    if (scope) scope.onTable = rule !== null;
    if (!rule || !req.user || !req.authSession?.secondFactor) return;
    if (stepUpFresh(req.authSession.stepUpAt, ctx.clock.now())) return;
    return reply.code(403).send({ error: STEP_UP_MESSAGE, code: STEP_UP_CODE });
  });

  // Every action is audited with its user (item 12). Routes write a specific entry
  // (what changed, on what); a successful change that wrote none gets a generic
  // one naming the route, so a new route cannot slip through unrecorded.
  app.addHook('onResponse', async (req, reply) => {
    if (req.auditMark === undefined || reply.statusCode >= 400) return;
    try {
      // Only entries of this request's user or address count; background tasks write their own in between.
      const mine = req.user ? or(eq(auditLog.userId, req.user.id), eq(auditLog.ip, req.ip)) : eq(auditLog.ip, req.ip);
      const [hit] = await ctx.db.select({ id: auditLog.id }).from(auditLog).where(and(gt(auditLog.id, req.auditMark), mine)).limit(1);
      if (hit) return;
      await audit(ctx, {
        userId: req.user?.id ?? null, action: `api.${req.method.toLowerCase()}`, subjectType: 'route',
        subjectId: req.routeOptions.url ?? req.url.split('?')[0], details: { status: reply.statusCode, params: req.params as Record<string, unknown> }, ip: req.ip,
      });
    } catch (err) {
      ctx.log.error('could not write the audit entry for a request', { url: req.url.split('?')[0], err: errorMessage(err) });
    }
  });

  // Security headers for every response, including the UI.
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    return payload;
  });

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown }, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, details: err.details });
    if (err.validation) return reply.code(400).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    // Never log the raw error object: database errors carry query parameters.
    ctx.log.error('unhandled request error', { method: req.method, url: req.url.split('?')[0], err: errorMessage(err) });
    return reply.code(500).send({ error: 'Internal error' });
  });

  // Item 56: the app's own check, read from outside by the self-update (deploy/self-update.sh): the commit it runs,
  // and "ok" only when every migration of this version is applied and the background work went round lately.
  app.get('/api/v1/health', async () => ({ ok: true, version: VERSION, commit: ctx.cfg.build.commit, selfCheck: await selfCheck(ctx) }));

  await authRoutes(app, ctx);
  for (const plugin of apiRoutes) await plugin(app, ctx);
  // Routes of the modules loaded at startup, below /api/v1/modules/<id> (item 15).
  ctx.modules.registerRoutes(app);

  // Anything else under /api, including paths from before /api/v1, is not found.
  app.all('/api/*', async (_req, reply) => reply.code(404).send({ error: 'Not found' }));

  // Serve the built UI (production). In development Vite serves it and proxies /api.
  if (ctx.cfg.webDir && fs.existsSync(path.join(ctx.cfg.webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: ctx.cfg.webDir, wildcard: false, index: false });
    const indexHtml = fs.readFileSync(path.join(ctx.cfg.webDir, 'index.html'));
    app.get('/', async (_req, reply) => reply.type('text/html').send(indexHtml));
    app.setNotFoundHandler(async (req, reply) => {
      if (req.method === 'GET' && !path.extname(req.url.split('?')[0])) {
        return reply.type('text/html').send(indexHtml);
      }
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  return app;
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, 'Not signed in');
  return req.user;
}

export function clientIp(req: FastifyRequest): string {
  return req.ip;
}

export type { FastifyInstance, FastifyReply, FastifyRequest };
