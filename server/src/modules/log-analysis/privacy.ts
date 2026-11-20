// Redaction before data leaves the network (item 13e): user names, IP addresses,
// host names and domain names become stable placeholders (<IP-1>, <HOST-2>, ...).
// The same value always gets the same placeholder within one request, so the
// model can still tell them apart, and the map turns the answer back for the UI.

const TLD = 'lan|local|localdomain|home|internal|intranet|corp|arpa|com|net|org|io|dev|app|cloud|se|no|dk|fi|de|nl|uk|eu|fr|us|ch|at|be|info|biz|me|xyz';

const USER_PATTERNS: RegExp[] = [
  /\b(?:for|by) (?:invalid )?user ([A-Za-z0-9._$-]+)/g,
  /\bAccepted \w+ for ([A-Za-z0-9._$-]+)/g,
  // The lookahead keeps "invalid" from being taken for the user name after the rule above ran.
  /\bFailed password for (?:invalid user )?(?!invalid user )([A-Za-z0-9._$-]+)/g,
  /\buser(?:name)?[=:]\s*"?([A-Za-z0-9._$-]+)/gi,
  /\b(?:Account Name|Logon Account|User Name):\s+([A-Za-z0-9._$-]+)/g,
  /\b([A-Za-z0-9._-]+@(?:pam|pve|pbs))\b/g,
  /\b[A-Za-z0-9-]{1,15}\\([A-Za-z0-9._$-]+)\b/g,
];

export class Redactor {
  private readonly toPlaceholder = new Map<string, string>();
  private readonly counters: Record<string, number> = {};

  /** Names of the homelab's own machines, redacted wherever they appear. */
  constructor(private readonly knownHosts: string[] = []) {}

  private placeholder(kind: string, value: string): string {
    const key = `${kind}:${value.toLowerCase()}`;
    let p = this.toPlaceholder.get(key);
    if (!p) {
      this.counters[kind] = (this.counters[kind] ?? 0) + 1;
      p = `<${kind}-${this.counters[kind]}>`;
      this.toPlaceholder.set(key, p);
      this.original.set(p, value);
    }
    return p;
  }

  readonly original = new Map<string, string>();

  redact(text: string): string {
    let t = text;
    // E-mail addresses and user@domain first, as users.
    t = t.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m) => this.placeholder('USER', m));
    for (const re of USER_PATTERNS) {
      t = t.replace(re, (m, user: string) => (user.startsWith('<') ? m : m.replace(user, this.placeholder('USER', user))));
    }
    t = t.replace(/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, (m) => (/[a-f]/i.test(m) || m.split(':').length > 4 ? this.placeholder('IP', m) : m));
    t = t.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (m) => this.placeholder('IP', m));
    t = t.replace(new RegExp(`\\b(?:[A-Za-z0-9-]+\\.)+(?:${TLD})\\b`, 'gi'), (m) => this.placeholder(this.knownHosts.some((h) => m.toLowerCase().startsWith(`${h.toLowerCase()}.`)) ? 'HOST' : 'DOMAIN', m));
    for (const h of this.knownHosts) {
      if (h.length < 3) continue;
      t = t.replace(new RegExp(`\\b${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), (m) => this.placeholder('HOST', m));
    }
    return t;
  }

  /** placeholder -> original, stored with the analysis. */
  map(): Record<string, string> {
    return Object.fromEntries(this.original);
  }
}

/** Turns placeholders in the model's answer back into the real values. */
export function restore(text: string, map: Record<string, string>): string {
  return text.replace(/<(?:USER|IP|HOST|DOMAIN)-\d+>/g, (p) => map[p] ?? p);
}

/** Whether a backend address is on the owner's own network (no redaction needed there). */
export function isLocalAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home') || host.endsWith('.internal') || !host.includes('.')) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return host === '::1' || host.startsWith('fd') || host.startsWith('fe80');
}
