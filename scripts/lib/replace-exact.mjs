// Exact, counted text replacements in a file (a dev tool): node scripts/lib/replace-exact.mjs <file> <pairs.json>
// pairs.json: [[from, to, expectedCount?], ...]. Fails without writing when a pair does not occur the expected
// number of times (1 when left out), so an edit never lands somewhere unintended.
import fs from 'node:fs';

const [file, pairsFile] = process.argv.slice(2);
let text = fs.readFileSync(file, 'utf8');
const pairs = JSON.parse(fs.readFileSync(pairsFile, 'utf8'));
for (const [from, to, expected = 1] of pairs) {
  const n = text.split(from).length - 1;
  if (n !== expected) {
    console.error(`${file}: "${from.slice(0, 80)}" occurs ${n} times, expected ${expected}; nothing written`);
    process.exit(1);
  }
  text = text.split(from).join(to);
}
fs.writeFileSync(file, text);
console.log(`${file}: ${pairs.length} replacements`);
