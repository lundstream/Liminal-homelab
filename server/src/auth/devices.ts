// Item 55: device cookies (OWASP, "Slow down online guessing attacks with device cookies"). A browser that
// signed in successfully gets a long-lived cookie naming the user name, signed with a key derived from the
// app's secret key. At the next sign-in it marks the browser as a device this user has signed in from: it
// gets a small budget of failures of its own, and the delays that strangers' failures cause for the user
// name do not apply to it (auth/ratelimit.ts). The cookie opens nothing by itself: it is not a session.
import crypto from 'node:crypto';
import type { SecretBox } from '../lib/secretbox';

export const DEVICE_COOKIE = 'liminal_device';
export const DEVICE_MAX_AGE_SECONDS = 365 * 86400;
const PURPOSE = 'device-cookie';

export interface DeviceCookie {
  /** The user name it was issued for, lower case. */
  user: string;
  /** Its own random part: the key of its failure budget. */
  nonce: string;
}

export function issueDeviceCookie(box: SecretBox, username: string, now: Date): string {
  const user = Buffer.from(username.trim().toLowerCase().slice(0, 64)).toString('base64url');
  const issued = Math.floor(now.getTime() / 1000).toString(36);
  const nonce = crypto.randomBytes(16).toString('base64url');
  const body = `v1.${user}.${issued}.${nonce}`;
  return `${body}.${box.mac(PURPOSE, body)}`;
}

/** The cookie's user name and nonce when its signature holds and it is less than a year old; otherwise null. */
export function readDeviceCookie(box: SecretBox, value: string | undefined, now: Date): DeviceCookie | null {
  if (!value || value.length > 300) return null;
  const parts = value.split('.');
  if (parts.length !== 5 || parts[0] !== 'v1') return null;
  const body = parts.slice(0, 4).join('.');
  const expected = Buffer.from(box.mac(PURPOSE, body));
  const given = Buffer.from(parts[4]);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  const issued = parseInt(parts[2], 36) * 1000;
  if (!Number.isFinite(issued) || now.getTime() - issued > DEVICE_MAX_AGE_SECONDS * 1000 || issued - now.getTime() > 86400_000) return null;
  return { user: Buffer.from(parts[1], 'base64url').toString(), nonce: parts[3] };
}
