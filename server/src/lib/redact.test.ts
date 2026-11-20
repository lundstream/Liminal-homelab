import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets } from './redact';

test('secrets are removed, diagnostics kept', () => {
  const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----';
  const text = [
    'POST /api2/json/nodes/pve/qemu/101/snapshot failed: HTTP 500',
    'Authorization: PVEAPIToken=liminal@pve!patch=7f0c5e8a-1111-4000-8000-000000000000',
    `key was ${key}`,
    'smtp password=hunter2hunter2 user=me',
    '{"apiKey":"sk-ant-api03-abcdefghijklmnop"}',
    'x-api-key: sk-ant-api03-zzzzzzzzzzzzzzzz',
    'exit code 1: E: Could not get lock /var/lib/dpkg/lock-frontend',
  ].join('\n');
  const out = redactSecrets(text);
  assert.equal(/7f0c5e8a|hunter2|b3BlbnNz|sk-ant-api03/.test(out), false, out);
  assert.match(out, /HTTP 500/);
  assert.match(out, /exit code 1: E: Could not get lock/);
  assert.match(out, /\[private key redacted\]/);
  assert.match(out, /user=me/);
});

test('ordinary words around secrets are left alone', () => {
  const s = 'Token privileges: all required privileges present; token id liminal@pve!patch';
  assert.equal(redactSecrets(s), s);
});
