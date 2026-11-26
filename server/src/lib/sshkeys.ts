// SSH key handling that is pure local cryptography (no connections): fingerprints,
// parsing pasted keys, generating key pairs. Generation for a target goes through
// the zone's executor (executors/), which decides where the private key lives.
import crypto from 'node:crypto';
import ssh2 from 'ssh2';

const { utils } = ssh2;

export function fingerprintOf(keyBlob: Buffer): string {
  return 'SHA256:' + crypto.createHash('sha256').update(keyBlob).digest('base64').replace(/=+$/, '');
}

export function parsePrivateKey(privateKey: string, passphrase?: string) {
  const parsed = utils.parseKey(privateKey, passphrase);
  if (parsed instanceof Error) throw new Error(`Private key could not be read: ${parsed.message}`);
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!key) throw new Error('No key found in the supplied text');
  if (!key.isPrivateKey()) throw new Error('That is a public key; paste the private key');
  const pub = key.getPublicSSH();
  return {
    type: key.type,
    publicKey: `${key.type} ${pub.toString('base64')}`,
    fingerprint: fingerprintOf(pub),
  };
}

/**
 * A new ed25519 key pair in OpenSSH format. ssh2 1.17.0 writes an ed25519 public key that
 * starts with a zero byte (1 key in 256) without that byte, so the key is malformed and its
 * own parser rejects it; every key that parses was checked to be whole (its public half
 * matches the seed). A rejected key is thrown away and another one generated, so a
 * malformed key never leaves here (D-157: the owner's "New key for this target" failed about
 * once in 230; seen as a flaky test during the lab session).
 */
export function generateKeyPair(comment: string) {
  for (let attempt = 1; ; attempt++) {
    const pair = utils.generateKeyPairSync('ed25519', { comment });
    try {
      const info = parsePrivateKey(pair.private);
      return { privateKey: pair.private, publicKey: `${info.publicKey} ${comment}`, fingerprint: info.fingerprint };
    } catch (err) {
      if (attempt >= 8) throw err;
    }
  }
}
