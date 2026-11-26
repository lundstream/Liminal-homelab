// Item 28: the "verified only against fakes" warning stays exactly where the lab did not reach.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowsFakesOnly } from './windows-action';
import type { TargetAction } from './types';

const file = { id: 'f1', name: 'demo.zip', sha256: 'ab'.repeat(32), size: 1 };
const zip = (detection: TargetAction extends infer T ? (T extends { kind: 'zip'; detection: infer D } ? D : never) : never): TargetAction => ({
  kind: 'zip', op: 'install', file, installCommand: 'setup.exe', uninstallCommand: null, detection, expectedExitCodes: [0], timeoutSeconds: 60,
});

test('only what has not run for real on Windows keeps "verified only against fakes" (item 28)', () => {
  // Ran for real on Windows Server 2025 (docs/verification-log.md, item 27).
  assert.equal(windowsFakesOnly({ kind: 'winget', op: 'install', id: '7zip.7zip', version: null, timeoutSeconds: 60 }), null);
  assert.equal(windowsFakesOnly(zip({ kind: 'file', path: 'C:\\x' })), null);
  assert.equal(windowsFakesOnly(zip(null)), null);
  // Not yet.
  assert.match(String(windowsFakesOnly(zip({ kind: 'registry', key: 'HKLM:\\SOFTWARE\\X' }))), /registry value has only been verified against fakes/);
  assert.match(String(windowsFakesOnly(zip({ kind: 'command', command: 'x', expectExit: 0 }))), /a command has only been verified against fakes/);
  assert.match(String(windowsFakesOnly({ kind: 'script', language: 'powershell', name: 's', version: 1, body: '', params: [], expectedExitCodes: [0], timeoutSeconds: 60 })), /PowerShell scripts .* have not yet run on a real Windows machine/);
});
