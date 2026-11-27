// Item 57: the public demo (docs/public-demo.md), the demo of item 44 made safe enough for strangers on
// the internet. demo/policy.ts narrows what may be changed; this file adds what a shared, public
// demo needs on top: limits per address on sign-ins and job starts and a cap on the jobs running at
// once, the container names a job may name, the reset timer, and a watch on the database so the app
// starts the story again when its database was emptied under it. Only loaded when cfg.publicDemo is set.
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import type { AppContext, Clock } from '../context';
import type { Config } from '../config';
import { inventoryItems, jobs } from '../db/schema';
import type { JobStatus } from '../db/schema';
import { HttpError, badRequest } from '../http/errors';
import { Semaphore } from '../lib/semaphore';
import { getState } from '../services/settings';
import { CONTAINER_UPDATE } from '../jobs/container';
import { addressKey } from './address';

export { addressKey };

/** The public demo's limits. Constants, said in docs/public-demo.md; the edge adds its own per request. */
export const PUBLIC_DEMO_LIMITS = {
  /** Sign-ins per address, counted whether they succeed or not: each one costs a 128 MiB scrypt hash. */
  signIns: { max: 10, windowMs: 10 * 60_000 },
  /** Jobs a visitor starts per address: Dry run, Patch now, a container update, an approval, the helper. */
  jobStarts: { max: 10, windowMs: 10 * 60_000 },
  /** Jobs queued or running at once, everyone's together. A job that waits for approval is not counted. */
  jobsAtOnce: 4,
  /**
   * Every change a visitor may make (preflight, collect, offer again, a job start...) per address: each
   * writes rows into a database that lives in memory until the next reset.
   */
  actions: { max: 120, windowMs: 10 * 60_000 },
} as const;

const CHANGES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** The statuses that occupy the runner (ACTIVE without awaiting_approval). */
const RUNNING: JobStatus[] = ['queued', 'running', 'waiting'];

/** The routes that start a job, and how many jobs a request asks for. */
const JOB_STARTS: Record<string, (req: FastifyRequest) => number> = {
  'POST /api/v1/jobs': (req) => {
    const b = (req.body ?? {}) as { type?: string; targetIds?: unknown[]; containers?: unknown[] };
    return b.type === CONTAINER_UPDATE ? (b.containers?.length ?? 0) : (b.targetIds?.length ?? 0);
  },
  'POST /api/v1/jobs/:id/approve': () => 1,
  'POST /api/v1/targets/:id/helper': () => 1,
};
const SIGN_IN = 'POST /api/v1/auth/login';

/** A count per key in a fixed window (in memory: a reset clears it, like everything else). */
export class WindowCounter {
  private readonly buckets = new Map<string, { count: number; start: number }>();

  constructor(private readonly clock: Clock, readonly max: number, readonly windowMs: number) {}

  private bucket(key: string) {
    const now = this.clock.now().getTime();
    const b = this.buckets.get(key);
    if (b && now - b.start < this.windowMs) return b;
    this.buckets.delete(key);
    return null;
  }

  /** How many more are allowed for this key now, and the seconds until its window ends. */
  left(key: string): { left: number; retryAfterSeconds: number } {
    const b = this.bucket(key);
    if (!b) return { left: this.max, retryAfterSeconds: 0 };
    return { left: Math.max(0, this.max - b.count), retryAfterSeconds: Math.max(1, Math.ceil((b.start + this.windowMs - this.clock.now().getTime()) / 1000)) };
  }

  add(key: string, n = 1) {
    const b = this.bucket(key) ?? { count: 0, start: this.clock.now().getTime() };
    b.count += n;
    this.buckets.set(key, b);
    if (this.buckets.size > 10_000) {
      for (const k of [...this.buckets.keys()]) this.bucket(k);
    }
  }
}

const minutes = (s: number) => `${Math.ceil(s / 60)} minute${Math.ceil(s / 60) === 1 ? '' : 's'}`;

function tooMany(reply: FastifyReply, retryAfterSeconds: number, message: string): never {
  reply.header('Retry-After', String(retryAfterSeconds));
  throw new HttpError(429, message);
}

type Handler = (this: FastifyInstance, req: FastifyRequest, reply: FastifyReply) => unknown;

