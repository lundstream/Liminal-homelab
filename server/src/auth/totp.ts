// Item 55: time-based one-time codes (RFC 6238 over RFC 4226's HOTP) with Node's own crypto. HMAC-SHA1,
// 6 digits, 30-second steps; a code is accepted for the step before and after the current one (a clock a
// little off), and the caller refuses a step it has already accepted for that user (replay).
import crypto from 'node:crypto';

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Steps accepted on either side of the current one. */
export const TOTP_WINDOW = 1;

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 without padding (what authenticator apps expect in otpauth URIs). */
export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const v = B32.indexOf(ch);
    if (v < 0) throw new Error('Not base32');
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4226: HMAC-SHA1 of the 8-byte counter, dynamic truncation, the last `digits` decimal digits. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** The step a moment falls in (RFC 6238: T = floor((unix time - T0) / X), T0 = 0). */
export function totpStep(timeMs: number, stepSeconds = TOTP_STEP_SECONDS): number {
  return Math.floor(timeMs / 1000 / stepSeconds);
}

export function totpAt(secret: Buffer, timeMs: number, digits = TOTP_DIGITS): string {
  return hotp(secret, totpStep(timeMs), digits);
}

/**
 * The step whose code this is, looking one step back and one ahead, or null. Every candidate is compared
 * in constant time, and all three are always computed, so the time taken says nothing about which matched.
 */
export function matchTotp(secret: Buffer, code: string, timeMs: number, window = TOTP_WINDOW): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = totpStep(timeMs);
  let found: number | null = null;
  const given = Buffer.from(code);
  for (let d = -window; d <= window; d++) {
    const step = now + d;
    if (step < 0) continue;
    const ok = crypto.timingSafeEqual(Buffer.from(hotp(secret, step)), given);
    if (ok && found === null) found = step;
  }
  return found;
}

/** 160 bits, the length RFC 4226 recommends for HMAC-SHA1. */
export function newTotpSecret(): Buffer {
  return crypto.randomBytes(20);
}

/** The URI authenticator apps read from the QR code (Google's Key Uri Format). */
export function otpauthUri(o: { issuer: string; account: string; secret: string }): string {
  const label = `${encodeURIComponent(o.issuer)}:${encodeURIComponent(o.account)}`;
  const q = new URLSearchParams({ secret: o.secret, issuer: o.issuer, algorithm: 'SHA1', digits: String(TOTP_DIGITS), period: String(TOTP_STEP_SECONDS) });
  return `otpauth://totp/${label}?${q.toString().replace(/\+/g, '%20')}`;
}

/** A code as people type it: spaces and dashes are left out. */
export function normaliseCode(text: string): string {
  return String(text ?? '').replace(/[\s-]/g, '').toUpperCase().slice(0, 64);
}
