// Item 55: the second factor. A time-based one-time code (auth/totp.ts) whose secret is sealed like every
// other secret (`user:<id>:totp`), and ten recovery codes, each usable once, of which only an HMAC keyed
// by the app's secret key is kept. Set up from Settings, Account: the secret is shown once (a QR code, the
// text and the otpauth:// URI) and switched on only after a current code was typed.
import crypto from 'node:crypto';
import { and, count, eq, isNull, lt, or } from 'drizzle-orm';
import type { AppContext } from '../context';
import type { Db } from '../db';
import { recoveryCodes, sessions, users } from '../db/schema';
import { HttpError } from '../http/errors';
import { BRAND } from '../brand';
import { base32Decode, base32Encode, matchTotp, newTotpSecret, normaliseCode, otpauthUri } from './totp';
import { encodeQr, qrRows } from '../lib/qr';
import { endOtherSessions } from './sessions';

export const RECOVERY_CODE_COUNT = 10;
/** Crockford's base32: no I, L, O or U, so a code read aloud or from paper is not mistaken. */
const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RECOVERY_LENGTH = 12; // 60 bits

const sealContext = (userId: string) => `user:${userId}:totp`;

type Ctx = Pick<AppContext, 'db' | 'box' | 'clock'>;

export interface SecondFactorState {
  enabled: boolean;
  enabledAt: Date | null;
  /** A secret was made and not yet confirmed with a code. */
  pending: boolean;
  recoveryCodesLeft: number;
}

export async function secondFactorState(ctx: Pick<AppContext, 'db'>, userId: string): Promise<SecondFactorState> {
  const [u] = await ctx.db.select({ secret: users.totpSecret, enabledAt: users.totpEnabledAt }).from(users).where(eq(users.id, userId));
  const [left] = await ctx.db.select({ n: count() }).from(recoveryCodes).where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
  return { enabled: !!u?.enabledAt, enabledAt: u?.enabledAt ?? null, pending: !!u?.secret && !u.enabledAt, recoveryCodesLeft: u?.enabledAt ? Number(left?.n ?? 0) : 0 };
}

export interface SetupStart {
  /** The secret in base32, shown once. */
  secret: string;
  uri: string;
  /** The QR code of the URI, rows of 0 and 1 (lib/qr.ts); the UI draws it. */
  qr: string[];
}

/** Makes a new secret (replacing one not yet confirmed); refused while the second factor is on. */
export async function beginSetup(ctx: Ctx, user: { id: string; username: string }): Promise<SetupStart> {
  const [u] = await ctx.db.select({ enabledAt: users.totpEnabledAt }).from(users).where(eq(users.id, user.id));
  if (!u) throw new HttpError(404, 'No such user');
  if (u.enabledAt) throw new HttpError(409, 'The second factor is already on. Turn it off first to set up another device.');
  const secret = base32Encode(newTotpSecret());
  await ctx.db.update(users).set({ totpSecret: ctx.box.seal(secret, sealContext(user.id)), totpLastStep: null }).where(and(eq(users.id, user.id), isNull(users.totpEnabledAt)));
  const uri = otpauthUri({ issuer: BRAND.name, account: user.username, secret });
  return { secret, uri, qr: qrRows(encodeQr(uri)) };
}

/**
 * Switches the second factor on when the code is right for the secret being set up, and returns the ten
 * recovery codes (shown once). Null when the code is wrong.
 */
