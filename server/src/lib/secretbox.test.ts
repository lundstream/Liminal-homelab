import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SecretBox } from './secretbox';

test('seal and open round-trip, bound to context', () => {
  const box = new SecretBox(crypto.randomBytes(32));
  const sealed = box.seal('hunter2', 'credential:1');
  assert.notEqual(sealed, 'hunter2');
  assert.equal(box.open(sealed, 'credential:1'), 'hunter2');
  assert.throws(() => box.open(sealed, 'credential:2'), /could not be decrypted/);
});

test('a different key cannot open', () => {
  const a = new SecretBox(crypto.randomBytes(32));
  const b = new SecretBox(crypto.randomBytes(32));
  assert.throws(() => b.open(a.seal('x', 'c'), 'c'));
});
