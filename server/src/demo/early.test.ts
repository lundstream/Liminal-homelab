// Found by the review in item 51: the demo's guard was installed in main(), after every library had been
// loaded, so one that kept a built-in function when it loaded (ssh2 keeps child_process's) held the
// unguarded one. demo/early.ts installs it first. Its own file: it sets LIMINAL_DEMO for this process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { TEST_DATABASE_URL } from '../test/helpers';
import { DEMO_REFUSED } from './guard';

test('in the demo the guard is in place before other modules load, and index.ts loads it first', async () => {
  process.env.LIMINAL_DEMO = '1';
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const early = await import('./early');
  assert.ok(early.earlyGuard, 'installed while the module was evaluated');
  try {
    // A CommonJS library loaded afterwards that keeps the function, as ssh2 does.
    const { spawn, execFile } = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process');
    assert.throws(() => spawn('ssh', ['host']), new RegExp(DEMO_REFUSED));
    assert.throws(() => execFile('trivy'), /starting a program/);
    const refused: string[] = [];
    early.reportDemoRefusals((what) => refused.push(what));
    assert.throws(() => spawn('curl'));
    assert.deepEqual(refused, ['starting a program (curl)'], 'refusals reach the logger once it exists');
  } finally {
    early.earlyGuard!();
    delete process.env.LIMINAL_DEMO;
  }
  // The entry point: its first import is the guard, so it is evaluated before any library.
  const index = fs.readFileSync(path.join(import.meta.dirname, '..', 'index.ts'), 'utf8');
  const firstImport = index.split('\n').find((l) => l.startsWith('import '));
  assert.equal(firstImport, "import { earlyGuard, reportDemoRefusals } from './demo/early';");
});
