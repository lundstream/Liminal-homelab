// D-156: "is a package operation running?" must not count Debian's idle unattended-upgrades
// shutdown helper. The real behaviour is tested against the dev Debian container in
// readiness.it.test.ts (LIMINAL_IT_SSH=1); this guard runs every time and keeps every script
// on the one shared snippet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PACKAGE_PROCESSES } from './linux-patch';
import { LINUX_READINESS_SCRIPT } from './readiness';

test('package processes leave out the unattended-upgrades shutdown helper, everywhere (D-156)', () => {
  assert.match(PACKAGE_PROCESSES, /grep -v 'unattended-upgrade-shutdown'/);
  assert.ok(LINUX_READINESS_SCRIPT.includes(PACKAGE_PROCESSES), 'the owner\'s preflight uses the shared snippet');
  const dir = path.resolve(import.meta.dirname);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts') && !x.includes('.test.'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const own = src.split('\n').filter((l) => /pgrep[^\n]*unattended-upgr/.test(l) && !l.includes('export const PACKAGE_PROCESSES'));
    assert.deepEqual(own, [], `${f} lists package processes itself instead of using PACKAGE_PROCESSES`);
  }
});
