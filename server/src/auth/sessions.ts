import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { sessions, users } from '../db/schema';

export const SESSION_COOKIE = 'liminal_session';
const ABSOLUTE_TTL_MS = 7 * 24 * 3600_000; // a session never lives longer than 7 days
const IDLE_TTL_MS = 24 * 3600_000; // and ends after 24 hours without use

export interface SessionUser {
  id: string;
  username: string;
}

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export async function createSession(db: Db, userId: string, meta: { ip?: string; userAgent?: string }, now = new Date()) {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + ABSOLUTE_TTL_MS),
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 300) ?? null,
  });
  return { token, maxAgeSeconds: ABSOLUTE_TTL_MS / 1000 };
}

export async function resolveSession(db: Db, token: string | undefined, now = new Date()): Promise<SessionUser | null> {
  if (!token || token.length > 100) return null;
  const id = hashToken(token);
  const rows = await db
    .select({ id: users.id, username: users.username, lastSeenAt: sessions.lastSeenAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, now)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (now.getTime() - row.lastSeenAt.getTime() > IDLE_TTL_MS) {
    await db.delete(sessions).where(eq(sessions.id, id));
    return null;
  }
  // Touch at most once a minute to keep writes low.
  if (now.getTime() - row.lastSeenAt.getTime() > 60_000) {
    await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, id));
  }
  return { id: row.id, username: row.username };
}

export async function deleteSession(db: Db, token: string | undefined) {
  if (!token) return;
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

export async function deleteUserSessions(db: Db, userId: string) {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

export async function pruneSessions(db: Db, now = new Date()) {
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
}

export async function userCount(db: Db): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(users);
  return r?.n ?? 0;
}

// ---------------------------------------------------------------------------
// First-run setup token. While no user exists, creating the admin requires a
// token written to the data directory and the log, so another machine on the
// LAN cannot claim the instance first.
// ---------------------------------------------------------------------------
export function setupTokenPath(dataDir: string) {
  return path.join(dataDir, 'setup-token');
}

export function ensureSetupToken(dataDir: string): string {
  const file = setupTokenPath(dataDir);
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  fs.mkdirSync(dataDir, { recursive: true });
  const token = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(file, token + '\n', { mode: 0o600 });
  return token;
}

export function checkSetupToken(dataDir: string, given: string): boolean {
  const file = setupTokenPath(dataDir);
  if (!fs.existsSync(file) || typeof given !== 'string') return false;
  const expected = Buffer.from(fs.readFileSync(file, 'utf8').trim());
  const got = Buffer.from(given.trim());
  return expected.length === got.length && crypto.timingSafeEqual(expected, got);
}

export function removeSetupToken(dataDir: string) {
  fs.rmSync(setupTokenPath(dataDir), { force: true });
}
