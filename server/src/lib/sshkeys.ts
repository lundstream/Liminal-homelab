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

export function generateKeyPair(comment: string) {
  const pair = utils.generateKeyPairSync('ed25519', { comment });
  const info = parsePrivateKey(pair.private);
  return { privateKey: pair.private, publicKey: `${info.publicKey} ${comment}`, fingerprint: info.fingerprint };
}
