// Item 15: module code stays behind the module API. A module folder may import its
// own files, ../api (the module interface) and a few harmless Node built-ins; it
// may not reach the database, the secret box, providers, transports, executors, the
// file system, child processes, the environment or the network on its own. And
// only the module host asks the entitlement function.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '..');
const MODULES = path.join(SRC, 'modules');

const ALLOWED_NODE = new Set(['node:crypto', 'node:util', 'node:zlib', 'node:buffer', 'node:string_decoder']);
const FORBIDDEN_TEXT: Array<[RegExp, string]> = [
  [/\bfetch\s*\(/, 'fetch() (use api.http with an endpoint the owner set)'],
  [/\bprocess\s*\./, 'process.* (environment, exit, ...)'],
  [/\brequire\s*\(/, 'require()'],
  [/\bimport\s*\(/, 'dynamic import()'],
  [/\bglobalThis\b/, 'globalThis'],
  [/\beval\s*\(/, 'eval()'],
  [/\bnew\s+Function\b/, 'new Function'],
  [/\bXMLHttpRequest\b|\bWebSocket\b/, 'network objects'],
];

/** Problems in one module source file; empty when it keeps to the boundary. */
export function moduleSourceProblems(file: string, text: string, moduleDir: string): string[] {
  const problems: string[] = [];
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const m of code.matchAll(/(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]/g)) {
    const spec = m[1] ?? m[2];
    if (spec.startsWith('node:')) {
      if (!ALLOWED_NODE.has(spec)) problems.push(`${file}: imports ${spec}`);
      continue;
    }
    if (!spec.startsWith('.')) {
      problems.push(`${file}: imports the package ${spec} (modules use the module API only)`);
      continue;
    }
    const resolved = path.resolve(path.dirname(file), spec);
    const inside = resolved === moduleDir || resolved.startsWith(moduleDir + path.sep);
    const isApi = resolved === path.join(MODULES, 'api');
    if (!inside && !isApi) problems.push(`${file}: imports ${spec}, outside the module and not the module API`);
  }
  for (const [re, what] of FORBIDDEN_TEXT) if (re.test(code)) problems.push(`${file}: uses ${what}`);
  return problems;
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p));
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

test('the boundary check catches what a module must not do', () => {
  const dir = path.join(MODULES, 'example');
  const bad = [
    "import { db } from '../../db';",
    "import { SecretBox } from '../../lib/secretbox';",
    "import fs from 'node:fs';",
    "import { execFile } from 'node:child_process';",
    "import axios from 'axios';",
    'const r = await fetch("https://example.org");',
    'const k = process.env.DATABASE_URL;',
  ].join('\n');
  const problems = moduleSourceProblems(path.join(dir, 'index.ts'), bad, dir);
  assert.equal(problems.length, 7, problems.join('\n'));
  const good = "import type { ModuleApi } from '../api';\nimport { reduce } from './reduce';\nimport crypto from 'node:crypto';\n// fetch( in a comment is fine\n";
  assert.deepEqual(moduleSourceProblems(path.join(dir, 'index.ts'), good, dir), []);
});

test('every module folder keeps to the module API', () => {
  const problems: string[] = [];
  for (const e of fs.readdirSync(MODULES, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = path.join(MODULES, e.name);
    assert.ok(fs.existsSync(path.join(dir, 'manifest.json')), `${e.name} has a manifest.json`);
    for (const f of filesUnder(dir)) problems.push(...moduleSourceProblems(f, fs.readFileSync(f, 'utf8'), dir));
  }
  assert.deepEqual(problems, []);
});

test('only the module host asks the entitlement function', () => {
  const users: string[] = [];
  for (const f of filesUnder(SRC)) {
    if (f.endsWith(path.join('modules', 'entitlement.ts'))) continue;
    if (/from\s+['"][./]*(modules\/)?entitlement['"]/.test(fs.readFileSync(f, 'utf8'))) users.push(path.relative(SRC, f));
  }
  assert.deepEqual(users, [path.join('modules', 'host.ts')]);
});
