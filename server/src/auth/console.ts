// The console's own commands (cli.ts), here so the tests can run them. They need a shell on the machine
// (`docker compose exec app ...`), never the web: that is what makes them a way back in.
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { auditLog, users } from '../db/schema';
import { hashPassword } from './password';
import { deleteUserSessions } from './sessions';
import { disableSecondFactor } from './second-factor';

async function userNamed(db: Db, username: string) {
  const [user] = await db.select().from(users).where(sql`lower(${users.username}) = lower(${username})`);
  if (!user) throw new Error(`no user named ${username}`);
  return user;
}

/** A new random password; every session ends. */
export async function resetPassword(db: Db, username: string): Promise<{ username: string; password: string }> {
  const user = await userNamed(db, username);
  const pw = crypto.randomBytes(15).toString('base64url');
  await db.update(users).set({ passwordHash: await hashPassword(pw) }).where(sql`${users.id} = ${user.id}`);
  await deleteUserSessions(db, user.id);
  await db.insert(auditLog).values({ userId: null, action: 'auth.password_reset_cli', subjectType: 'user', subjectId: user.id });
  return { username: user.username, password: pw };
}

/**
 * Item 55: the way back in when the device with the codes is lost: the second factor off (its secret, the
 * recovery codes), every session of the user ended, an audit entry. The password stays as it is.
 */
export async function disableSecondFactorFromConsole(db: Db, username: string): Promise<{ username: string; wasOn: boolean }> {
  const user = await userNamed(db, username);
  const wasOn = user.totpEnabledAt !== null;
  await disableSecondFactor(db, user.id);
  await deleteUserSessions(db, user.id);
  await db.insert(auditLog).values({ userId: null, action: 'auth.second_factor_disabled_cli', subjectType: 'user', subjectId: user.id, details: { wasOn } });
  return { username: user.username, wasOn };
}
