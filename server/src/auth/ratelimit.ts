// Rate limit for sign-in and setup (item 12). Failures are counted per key (a
// client address, a user id) in a fixed window; past the limit, attempts are
// refused before the password is checked, until the window ends. Kept in memory:
// a restart clears it, and only the owner can restart the app. Sign-in itself
// goes through SignInThrottle below (item 55).
import type { Clock } from '../context';

export interface LimitRule {
  /** Failures allowed inside the window before attempts are refused. */
  max: number;
  windowMs: number;
}

interface Bucket {
  failures: number;
  windowStart: number;
}

export interface LimitCheck {
  allowed: boolean;
  /** Seconds until attempts are accepted again (when not allowed). */
  retryAfterSeconds: number;
}

export class FailureLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly clock: Clock, private readonly rules: Record<string, LimitRule>) {}

  private bucket(kind: string, key: string): { b: Bucket | undefined; rule: LimitRule; id: string } {
    const rule = this.rules[kind];
    const id = `${kind}:${key}`;
    let b = this.buckets.get(id);
    if (b && this.clock.now().getTime() - b.windowStart >= rule.windowMs) {
      this.buckets.delete(id);
      b = undefined;
    }
    return { b, rule, id };
  }

  /** Whether an attempt may go ahead, for every key given ({ ip: '1.2.3.4', user: 'owner' }). */
  check(keys: Record<string, string>): LimitCheck {
    let wait = 0;
    for (const [kind, key] of Object.entries(keys)) {
      const { b, rule } = this.bucket(kind, key);
      if (b && b.failures >= rule.max) {
        wait = Math.max(wait, Math.ceil((b.windowStart + rule.windowMs - this.clock.now().getTime()) / 1000));
      }
    }
    return { allowed: wait === 0, retryAfterSeconds: wait };
  }

  /** Counts a failure; returns true when this failure reached a limit. */
  fail(keys: Record<string, string>): boolean {
    let reached = false;
    for (const [kind, key] of Object.entries(keys)) {
      const { b, rule, id } = this.bucket(kind, key);
      const next = b ?? { failures: 0, windowStart: this.clock.now().getTime() };
      next.failures++;
      this.buckets.set(id, next);
      if (next.failures === rule.max) reached = true;
    }
    if (this.buckets.size > 10_000) this.prune();
    return reached;
  }

  succeed(keys: Record<string, string>) {
    for (const [kind, key] of Object.entries(keys)) this.buckets.delete(`${kind}:${key}`);
  }

  private prune() {
    const now = this.clock.now().getTime();
    for (const [id, b] of this.buckets) {
      const rule = this.rules[id.split(':')[0]];
      if (!rule || now - b.windowStart >= rule.windowMs) this.buckets.delete(id);
    }
  }
}

/** The per-address sign-in limit: 5 failures in 15 minutes (D-103, kept in item 55). */
export const LOGIN_RULES: Record<string, LimitRule> = {
  ip: { max: 5, windowMs: 15 * 60_000 },
};

// ---------------------------------------------------------------------------
// Item 55: the sign-in throttle with device cookies (OWASP's "Slow down online guessing attacks with device
// cookies"). D-103 also refused a user name for 15 minutes after 10 failures from anywhere: anyone could
// keep the owner out for good by failing ten times every quarter of an hour. Now:
// - A browser with a valid device cookie for the user name typed (auth/devices.ts) is a trusted device. It
//   has a budget of its own (10 failures in 15 minutes); spent, that cookie counts as untrusted for 15
//   minutes. Nothing strangers do delays it.
// - Item 58: an address the user name signed in from before (the sign-in log, 90 days) is not delayed by the
//   user name's count below (`known`), so a new browser at home is not held off by what strangers do
//   elsewhere either. It keeps its own per-address limit, and its failures do not feed the name's count.
// - Every other client is untrusted. Failures count per address (5 in 15 minutes, as before) and per user
//   name for untrusted clients: 5 free, then a delay that doubles from 30 seconds and stops at 5 minutes
//   after each failure. Found in item 58's review: someone who fails again each time a delay ends keeps that
//   name delayed for as long as they keep at it, so a new browser on an address the owner never signed in
//   from can be held off; a device cookie or a known address cannot. The count fades 15 minutes after the
//   last failure; a success from an untrusted client clears it.
// - A delay is a 429 with Retry-After, before the password is checked. Every attempt counts before it is
//   checked (the routes), so requests sent at the same moment cannot all pass the check.
// ---------------------------------------------------------------------------

export interface ThrottleRules {
  ip: LimitRule;
  untrusted: { free: number; firstDelayMs: number; maxDelayMs: number; forgetMs: number };
  device: { max: number; windowMs: number; lockMs: number };
  /** Off in the demo: its one account's password is printed on the sign-in page. */
  perUser: boolean;
}

