// SSH transport for every target type. Agentless: Liminal connects out with a key.
// Host keys are pinned on first trust (TOFU); a changed key is an error, never
// silently accepted.
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import ssh2 from 'ssh2';
import { BRAND } from '../brand';

const { Client, utils } = ssh2;

export interface SshOptions {
  host: string;
  port: number;
  username: string;
  privateKey: string;
  passphrase?: string;
  /** Pinned host key fingerprint ("SHA256:..."). Null = not trusted yet: the connection stops. */
  expectedHostKey: string | null;
  readyTimeoutMs?: number;
}

export interface ExecResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface ExecOptions {
  stdin?: string | Buffer;
  timeoutMs?: number;
  /** Cap on captured output per stream; extra output is dropped (bounded collection). */
  maxBytes?: number;
}

export type SshErrorStage = 'dns' | 'tcp' | 'hostkey' | 'auth' | 'protocol' | 'timeout';

export class SshError extends Error {
  constructor(
    public readonly stage: SshErrorStage,
    message: string,
    public readonly hostKey?: string,
    public readonly hostKeyChanged?: boolean,
  ) {
    super(message);
  }
}

export function fingerprintOf(keyBlob: Buffer): string {
  return 'SHA256:' + crypto.createHash('sha256').update(keyBlob).digest('base64').replace(/=+$/, '');
}

export interface SshSession {
  hostKey: string;
  exec(command: string, opts?: ExecOptions): Promise<ExecResult>;
  readFile(path: string, maxBytes?: number): Promise<Buffer>;
  writeFile(path: string, data: string | Buffer, mode?: number): Promise<void>;
  /** Opens a stream to a Unix socket on the remote host (e.g. the Docker socket). */
  openUnixSocket(path: string): Promise<Duplex>;
  /** Runs a command and returns its stdin/stdout as one duplex stream. */
  execStream(command: string): Promise<Duplex>;
  close(): void;
}

export function classifySshError(err: unknown): SshError {
  if (err instanceof SshError) return err;
  const e = err as NodeJS.ErrnoException & { level?: string };
  const msg = e?.message ?? String(err);
  if (e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN') return new SshError('dns', `Host name could not be resolved (${msg})`);
  if (e?.code === 'ECONNREFUSED') return new SshError('tcp', 'Connection refused: nothing listens on that port, or a firewall rejects it');
  if (e?.code === 'EHOSTUNREACH' || e?.code === 'ENETUNREACH') return new SshError('tcp', `Host unreachable from ${BRAND.shortName}`);
  if (e?.code === 'ETIMEDOUT' || /Timed out while waiting for handshake/i.test(msg)) return new SshError('timeout', 'Timed out connecting: the host is down or a firewall drops the traffic');
  if (e?.code === 'ECONNRESET') return new SshError('tcp', 'Connection reset by the remote host');
  if (e?.level === 'client-authentication' || /authentication methods failed/i.test(msg)) {
    return new SshError('auth', 'Authentication failed: the key is not authorized for that user (check authorized_keys and the username)');
  }
  return new SshError('protocol', msg);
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

export function sshConnect(opts: SshOptions): Promise<SshSession> {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let observedKey = '';
    let hostKeyProblem: SshError | null = null;
    let settled = false;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      conn.end();
      reject(hostKeyProblem ?? classifySshError(err));
    };

    conn.on('ready', () => {
      settled = true;
      resolve(makeSession(conn, observedKey));
    });
    conn.on('error', fail);
    conn.on('close', () => fail(new Error('Connection closed during handshake')));

    try {
      conn.connect({
        host: opts.host,
        port: opts.port,
        username: opts.username,
        privateKey: opts.privateKey,
        passphrase: opts.passphrase,
        readyTimeout: opts.readyTimeoutMs ?? 15_000,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 4,
        hostVerifier: (key: Buffer) => {
          observedKey = fingerprintOf(key);
          if (opts.expectedHostKey) {
            if (observedKey === opts.expectedHostKey) return true;
            hostKeyProblem = new SshError(
              'hostkey',
              `Host key changed: expected ${opts.expectedHostKey}, got ${observedKey}. ` +
                'If the machine was reinstalled, confirm the new key in Targets; otherwise treat this as an attack.',
              observedKey,
              true,
            );
            return false;
          }
          hostKeyProblem = new SshError('hostkey', `New host key ${observedKey}: confirm it to trust this machine`, observedKey, false);
          return false;
        },
      });
    } catch (err) {
      fail(err);
    }
  });
}

