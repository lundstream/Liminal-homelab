// D-156: "is a package operation running?" must not count Debian's idle unattended-upgrades
// shutdown helper. The real behaviour is tested against the dev Debian container in
// readiness.it.test.ts (LIMINAL_IT_SSH=1); this guard runs every time and keeps every script
// on the one shared snippet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ENABLED_RUNNING_SERVICES, PACKAGE_PROCESSES } from './linux-patch';
import { LINUX_READINESS_SCRIPT } from './readiness';

test('the health baseline holds enabled services only (D-165)', () => {
  // The real shell logic runs in the dev Debian container: readiness.it.test.ts (LIMINAL_IT_SSH=1).
  assert.match(ENABLED_RUNNING_SERVICES, /is-enabled "\$u"/);
  assert.match(ENABLED_RUNNING_SERVICES, /enabled\|enabled-runtime\|generated\|alias\)/);
  // The job's preflight takes its baseline through the snippet (the health check may list every
  // running service: only the baseline decides what must still run).
  const src = fs.readFileSync(path.join(path.resolve(import.meta.dirname), 'linux-patch.ts'), 'utf8');
  const preflight = src.slice(src.indexOf('export async function linuxPreflight'), src.indexOf('export async function linuxProbe'));
  assert.ok(preflight.includes('echo "##services"; ${ENABLED_RUNNING_SERVICES}'), 'the preflight baseline uses ENABLED_RUNNING_SERVICES');
});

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
