// Item 28: the "verified only against fakes" warning stays exactly where the lab did not reach.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowsFakesOnly } from './windows-action';
import type { TargetAction } from './types';

const file = { id: 'f1', name: 'demo.zip', sha256: 'ab'.repeat(32), size: 1 };
const zip = (detection: TargetAction extends infer T ? (T extends { kind: 'zip'; detection: infer D } ? D : never) : never): TargetAction => ({
  kind: 'zip', op: 'install', file, installCommand: 'setup.exe', uninstallCommand: null, detection, expectedExitCodes: [0], timeoutSeconds: 60,
});

test('nothing on Windows keeps "verified only against fakes" since item 48', () => {
  // Ran for real on Windows Server 2025 (docs/verification-log.md): zip with a file rule and winget
  // in item 27; PowerShell scripts and the registry and command rules in item 48.
  assert.equal(windowsFakesOnly({ kind: 'winget', op: 'install', id: '7zip.7zip', version: null, timeoutSeconds: 60 }), null);
  assert.equal(windowsFakesOnly(zip({ kind: 'file', path: 'C:\\x' })), null);
  assert.equal(windowsFakesOnly(zip(null)), null);
  assert.equal(windowsFakesOnly(zip({ kind: 'registry', key: 'HKLM:\\SOFTWARE\\X' })), null);
  assert.equal(windowsFakesOnly(zip({ kind: 'command', command: 'x', expectExit: 0 })), null);
  assert.equal(windowsFakesOnly({ kind: 'script', language: 'powershell', name: 's', version: 1, body: '', params: [], expectedExitCodes: [0], timeoutSeconds: 60 }), null);
});