function makeSession(conn: InstanceType<typeof Client>, hostKey: string): SshSession {
  const exec = (command: string, opts: ExecOptions = {}): Promise<ExecResult> =>
    new Promise((resolve, reject) => {
      const maxBytes = opts.maxBytes ?? 16 * 1024 * 1024;
      conn.exec(command, (err, stream) => {
        if (err) return reject(classifySshError(err));
        const out: Buffer[] = [];
        const errOut: Buffer[] = [];
        let outLen = 0;
        let errLen = 0;
        let truncated = false;
        let timer: NodeJS.Timeout | null = null;
        if (opts.timeoutMs) {
          timer = setTimeout(() => {
            stream.close();
            reject(new SshError('timeout', `Command timed out after ${Math.round(opts.timeoutMs! / 1000)}s`));
          }, opts.timeoutMs);
        }
        stream.on('data', (d: Buffer) => {
          if (outLen + d.length > maxBytes) {
            truncated = true;
            d = d.subarray(0, Math.max(0, maxBytes - outLen));
          }
          outLen += d.length;
          if (d.length) out.push(d);
        });
        stream.stderr.on('data', (d: Buffer) => {
          if (errLen + d.length > maxBytes) {
            truncated = true;
            d = d.subarray(0, Math.max(0, maxBytes - errLen));
          }
          errLen += d.length;
          if (d.length) errOut.push(d);
        });
        stream.on('close', (code: number | null, signal: string | null) => {
          if (timer) clearTimeout(timer);
          resolve({
            code: code ?? null,
            signal: signal ?? null,
            stdout: Buffer.concat(out).toString('utf8'),
            stderr: Buffer.concat(errOut).toString('utf8'),
            truncated,
          });
        });
        if (opts.stdin !== undefined) stream.end(opts.stdin);
        else stream.end();
      });
    });

  const withSftp = <T>(fn: (sftp: ssh2.SFTPWrapper) => Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      conn.sftp((err, sftp) => {
        if (err) return reject(new Error(`SFTP unavailable: ${err.message}`));
        fn(sftp).then(resolve, reject).finally(() => sftp.end());
      });
    });

  return {
    hostKey,
    exec,
    readFile: (path, maxBytes = 64 * 1024 * 1024) =>
      withSftp((sftp) => new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let len = 0;
        const rs = sftp.createReadStream(path);
        rs.on('data', (d: Buffer) => {
          len += d.length;
          if (len > maxBytes) {
            rs.destroy();
            reject(new Error(`${path} is larger than ${maxBytes} bytes`));
            return;
          }
          chunks.push(d);
        });
        rs.on('error', reject);
        rs.on('end', () => resolve(Buffer.concat(chunks)));
      })),
    writeFile: (path, data, mode = 0o600) =>
      withSftp((sftp) => new Promise<void>((resolve, reject) => {
        sftp.writeFile(path, data, { mode }, (err) => (err ? reject(err) : resolve()));
      })),
    openUnixSocket: (path) =>
      new Promise((resolve, reject) => {
        conn.openssh_forwardOutStreamLocal(path, (err, stream) => (err ? reject(err) : resolve(stream as unknown as Duplex)));
      }),
    execStream: (command) =>
      new Promise((resolve, reject) => {
        conn.exec(command, (err, stream) => (err ? reject(err) : resolve(stream as unknown as Duplex)));
      }),
    close: () => conn.end(),
  };
}

/** Quotes a value for a POSIX shell command line. */
export function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
