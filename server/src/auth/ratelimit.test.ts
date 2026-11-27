// Item 55: the sign-in throttle with device cookies, the device cookie itself and the short browser names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { FakeClock } from '../test/helpers';
import { SIGN_IN_RULES, SignInThrottle, type ThrottleKeys } from './ratelimit';
import { issueDeviceCookie, readDeviceCookie } from './devices';
import { SecretBox } from '../lib/secretbox';
import { shortBrowser } from './signin-log';

const stranger = (n: number): ThrottleKeys => ({ ip: `192.0.2.${n}`, user: 'owner', device: null });
const device: ThrottleKeys = { ip: '198.51.100.7', user: 'owner', device: 'nonce-of-the-owners-browser' };

test('strangers: five free, then a delay that doubles from 30 seconds and stops at five minutes', () => {
  const clock = new FakeClock();
  const t = new SignInThrottle(clock);
  for (let i = 0; i < 5; i++) {
    assert.equal(t.check(stranger(i)).allowed, true);
    t.fail(stranger(i));
  }
  const waits: number[] = [];
  for (let i = 5; i < 12; i++) {
    const c = t.check(stranger(i));
    if (i > 5) {
      assert.equal(c.allowed, false, 'delayed before the password is checked');
      waits.push(c.retryAfterSeconds);
      clock.advance(c.retryAfterSeconds * 1000);
      assert.equal(t.check(stranger(i)).allowed, true, 'and only that long');
    }
    t.fail(stranger(i));
  }
  assert.deepEqual(waits, [30, 60, 120, 240, 300, 300]);
  // Never for good: fifteen minutes without a failure, and the count is gone.
  clock.advance(15 * 60_000);
  assert.equal(t.check(stranger(99)).allowed, true);
  t.fail(stranger(99));
  assert.equal(t.check(stranger(98)).allowed, true, 'counting from the start again');
});

test('a trusted device is not delayed by strangers, and has a budget of its own', () => {
  const clock = new FakeClock();
  const t = new SignInThrottle(clock);
  for (let i = 0; i < 40; i++) {
    const c = t.check(stranger(i));
    if (!c.allowed) clock.advance(c.retryAfterSeconds * 1000);
    t.fail(stranger(i));
  }
  assert.equal(t.check(stranger(200)).allowed, false, 'strangers wait');
  assert.deepEqual(t.check(device), { allowed: true, retryAfterSeconds: 0, trusted: true });
  // Its own budget: ten failures, then it counts as a stranger for fifteen minutes.
  for (let i = 0; i < 10; i++) {
    assert.equal(t.check(device).trusted, true, `failure ${i + 1}`);
    t.fail(device);
  }
  const spent = t.check(device);
  assert.equal(spent.trusted, false);
  assert.equal(spent.allowed, false, 'a stranger now, and strangers wait');
  assert.ok(spent.retryAfterSeconds <= 300);
  clock.advance(15 * 60_000);
  assert.equal(t.check(device).trusted, true, 'trusted again');
});

test('a success from a stranger clears the strangers\' count; one from a trusted device does not', () => {
  const clock = new FakeClock();
  const t = new SignInThrottle(clock);
  for (let i = 0; i < 5; i++) t.fail(stranger(i));
  t.succeed(device);
  t.fail(stranger(6));
  assert.equal(t.check(stranger(7)).allowed, false, 'the owner signing in on a trusted device gives strangers no new free tries');
  clock.advance(30_000);
  t.succeed(stranger(8));
  for (let i = 0; i < 5; i++) t.fail(stranger(10 + i));
  assert.equal(t.check(stranger(20)).allowed, true, 'five free again after a stranger\'s success');
});

test('the per-address limit stays: five failures from one address, fifteen minutes', () => {
  const clock = new FakeClock();
  const t = new SignInThrottle(clock);
  const other = (user: string): ThrottleKeys => ({ ip: '203.0.113.5', user, device: null });
  for (let i = 0; i < 5; i++) t.fail(other(`name-${i}`));
  const c = t.check(other('another-name'));
  assert.equal(c.allowed, false);
  assert.equal(c.retryAfterSeconds, 900);
  assert.equal(t.check({ ...other('owner'), device: 'a-device' }).allowed, true, 'not for a trusted device');
});

test('in the demo there is no delay per user name (its password is public), only per address', () => {
  const t = new SignInThrottle(new FakeClock(), { ...SIGN_IN_RULES, perUser: false });
  for (let i = 0; i < 50; i++) t.fail(stranger(i));
  assert.equal(t.check(stranger(100)).allowed, true);
});

test('device cookies: signed, bound to the user name, a year at most; a changed one is nothing', () => {
  const box = new SecretBox(crypto.randomBytes(32));
  const now = new Date('2026-11-27T10:00:00Z');
  const c = issueDeviceCookie(box, ' Owner ', now);
  const read = readDeviceCookie(box, c, now);
  assert.equal(read?.user, 'owner');
  assert.ok(read!.nonce.length >= 20);
  assert.notEqual(readDeviceCookie(box, issueDeviceCookie(box, 'owner', now), now)!.nonce, read!.nonce, 'each its own');
  assert.equal(readDeviceCookie(box, `${c.slice(0, -1)}${c.endsWith('A') ? 'B' : 'A'}`, now), null);
  const parts = c.split('.');
  parts[1] = Buffer.from('admin').toString('base64url');
  assert.equal(readDeviceCookie(box, parts.join('.'), now), null, 'another name with the old signature');
  assert.equal(readDeviceCookie(new SecretBox(crypto.randomBytes(32)), c, now), null, 'another installation\'s key');
  assert.equal(readDeviceCookie(box, c, new Date(now.getTime() + 366 * 86400_000)), null, 'older than a year');
  assert.equal(readDeviceCookie(box, undefined, now), null);
  assert.equal(readDeviceCookie(box, 'x'.repeat(400), now), null);
});

test('browsers are named shortly', () => {
  assert.equal(shortBrowser('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0'), 'Edge 142 on Windows');
  assert.equal(shortBrowser('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Firefox 133 on Linux');
  assert.equal(shortBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), 'Safari 18 on iOS');
  assert.equal(shortBrowser('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'), 'Chrome 142 on Android');
  assert.equal(shortBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 15_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'), 'Safari 18 on macOS');
  assert.equal(shortBrowser('curl/8.5.0'), 'curl 8');
  assert.equal(shortBrowser(null), null);
  const odd = shortBrowser(`SomeScanner ${'x'.repeat(100)}\u0007`)!;
  assert.ok(odd.length <= 60 && odd.startsWith('SomeScanner') && !odd.includes('\u0007'));
});
