#!/usr/bin/env node
// Item 45: follows every link and picture in Markdown files: a relative path must exist in the
// repository (and an anchor-free folder link must be a folder), an http(s) address is fetched once
// (GET, no redirect followed) and its status printed.
//   node scripts/check-links.mjs README.md README.sv.md docs/install.md
import fs from 'node:fs';
import path from 'node:path';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: node scripts/check-links.mjs <file.md>...');
  process.exit(2);
}
let bad = 0;
const seen = new Map();
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  const links = [...text.matchAll(/\]\(([^)\s]+)\)/g), ...text.matchAll(/<(https?:\/\/[^>\s]+)>/g)].map((m) => m[1]);
  for (const link of new Set(links)) {
    let result;
    if (/^https?:\/\//.test(link)) {
      if (!seen.has(link)) {
        try {
          const res = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
          seen.set(link, `${res.status}${res.headers.get('location') ? ` -> ${res.headers.get('location')}` : ''}`);
        } catch (e) {
          seen.set(link, `error: ${e.cause?.code ?? e.message}`);
        }
      }
      result = seen.get(link);
      if (!/^(200|301|302)/.test(result)) bad++;
    } else if (/^mailto:/.test(link)) {
      result = 'mail address, not followed';
    } else {
      const target = path.resolve(path.dirname(file), link.split('#')[0]);
      const ok = fs.existsSync(target);
      result = ok ? (fs.statSync(target).isDirectory() ? 'folder exists' : 'file exists') : 'MISSING';
      if (!ok) bad++;
    }
    console.log(`${file}: ${link}  ${result}`);
  }
}
console.log(bad ? `${bad} link(s) need a look` : 'every link answered');
process.exitCode = bad ? 1 : 0;
