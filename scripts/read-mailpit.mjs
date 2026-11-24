// Prints the mails the dev mailpit received since a time, subject and body, so a
// verification run can read what the owner would read (item 19).
//   node scripts/read-mailpit.mjs 2026-11-24T20:00 > .dev/verify/mails.txt
const since = process.argv[2] ?? '1970-01-01';
const base = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';
const list = await (await fetch(`${base}/api/v1/messages?limit=200`)).json();
const out = [];
for (const m of list.messages) {
  if (m.Created < since) continue;
  const d = await (await fetch(`${base}/api/v1/message/${m.ID}`)).json();
  out.push(`=== ${m.Created.slice(0, 19)} | ${m.Subject}\nFrom: ${d.From.Address}  To: ${d.To.map((t) => t.Address).join(', ')}\n\n${d.Text.trim()}\n`);
}
console.log(out.reverse().join('\n'));
console.error(`${out.length} mail(s) since ${since}`);
