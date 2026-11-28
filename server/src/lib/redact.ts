// Keeps secrets out of job logs and exported log text (item 18d). Applied to
// every job log line when it is written and again when a log is exported.
// Liminal never logs credentials on purpose; this is the second line of defence
// for text that comes from targets, error messages or third-party tools.

const RULES: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[private key redacted]'],
  [/PVEAPIToken=[^\s'"]+/g, 'PVEAPIToken=[redacted]'],
  [/(Authorization\s*[:=]\s*)(Bearer\s+|Basic\s+|PVEAPIToken=)?[^\s'",]+/gi, '$1[redacted]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [redacted]'],
  [/((?:x-api-key|api[-_]?key|password|passwd|passphrase|secret|token[-_]?secret|client[-_]?secret)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}&]+)/gi, '$1[redacted]'],
  [/\b(sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9]{20,})/g, '[api key redacted]'],
  // Item 65b: a user name and password inside an address (https://user:password@host/).
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi, '$1[redacted]@'],
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out;
}

/**
 * Item 65b (brief continuation 10): an address as it may be named, logged, mailed or exported: without its user part
 * (a user name and password) and with every query value replaced (a signed address carries its signature there), then
 * through the redaction above. What is stored keeps the whole address, so the check still works.
 */
export function safeAddress(address: string): string {
  try {
    const u = new URL(address);
    const keys = [...new Set([...u.searchParams.keys()])];
    const query = keys.length ? `?${keys.map((k) => `${encodeURIComponent(k)}=…`).join('&')}` : u.search ? '?…' : '';
    return redactSecrets(`${u.protocol}//${u.host}${u.pathname}${query}`);
  } catch {
    // Not an address a check could call; still nothing after a user part or a question mark is shown.
    return redactSecrets(address.replace(/^([^/]*\/\/)[^/?#]*@/, '$1').replace(/\?.*$/, '?…'));
  }
}
