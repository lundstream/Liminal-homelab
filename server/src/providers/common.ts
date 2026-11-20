import { sshConnect, SshError, type SshSession } from '../transport/ssh';
import { ProxmoxApiError } from '../transport/proxmox-api';
import type { Access, CheckLine, ConnectionTest, Credential, KnownIdentities } from './types';
import { BRAND } from '../brand';

export const idKey = (host: string, port: number) => `${host.trim().toLowerCase()}:${port}`;

export function knownSsh(known: KnownIdentities, host: string, port: number): string | null {
  return known.ssh[idKey(host, port)] ?? null;
}

export function knownTls(known: KnownIdentities, host: string, port: number): string | null {
  return known.tls[idKey(host, port)] ?? null;
}

export interface SshTarget {
  host: string;
  port: number;
  credential: Credential;
}

export function defaultSshTarget(a: Access): SshTarget {
  if (a.target.kind === 'proxmox') {
    if (!a.sshCredential) throw new Error('No SSH key set for this Proxmox node');
    return { host: a.target.address, port: a.target.settings.sshPort ?? 22, credential: a.sshCredential };
  }
  return { host: a.target.address, port: a.target.port, credential: a.credential };
}

export async function openSsh(a: Access, t: SshTarget = defaultSshTarget(a)): Promise<SshSession> {
  if (t.credential.kind !== 'ssh_key') throw new Error('Credential is not an SSH key');
  return sshConnect({
    host: t.host,
    port: t.port,
    username: t.credential.username,
    privateKey: t.credential.privateKey,
    passphrase: t.credential.passphrase,
    expectedHostKey: knownSsh(a.known, t.host, t.port),
  });
}

/** Opens SSH, runs fn, always closes. */
export async function withSsh<T>(a: Access, fn: (ssh: SshSession) => Promise<T>, t?: SshTarget): Promise<T> {
  const ssh = await openSsh(a, t);
  try {
    return await fn(ssh);
  } finally {
    ssh.close();
  }
}

const HINTS: Record<string, string> = {
  dns: `Check the address. ${BRAND.shortName} resolves names through the DNS of its own VM.`,
  tcp: `Check that the service runs and that no firewall blocks ${BRAND.shortName}.`,
  timeout: 'The machine may be off, or a firewall drops packets silently.',
  auth: 'Add the public key to the user\'s authorized_keys (Windows administrators: C:\\ProgramData\\ssh\\administrators_authorized_keys).',
  hostkey: 'Compare the fingerprint with the machine (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub) before trusting it.',
  tls: 'Compare the fingerprint with the certificate shown on the node before trusting it.',
  permission: 'See docs/least-privilege.md for what this credential needs.',
};

/** Turns a transport error into a failed connection test with a clear message. */
export function failedTest(err: unknown, host: string, port: number, checks: CheckLine[] = [], facts: ConnectionTest['facts'] = {}): ConnectionTest {
  if (err instanceof SshError) {
    const res: ConnectionTest = { ok: false, stage: err.stage, message: err.message, hint: HINTS[err.stage], checks, facts };
    if (err.stage === 'hostkey' && err.hostKey) {
      res.needsTrust = { kind: 'ssh', host, port, fingerprint: err.hostKey, changed: !!err.hostKeyChanged };
    }
    checks.push({ name: `SSH ${host}:${port}`, ok: false, detail: err.message });
    return res;
  }
  if (err instanceof ProxmoxApiError) {
    const res: ConnectionTest = { ok: false, stage: err.stage, message: err.message, hint: HINTS[err.stage], checks, facts };
    if (err.stage === 'tls' && err.fingerprint) {
      res.needsTrust = { kind: 'tls', host, port, fingerprint: err.fingerprint, changed: !!err.fingerprintChanged };
    }
    checks.push({ name: `API ${host}:${port}`, ok: false, detail: err.message });
    return res;
  }
  const message = err instanceof Error ? err.message : String(err);
  checks.push({ name: 'Connection', ok: false, detail: message });
  return { ok: false, stage: 'command', message, checks, facts };
}

/** Parses "key=value" lines printed by probe scripts. */
export function parseKv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

export function finishTest(checks: CheckLine[], facts: ConnectionTest['facts'], okMessage: string): ConnectionTest {
  const failed = checks.find((c) => !c.ok && !c.warning);
  if (failed) return { ok: false, stage: 'permission', message: `${failed.name}: ${failed.detail}`, hint: HINTS.permission, checks, facts };
  const warnings = checks.filter((c) => c.warning && !c.ok).length;
  return { ok: true, message: warnings ? `${okMessage} (${warnings} warning${warnings > 1 ? 's' : ''})` : okMessage, checks, facts };
}