/**
 * Wraps the routes that start jobs and the sign-in with the public demo's limits. Called by buildApp
 * before any route is registered (an onRoute hook sees only routes added after it). Returns every
 * route registered, for the test that keeps each read route reviewed (demo/public.test.ts).
 */
export function installPublicDemo(app: FastifyInstance, ctx: AppContext): { routes: string[] } {
  const routes: string[] = [];
  const signIns = new WindowCounter(ctx.clock, PUBLIC_DEMO_LIMITS.signIns.max, PUBLIC_DEMO_LIMITS.signIns.windowMs);
  const starts = new WindowCounter(ctx.clock, PUBLIC_DEMO_LIMITS.jobStarts.max, PUBLIC_DEMO_LIMITS.jobStarts.windowMs);
  // One job-starting request at a time, so the cap on jobs at once is exact.
  const oneAtATime = new Semaphore(1);

  const gateJobs = (key: string, original: Handler, count: (req: FastifyRequest) => number): Handler =>
    async function (this: FastifyInstance, req, reply) {
      return oneAtATime.run(async () => {
        const n = count(req);
        const who = addressKey(req.ip);
        const mine = starts.left(who);
        if (n > mine.left) {
          tooMany(reply, mine.retryAfterSeconds, `The public demo starts at most ${starts.max} jobs from one address in ${starts.windowMs / 60_000} minutes${mine.left ? `; ${mine.left} more now` : ''}. Try again in ${minutes(mine.retryAfterSeconds)}.`);
        }
        // Item 58 (the review): a job for the next window would hold a place for hours, past the reset, and
        // nobody may cancel it here. The public demo starts jobs now only, and counts only jobs that are due.
        if (key === 'POST /api/v1/jobs' && (req.body as { when?: string } | undefined)?.when === 'window') {
          throw new HttpError(403, 'The public demo runs jobs now only: a job for the next maintenance window would hold a place that the other visitors need.');
        }
        const now = ctx.clock.now();
        // Started jobs count (a waiting one is in the middle of its steps); a queued one only once it is due.
        const [{ n: running }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(jobs)
          .where(and(inArray(jobs.status, RUNNING), or(inArray(jobs.status, ['running', 'waiting']), isNull(jobs.runAfter), lte(jobs.runAfter, now))));
        if (running + n > PUBLIC_DEMO_LIMITS.jobsAtOnce) {
          tooMany(reply, 30, `The public demo runs at most ${PUBLIC_DEMO_LIMITS.jobsAtOnce} jobs at once for all its visitors, and ${running} ${running === 1 ? 'is' : 'are'} running now. Try again in a minute.`);
        }
        if (key === 'POST /api/v1/jobs') await onlyKnownContainers(ctx, req);
        const out = await original.call(this, req, reply);
        starts.add(who, n);
        return out;
      });
    };

  const gateSignIn = (original: Handler): Handler =>
    async function (this: FastifyInstance, req, reply) {
      const who = addressKey(req.ip);
      const mine = signIns.left(who);
      if (mine.left < 1) {
        tooMany(reply, mine.retryAfterSeconds, `Too many sign-ins from your address: the public demo allows ${signIns.max} in ${signIns.windowMs / 60_000} minutes. Try again in ${minutes(mine.retryAfterSeconds)}.`);
      }
      signIns.add(who);
      return original.call(this, req, reply);
    };

  // After the session and the policy (onRequest) and the schema: what is let through counts per address.
  const actions = new WindowCounter(ctx.clock, PUBLIC_DEMO_LIMITS.actions.max, PUBLIC_DEMO_LIMITS.actions.windowMs);
  app.addHook('preHandler', async (req, reply) => {
    if (!CHANGES.has(req.method) || `${req.method} ${req.routeOptions.url}` === SIGN_IN) return;
    const who = addressKey(req.ip);
    const mine = actions.left(who);
    if (mine.left < 1) {
      tooMany(reply, mine.retryAfterSeconds, `The public demo takes at most ${actions.max} actions from one address in ${actions.windowMs / 60_000} minutes. Try again in ${minutes(mine.retryAfterSeconds)}.`);
    }
    actions.add(who);
  });

  app.addHook('onRoute', (r: RouteOptions) => {
    for (const method of Array.isArray(r.method) ? r.method : [r.method]) {
      const key = `${method} ${r.url}`;
      routes.push(key);
      if (JOB_STARTS[key]) r.handler = gateJobs(key, r.handler as Handler, JOB_STARTS[key]) as RouteOptions['handler'];
      if (key === SIGN_IN) r.handler = gateSignIn(r.handler as Handler) as RouteOptions['handler'];
    }
  });
  return { routes };
}

/**
 * A container update names its containers as text, and the job keeps the name as its subject, which
 * every visitor sees in the job list: in the public demo only the pretend host's own containers.
 */
async function onlyKnownContainers(ctx: AppContext, req: FastifyRequest) {
  const b = (req.body ?? {}) as { type?: string; targetIds?: string[]; containers?: string[] };
  if (b.type !== CONTAINER_UPDATE || !b.containers?.length || b.targetIds?.length !== 1) return;
  const known = new Set((await ctx.db.select({ name: inventoryItems.name }).from(inventoryItems)
    .where(and(eq(inventoryItems.targetId, b.targetIds[0]), eq(inventoryItems.kind, 'container'), isNull(inventoryItems.vanishedAt)))).map((r) => r.name));
  if (b.containers.some((c) => !known.has(c))) throw badRequest('The public demo updates only the containers its pretend Docker host has.');
}

// ---- the reset ---------------------------------------------------------------------------------

let nextReset: Date | null = null;

/** What the sign-in state tells the banner (null outside the public demo). */
export function publicDemoInfo(cfg: Config): { resetMinutes: number; resetsAt: string | null } | null {
  if (!cfg.publicDemo) return null;
  return { resetMinutes: cfg.publicDemo.resetMinutes, resetsAt: nextReset?.toISOString() ?? null };
}

/** Calls onReset once, after `ms`; the banner says when. */
export function scheduleReset(ms: number, onReset: () => void, now: Date = new Date()): { resetsAt: Date; cancel(): void } {
  const resetsAt = new Date(now.getTime() + ms);
  nextReset = resetsAt;
  const timer = setTimeout(onReset, ms);
  return {
    resetsAt,
    cancel() {
      clearTimeout(timer);
      if (nextReset === resetsAt) nextReset = null;
    },
  };
}

/**
 * Watches the demo's marker row (seed.ts writes it with the time of the story). When it is gone or
 * names another story (the database container restarted with an empty tmpfs, or someone emptied it),
 * or the database cannot be read three times in a row, onLost is called once: the app exits and
 * Docker starts it again, and the new start plays the story from the beginning.
 */
export function watchDemoDatabase(ctx: Pick<AppContext, 'db'>, seededAt: string, onLost: (why: string) => void, intervalMs = 30_000): () => void {
  let failures = 0;
  let done = false;
  const lost = (why: string) => {
    if (done) return;
    done = true;
    clearInterval(timer);
    onLost(why);
  };
  const timer = setInterval(() => {
    getState<{ seededAt?: string }>(ctx, 'demo.database').then((m) => {
      failures = 0;
      if (m?.seededAt !== seededAt) lost('the demo database was emptied or replaced');
    }, (err: { code?: string; cause?: { code?: string } }) => {
      // No settings table (42P01): a new, empty database, as after the db container started again.
      if (err?.code === '42P01' || err?.cause?.code === '42P01') return lost('the demo database was emptied or replaced');
      if (++failures >= 3) lost('the demo database cannot be read');
    });
  }, intervalMs);
  return () => {
    done = true;
    clearInterval(timer);
  };
}

/** index.ts: the timer and the watch together; stop(why, exit code) is the app's own shutdown. */
export async function startPublicDemoReset(ctx: AppContext, stop: (why: string, code: number) => void): Promise<{ resetsAt: Date }> {
  const minutesToReset = ctx.cfg.publicDemo!.resetMinutes;
  const marker = await getState<{ seededAt?: string }>(ctx, 'demo.database');
  watchDemoDatabase(ctx, String(marker?.seededAt), (why) => {
    ctx.log.warn(`public demo: ${why}; exiting so it starts again from the beginning`);
    stop(`the public demo's database watch (${why})`, 1);
  });
  const timer = scheduleReset(minutesToReset * 60_000, () => stop(`the public demo's reset (every ${minutesToReset} minutes)`, 0));
  ctx.log.info('public demo: it starts again from the beginning at the time below', { resetsAt: timer.resetsAt.toISOString() });
  return { resetsAt: timer.resetsAt };
}