export async function confirmSetup(ctx: Ctx, userId: string, code: string, keepSessionId?: string): Promise<{ codes: string[]; otherSessionsEnded: number } | null> {
  const [u] = await ctx.db.select({ secret: users.totpSecret, enabledAt: users.totpEnabledAt }).from(users).where(eq(users.id, userId));
  if (!u) throw new HttpError(404, 'No such user');
  if (u.enabledAt) throw new HttpError(409, 'The second factor is already on');
  if (!u.secret) throw new HttpError(409, 'Start the setup first: there is no secret to confirm');
  const step = matchTotp(base32Decode(ctx.box.open(u.secret, sealContext(userId))), normaliseCode(code), ctx.clock.now().getTime());
  if (step === null) return null;
  // Only if the secret is still the one the code was checked against (a second setup in between). Item 65d (the second
  // outside review): the factor goes on and every other session (opened with the password alone) ends in one
  // transaction, and the update locks the user's row, which a sign-in reads again before it makes its session.
  const ended = await ctx.db.transaction(async (tx) => {
    const on = await tx.update(users).set({ totpEnabledAt: ctx.clock.now(), totpLastStep: step })
      .where(and(eq(users.id, userId), isNull(users.totpEnabledAt), eq(users.totpSecret, u.secret!))).returning({ id: users.id });
    if (!on.length) return null;
    return keepSessionId ? endOtherSessions(tx, userId, keepSessionId) : 0;
  });
  if (ended === null) throw new HttpError(409, 'The setup changed meanwhile: start it again');
  return { codes: await replaceRecoveryCodes(ctx, userId), otherSessionsEnded: ended };
}

/** A code from the app or a recovery code; each step and each recovery code is accepted only once. */
export async function verifySecondFactor(ctx: Ctx, userId: string, code: string): Promise<'totp' | 'recovery' | null> {
  const [u] = await ctx.db.select({ secret: users.totpSecret, enabledAt: users.totpEnabledAt }).from(users).where(eq(users.id, userId));
  if (!u?.secret || !u.enabledAt) return null;
  const c = normaliseCode(code);
  if (/^\d{6}$/.test(c)) {
    const step = matchTotp(base32Decode(ctx.box.open(u.secret, sealContext(userId))), c, ctx.clock.now().getTime());
    if (step === null) return null;
    // Never the same step twice (nor an earlier one): one statement, so two requests cannot both win.
    const won = await ctx.db.update(users).set({ totpLastStep: step })
      .where(and(eq(users.id, userId), or(isNull(users.totpLastStep), lt(users.totpLastStep, step)))).returning({ id: users.id });
    return won.length ? 'totp' : null;
  }
  const r = recoveryForm(c);
  if (!r) return null;
  const used = await ctx.db.update(recoveryCodes).set({ usedAt: ctx.clock.now() })
    .where(and(eq(recoveryCodes.userId, userId), eq(recoveryCodes.codeHash, hashRecovery(ctx, userId, r)), isNull(recoveryCodes.usedAt)))
    .returning({ id: recoveryCodes.id });
  return used.length ? 'recovery' : null;
}

/** Ten new recovery codes; the old ones stop working. */
export async function replaceRecoveryCodes(ctx: Ctx, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => newRecoveryCode());
  await ctx.db.transaction(async (tx) => {
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    await tx.insert(recoveryCodes).values(codes.map((c) => {
      const form = recoveryForm(normaliseCode(c));
      if (!form) throw new Error('A new recovery code is not in its own alphabet');
      return { userId, codeHash: hashRecovery(ctx, userId, form), createdAt: ctx.clock.now() };
    }));
  });
  return codes;
}

/**
 * Switches the second factor off: the secret, the last step and the recovery codes go. Needs only the
 * database, so the console command (cli.ts disable-2fa) can do it without the secret key.
 */
export async function disableSecondFactor(db: Db, userId: string): Promise<boolean> {
  const [was] = await db.select({ secret: users.totpSecret }).from(users).where(eq(users.id, userId));
  await db.update(users).set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null }).where(eq(users.id, userId));
  await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
  await db.update(sessions).set({ stepUpAt: null }).where(eq(sessions.userId, userId));
  return !!was?.secret;
}

function newRecoveryCode(): string {
  const bytes = crypto.randomBytes(RECOVERY_LENGTH);
  let s = '';
  for (const b of bytes) s += RECOVERY_ALPHABET[b & 31];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** A typed recovery code in its stored form (Crockford: O is 0, I and L are 1), or null if it cannot be one. */
function recoveryForm(c: string): string | null {
  const s = c.replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== RECOVERY_LENGTH || [...s].some((ch) => !RECOVERY_ALPHABET.includes(ch))) return null;
  return s;
}

const hashRecovery = (ctx: Pick<AppContext, 'box'>, userId: string, code: string) => ctx.box.mac('recovery-code', `${userId}:${code}`);
