import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type { AppContext } from '../context';
import { VERSION } from '../config';
import { resolveSession, SESSION_COOKIE, type SessionUser } from '../auth/sessions';
import { authRoutes } from './routes/auth';
import { apiRoutes } from './routes';
import { HttpError } from './errors';
import { errorMessage } from '../lib/log';

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

/** Paths under /api that work without a session. */
const PUBLIC_API = new Set(['/api/health', '/api/auth/state', '/api/auth/login', '/api/auth/setup']);

export async function buildApp(ctx: AppContext, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  // HTTPS when the install script provided a certificate (always in production).
  const app = Fastify({
    logger: opts.logger === false ? false : { level: process.env.HTTP_LOG_LEVEL ?? 'warn' },
    trustProxy: false,
    bodyLimit: 2 * 1024 * 1024,
    ...(ctx.cfg.tls ? { https: { cert: fs.readFileSync(ctx.cfg.tls.cert), key: fs.readFileSync(ctx.cfg.tls.key) } } : {}),
  }) as unknown as FastifyInstance;

  await app.register(cookie);
  app.decorateRequest('user', null);

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    const url = req.url.split('?')[0];
    req.user = await resolveSession(ctx.db, req.cookies[SESSION_COOKIE], ctx.clock.now());
    // Mutating API calls must come from our own UI: SameSite=Strict cookies plus
    // a custom header that a cross-site form cannot set.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-liminal'] !== '1') {
      return reply.code(403).send({ error: 'Missing X-Liminal header' });
    }
    if (!PUBLIC_API.has(url) && !req.user) {
      return reply.code(401).send({ error: 'Not signed in' });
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

  app.get('/api/health', async () => ({ ok: true, version: VERSION }));

  await authRoutes(app, ctx);
  for (const plugin of apiRoutes) await plugin(app, ctx);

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
