// Item 55: the sign-in log. Every attempt: when, the user name as typed (cut to 64 characters), the
// address, the browser (the user agent, shortened) and how it ended. Kept 90 days (the hourly cleanup).
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { signIns, users, type SignInResult } from '../db/schema';

export const SIGN_IN_KEEP_DAYS = 90;

const BROWSERS: Array<[RegExp, string]> = [
  [/\bEdg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
  [/\bOPR\/(\d+)/, 'Opera'],
  [/\bFxiOS\/(\d+)/, 'Firefox'],
  [/\bFirefox\/(\d+)/, 'Firefox'],
  [/\bCriOS\/(\d+)/, 'Chrome'],
  [/\bHeadlessChrome\/(\d+)/, 'Headless Chrome'],
  [/\bChrome\/(\d+)/, 'Chrome'],
  [/\bVersion\/(\d+)[\d.]*.*\bSafari\//, 'Safari'],
  [/\bcurl\/(\d+)/, 'curl'],
  [/\bWget\/(\d+)/, 'Wget'],
  [/\bnode(?:-fetch)?\/?(\d*)/i, 'Node.js'],
];

const SYSTEMS: Array<[RegExp, string]> = [
  [/Windows NT/, 'Windows'],
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/Android/, 'Android'],
  [/CrOS/, 'ChromeOS'],
  [/Linux|X11/, 'Linux'],
];

/** "Firefox 133 on Linux"; an unknown agent is cut to its first 60 characters; nothing is "unknown". */
export function shortBrowser(userAgent: string | null | undefined): string | null {
  const ua = String(userAgent ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!ua) return null;
  let name: string | null = null;
  for (const [re, label] of BROWSERS) {
    const m = re.exec(ua);
    if (m) {
      name = m[1] ? `${label} ${m[1]}` : label;
      break;
    }
  }
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1] ?? null;
  if (name) return system ? `${name} on ${system}` : name;
  return ua.length > 60 ? `${ua.slice(0, 59)}…` : ua;
}

export interface SignInAttempt {
  username: string;
  userId: string | null;
  ip: string | null;
  userAgent: string | null | undefined;
  result: SignInResult;
  sessionId?: string | null;
}

export async function recordSignIn(ctx: Pick<AppContext, 'db' | 'log' | 'clock'>, a: SignInAttempt): Promise<number | null> {
  try {
    const [row] = await ctx.db.insert(signIns).values({
      ts: ctx.clock.now(),
      username: String(a.username ?? '').slice(0, 64),
      userId: a.userId,
      ip: a.ip,
      browser: shortBrowser(a.userAgent),
      result: a.result,
      sessionId: a.sessionId ?? null,
    }).returning({ id: signIns.id });
    return row.id;
  } catch (err) {
    // Like the audit log: never break the sign-in itself, but say so.
    ctx.log.error('sign-in log write failed', { result: a.result, err: (err as Error).message });
    return null;
  }
}

/**
 * Item 58: whether this user name (trimmed, lower case) signed in from this address before, in the days the log
 * keeps: such an address gets a budget of its own in the sign-in throttle (auth/ratelimit.ts).
 */
export async function signedInFromBefore(ctx: Pick<AppContext, 'db'>, user: string, ip: string): Promise<boolean> {
  const [row] = await ctx.db.select({ id: signIns.id }).from(signIns).innerJoin(users, eq(users.id, signIns.userId))
    .where(and(sql`lower(${users.username}) = ${user}`, eq(signIns.ip, ip), inArray(signIns.result, ['success', 'recovery_code'])))
    .limit(1);
  return !!row;
}

/** The row of a sign-in that asked for a code, finished: how it ended and the session it made. */
export async function finishSignIn(ctx: Pick<AppContext, 'db' | 'clock'>, id: number, result: SignInResult, sessionId: string | null) {
  await ctx.db.update(signIns).set({ result, sessionId, ts: ctx.clock.now() }).where(and(eq(signIns.id, id), eq(signIns.result, 'code_asked')));
}

export async function listSignIns(ctx: Pick<AppContext, 'db'>, opts: { before?: number; limit: number }) {
  const rows = await ctx.db.select().from(signIns)
    .where(opts.before ? lt(signIns.id, opts.before) : undefined)
    .orderBy(desc(signIns.id)).limit(opts.limit + 1);
  return { entries: rows.slice(0, opts.limit), more: rows.length > opts.limit };
}

export async function pruneSignIns(ctx: Pick<AppContext, 'db' | 'clock'>): Promise<number> {
  const cutoff = new Date(ctx.clock.now().getTime() - SIGN_IN_KEEP_DAYS * 86400_000);
  const gone = await ctx.db.delete(signIns).where(lt(signIns.ts, cutoff)).returning({ id: signIns.id });
  return gone.length;
}
