// D-157: ssh2 1.17.0 drops the leading zero byte of an ed25519 public key (1 key in 256), and
// the key it writes is then malformed. generateKeyPair must never hand out such a key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, parsePrivateKey } from './sshkeys';

test('every generated key is whole: 3000 in a row parse, with a 32-byte public key (D-157)', () => {
  // Without the fix, about 13 of 3000 failed (measured: 22 of 5000, 74 of 20000).
  for (let i = 0; i < 3000; i++) {
    const k = generateKeyPair(`liminal-test-${i}`);
    const blob = Buffer.from(k.publicKey.split(' ')[1], 'base64');
    // string "ssh-ed25519" (4 + 11 bytes), then string of the 32-byte key.
    assert.equal(blob.readUInt32BE(15), 32, `key ${i}: public key of ${blob.readUInt32BE(15)} bytes`);
    assert.equal(parsePrivateKey(k.privateKey).fingerprint, k.fingerprint);
  }
});
