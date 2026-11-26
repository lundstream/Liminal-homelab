// Item 33 in the dev environment against a real model: sets the app's language model through the
// API, writes one report and prints what came back (state, attempts, the prose, the problems).
//   node scripts/report-dev.mjs <ollama url> <model> [days]
// With LIMINAL_USER / LIMINAL_PASSWORD for the dev admin (default user "owner").
const API = process.env.LIMINAL_API ?? 'http://127.0.0.1:3400';
const [url, model, days = '7'] = process.argv.slice(2);
if (!url || !model) { console.error('usage: node scripts/report-dev.mjs <ollama url> <model> [days]'); process.exit(2); }
let cookie = '';
async function call(method, path, body) {
  const res = await fetch(API + path, { method, headers: { cookie, 'x-liminal': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
await call('POST', '/api/v1/auth/login', { username: process.env.LIMINAL_USER ?? 'owner', password: process.env.LIMINAL_PASSWORD ?? 'a long dev password 123' });
await call('PUT', '/api/v1/settings/llm', { kind: 'ollama', url, model, contextSize: 16384, maxTokens: 16000 });
const started = Date.now();
await call('POST', '/api/v1/modules/reports/write', { days: Number(days) });
let o;
do {
  await new Promise((r) => setTimeout(r, 2000));
  o = await call('GET', '/api/v1/modules/reports/overview');
} while (o.writing);
const r = (await call('GET', `/api/v1/modules/reports/reports/${o.reports[0].id}`)).report;
console.log(`${r.state} after ${((Date.now() - started) / 1000).toFixed(0)} s, ${r.attempts} attempt(s), ${r.facts.length} facts, model ${r.model}`);
if (r.state === 'done') {
  console.log(`SUMMARY: ${r.summary}`);
  for (const s of r.sections) console.log(`${s.key.toUpperCase()}: ${s.text}`);
} else console.log(`PROBLEMS:\n- ${r.problems.join('\n- ')}`);
