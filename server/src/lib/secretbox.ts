import crypto from 'node:crypto';

/**
 * Encrypts secrets at rest with AES-256-GCM. The key comes from a file outside
 * the database. Each ciphertext is bound to a context string (for example
 * "credential:<id>") through the GCM additional data, so a ciphertext copied
 * into another row fails to decrypt.
 *
 * Format: v1.<iv b64url>.<tag b64url>.<ciphertext b64url>
 */
export class SecretBox {
  private readonly observers = new Set<(context: string) => void>();
  private readonly macKeys = new Map<string, Buffer>();

  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('SecretBox key must be 32 bytes');
  }

  /**
   * Item 55: called with the context of every new value sealed (not of `reseal`), before it is sealed; a
   * throw refuses the seal. The HTTP layer uses it to refuse a route that stores a secret without being
   * on the step-up table (auth/step-up.ts). Returns the function that removes the observer.
   */
  onSeal(observer: (context: string) => void): () => void {
    this.observers.add(observer);
    return () => this.observers.delete(observer);
  }

  seal(plaintext: string, context: string): string {
    for (const o of this.observers) o(context);
    return this.sealRaw(plaintext, context);
  }

  /** Moves an already sealed value to another context (a schedule's secret into its job): no new secret. */
  reseal(sealed: string, fromContext: string, toContext: string): string {
    return this.sealRaw(this.open(sealed, fromContext), toContext);
  }

  /**
   * Item 55: HMAC-SHA256 with a key derived from the secret key for one purpose (HKDF), base64url. For
   * values that must be checked but never read back: device cookies, recovery codes. A stolen database
   * alone cannot be used to test guesses against them.
   */
  mac(purpose: string, data: string): string {
    let k = this.macKeys.get(purpose);
    if (!k) {
      k = Buffer.from(crypto.hkdfSync('sha256', this.key, Buffer.alloc(0), `liminal-mac:${purpose}`, 32));
      this.macKeys.set(purpose, k);
    }
    return crypto.createHmac('sha256', k).update(data).digest('base64url');
  }

  private sealRaw(plaintext: string, context: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
  }

  open(sealed: string, context: string): string {
    const parts = sealed.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Unrecognised secret format');
    const [, ivB, tagB, ctB] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivB, 'base64url'));
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagB, 'base64url'));
    try {
      return Buffer.concat([decipher.update(Buffer.from(ctB, 'base64url')), decipher.final()]).toString('utf8');
    } catch {
      throw new Error('Secret could not be decrypted (wrong key or tampered value)');
    }
  }

  sealJson(value: unknown, context: string): string {
    return this.seal(JSON.stringify(value), context);
  }

  openJson<T>(sealed: string, context: string): T {
    return JSON.parse(this.open(sealed, context)) as T;
  }
}
