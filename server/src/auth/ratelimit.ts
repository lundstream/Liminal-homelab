// Rate limit for sign-in and setup (item 12). Failures are counted per client
// address and per user name in a fixed window; past the limit, attempts are
// refused before the password is checked, until the window ends. Kept in memory:
// a restart clears it, and only the owner can restart the app. A successful
// sign-in clears both counters.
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

/** The sign-in limits: 5 failures per address or 10 per user name in 15 minutes. */
export const LOGIN_RULES: Record<string, LimitRule> = {
  ip: { max: 5, windowMs: 15 * 60_000 },
  user: { max: 10, windowMs: 15 * 60_000 },
};
/** Setup tokens are long and random; this only stops a loop. */
export const SETUP_RULES: Record<string, LimitRule> = {
  ip: { max: 10, windowMs: 15 * 60_000 },
};
