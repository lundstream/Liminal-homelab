// Checks that every text colour of the UI reaches a contrast of at least 4.5:1 against every
// background it is drawn on, in both themes (item 31). Reads the tokens from web/src/styles.css:
// the morning (light) theme from the first `:root {` block, the night (dark) theme from
// `:root[data-theme='dark'] {`. The mark, a graphic, needs 3:1 (WCAG 1.4.11).
//
//   node scripts/contrast.mjs            prints the table, exits 1 if any pair is too low
//   node scripts/contrast.mjs --md       the same as a Markdown table (for the docs)
import fs from 'node:fs';
import path from 'node:path';

const css = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'web', 'src', 'styles.css'), 'utf8');

function block(selector) {
  const at = css.indexOf(selector);
  if (at < 0) throw new Error(`no ${selector} in styles.css`);
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map(([, k, v]) => [k, v.toLowerCase()]));
}

const lin = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = (hex) => { const n = parseInt(hex.slice(1), 16); return 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// What is drawn on what. Text on the three surfaces; each status colour on its own tint (badges,
// alerts); the primary button; the mark on the top bar and the sign-in card.
const TEXT = ['text', 'muted', 'faint', 'accent', 'ok', 'warn', 'bad', 'info'];
const SURFACES = ['bg', 'surface', 'surface-2'];
const pairs = [
  ...TEXT.flatMap((t) => SURFACES.map((s) => [t, s, 4.5])),
  ['ok', 'ok-soft', 4.5], ['warn', 'warn-soft', 4.5], ['bad', 'bad-soft', 4.5], ['info', 'info-soft', 4.5], ['accent', 'accent-soft', 4.5],
  ['text', 'accent-soft', 4.5],
  ['accent-text', 'accent', 4.5],
  ['mark', 'surface', 3], ['mark', 'bg', 3],
];

const themes = { morning: block(':root {'), night: block(":root[data-theme='dark'] {") };
const md = process.argv.includes('--md');
let failed = 0;
const rows = [];
for (const [fg, bg, min] of pairs) {
  const cells = [];
  for (const [name, t] of Object.entries(themes)) {
    if (!t[fg] || !t[bg]) throw new Error(`${name}: --${fg} or --${bg} is missing or not a #rrggbb colour`);
    const r = contrast(t[fg], t[bg]);
    if (r < min) failed++;
    cells.push(`${r.toFixed(2)}${r < min ? ' FAIL' : ''} (${t[fg]} on ${t[bg]})`);
  }
  rows.push([`--${fg} on --${bg}`, `${min}:1`, ...cells]);
}
if (md) {
  console.log('| Colour on background | Needs | Morning (light) | Night (dark) |\n| --- | --- | --- | --- |');
  for (const r of rows) console.log(`| ${r.join(' | ')} |`);
} else {
  for (const r of rows) console.log(r.map((c, i) => (i === 0 ? c.padEnd(28) : i === 1 ? c.padEnd(6) : c.padEnd(34))).join(' '));
}
console.log(failed ? `\n${failed} pair(s) below the minimum` : `\nall ${rows.length * 2} pairs pass`);
process.exit(failed ? 1 : 0);
