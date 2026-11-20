// Fails when the product's working name appears as a literal in user-facing
// source outside the two brand modules (docs/rebrand.md, decisions.md D-036).
// Comments are ignored; the internal codename identifiers listed in D-037 are
// allowed because users do not normally see them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BRAND } from './brand';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

/** User-facing source: everything that produces text a user can see. */
const SCAN: Array<{ dir: string; ext: RegExp; exclude?: RegExp }> = [
  { dir: 'server/src', ext: /\.ts$/, exclude: /(\.test\.ts$|[\\/]test[\\/]|[\\/]brand\.ts$)/ },
  { dir: 'web/src', ext: /\.(ts|tsx)$/, exclude: /[\\/]brand\.ts$/ },
  { dir: 'web', ext: /^index\.html$/ },
  { dir: 'deploy', ext: /\.(sh|ps1)$/, exclude: /[\\/]dev[\\/]/ },
];

/** Internal identifiers that stay at a rebrand (decisions.md D-037). */
const ALLOWED = [/X-Liminal/g, /LIMINAL_[A-Z0-9_]*/g, /\\Liminal\\/g];

function files(dir: string, ext: RegExp, exclude?: RegExp, shallow = false): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const p = path.join(abs, entry.name);
    if (entry.isDirectory()) {
      if (!shallow && entry.name !== 'node_modules' && entry.name !== 'dist') out.push(...files(path.join(dir, entry.name), ext, exclude));
    } else if (ext.test(entry.name) && !(exclude && exclude.test(p))) {
      out.push(p);
    }
  }
  return out;
}

function stripComments(text: string, file: string): string {
  if (/\.(sh|ps1)$/.test(file)) return text.split('\n').map((l) => (/^\s*#/.test(l) ? '' : l)).join('\n');
  if (file.endsWith('.html')) return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ''));
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n')
    .map((l) => l.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n');
}

export function findBrandLiterals(): string[] {
  const names = [...new Set([BRAND.name, BRAND.shortName])].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`\\b(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`);
  const hits: string[] = [];
  for (const s of SCAN) {
    for (const file of files(s.dir, s.ext, s.exclude, s.dir === 'web')) {
      const lines = stripComments(fs.readFileSync(file, 'utf8'), file).split('\n');
      lines.forEach((line, i) => {
        let l = line;
        for (const a of ALLOWED) l = l.replace(a, '');
        if (pattern.test(l)) hits.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
  }
  return hits;
}

test('the working name is never a literal in user-facing source', () => {
  const hits = findBrandLiterals();
  assert.deepEqual(hits, [], `Use BRAND from the brand module instead:\n${hits.join('\n')}`);
});

test('the scan actually reads the user-facing source', () => {
  // Guard against a scan that silently finds no files.
  assert.ok(files('web/src', /\.(ts|tsx)$/).length > 5);
  assert.ok(files('server/src', /\.ts$/).length > 20);
});