export const SIGN_IN_RULES: ThrottleRules = {
  ip: { max: 5, windowMs: 15 * 60_000 },
  untrusted: { free: 5, firstDelayMs: 30_000, maxDelayMs: 5 * 60_000, forgetMs: 15 * 60_000 },
  device: { max: 10, windowMs: 15 * 60_000, lockMs: 15 * 60_000 },
  perUser: true,
};

export interface ThrottleKeys {
  ip: string;
  /** The user name as typed, trimmed and lower case. */
  user: string;
  /** The nonce of a valid device cookie issued for this user name, or null. */
  device: string | null;
  /** Item 58: the user name signed in from this address before: the name's delay does not apply. */
  known?: boolean;
}

export interface ThrottleCheck extends LimitCheck {
  trusted: boolean;
}

const MAX_ENTRIES = 10_000;

export class SignInThrottle {
  private readonly ips: FailureLimiter;
  private readonly users = new Map<string, { failures: number; lastFailure: number; lockedUntil: number }>();
  private readonly devices = new Map<string, { failures: number; windowStart: number; lockedUntil: number }>();

  constructor(private readonly clock: Clock, private readonly rules: ThrottleRules = SIGN_IN_RULES) {
    this.ips = new FailureLimiter(clock, { ip: rules.ip });
  }

  private now() {
    return this.clock.now().getTime();
  }

  /** A device cookie counts while its own budget is not spent. */
  trusted(device: string | null): boolean {
    if (!device) return false;
    const d = this.devices.get(device);
    return !d || d.lockedUntil <= this.now();
  }

  private userEntry(user: string) {
    const u = this.users.get(user);
    if (u && this.now() - u.lastFailure >= this.rules.untrusted.forgetMs) {
      this.users.delete(user);
      return undefined;
    }
    return u;
  }

  check(keys: ThrottleKeys): ThrottleCheck {
    if (this.trusted(keys.device)) return { allowed: true, retryAfterSeconds: 0, trusted: true };
    let wait = this.ips.check({ ip: keys.ip }).retryAfterSeconds;
    const u = this.rules.perUser && !keys.known ? this.userEntry(keys.user) : undefined;
    if (u && u.lockedUntil > this.now()) wait = Math.max(wait, Math.ceil((u.lockedUntil - this.now()) / 1000));
    return { allowed: wait === 0, retryAfterSeconds: wait, trusted: false };
  }

  /** Counts a failure; `limited` when it started or lengthened a delay. */
  fail(keys: ThrottleKeys): { limited: boolean } {
    const now = this.now();
    if (this.trusted(keys.device)) {
      let d = this.devices.get(keys.device!);
      if (!d || now - d.windowStart >= this.rules.device.windowMs) d = { failures: 0, windowStart: now, lockedUntil: 0 };
      d.failures++;
      const spent = d.failures >= this.rules.device.max;
      if (spent) d = { failures: 0, windowStart: now, lockedUntil: now + this.rules.device.lockMs };
      this.devices.set(keys.device!, d);
      this.prune();
      return { limited: spent };
    }
    const ipLimited = this.ips.fail({ ip: keys.ip });
    if (!this.rules.perUser || keys.known) return { limited: ipLimited };
    const u = this.userEntry(keys.user) ?? { failures: 0, lastFailure: now, lockedUntil: 0 };
    u.failures++;
    u.lastFailure = now;
    const over = u.failures - this.rules.untrusted.free;
    if (over > 0) u.lockedUntil = now + Math.min(this.rules.untrusted.firstDelayMs * 2 ** Math.min(over - 1, 20), this.rules.untrusted.maxDelayMs);
    this.users.set(keys.user, u);
    this.prune();
    return { limited: ipLimited || over > 0 };
  }

  /**
   * A success clears the address and the device's failures. The user name's count for untrusted clients is
   * cleared only by a success from an untrusted client: the owner signing in on a trusted device must not
   * hand strangers five new free guesses.
   */
  succeed(keys: ThrottleKeys) {
    const trusted = this.trusted(keys.device);
    this.ips.succeed({ ip: keys.ip });
    if (keys.device) this.devices.delete(keys.device);
    // A known address (item 58) is not delayed by the name's count, so its success does not clear it either.
    if (!trusted && !keys.known) this.users.delete(keys.user);
  }

  private prune() {
    const now = this.now();
    if (this.users.size > MAX_ENTRIES) {
      for (const [k, u] of this.users) if (now - u.lastFailure >= this.rules.untrusted.forgetMs) this.users.delete(k);
      // Still too many (a flood of made-up names): drop the oldest. A dropped name has no delay.
      for (const k of this.users.keys()) {
        if (this.users.size <= MAX_ENTRIES) break;
        this.users.delete(k);
      }
    }
    if (this.devices.size > MAX_ENTRIES) {
      for (const [k, d] of this.devices) if (d.lockedUntil <= now && now - d.windowStart >= this.rules.device.windowMs) this.devices.delete(k);
    }
  }
}
/** Setup tokens are long and random; this only stops a loop. */
export const SETUP_RULES: Record<string, LimitRule> = {
  ip: { max: 10, windowMs: 15 * 60_000 },
};
