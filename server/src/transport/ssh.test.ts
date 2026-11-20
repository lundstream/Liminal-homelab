import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySshError, shq } from './ssh';
import { generateKeyPair, parsePrivateKey } from '../lib/sshkeys';

test('SSH errors are classified into stages with plain messages', () => {
  const e = (code: string, message = code) => Object.assign(new Error(message), { code });
  assert.equal(classifySshError(e('ENOTFOUND')).stage, 'dns');
  assert.equal(classifySshError(e('ECONNREFUSED')).stage, 'tcp');
  assert.equal(classifySshError(e('EHOSTUNREACH')).stage, 'tcp');
  assert.equal(classifySshError(e('ETIMEDOUT')).stage, 'timeout');
  assert.equal(classifySshError(Object.assign(new Error('All configured authentication methods failed'), { level: 'client-authentication' })).stage, 'auth');
});

test('generated keys parse back to the same fingerprint', () => {
  const pair = generateKeyPair('liminal-test');
  assert.match(pair.publicKey, /^ssh-ed25519 \S+ liminal-test$/);
  assert.equal(parsePrivateKey(pair.privateKey).fingerprint, pair.fingerprint);
});

test('shell quoting survives single quotes', () => {
  assert.equal(shq("it's"), `'it'\\''s'`);
});
