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
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out;
}
