import type {
  Access, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveryResult,
  HealthCheckDef, HealthResult, JobIO, Provider, SafetyNet, TargetKind, TargetState,
} from '../types';
import { NotImplementedYet } from '../types';
import { idKey } from '../common';
import { fakeName, type FakeWorld } from './world';

/** Fake implementation of the provider contract, backed by a FakeWorld. */
export class FakeProvider implements Provider {
  constructor(readonly kind: TargetKind, private readonly world: FakeWorld) {}

  private hostFor(a: Access) {
    return this.world.host(fakeName(a.target.address), this.kind);
  }

  async testConnection(a: Access): Promise<ConnectionTest> {
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:testConnection:${h.name}`);
    const checks: CheckLine[] = [];
    const host = a.target.address;
    if (!h.reachable) {
      checks.push({ name: 'Connection', ok: false, detail: 'Connection refused' });
      return { ok: false, stage: 'tcp', message: 'Connection refused: nothing listens on that port, or a firewall rejects it', checks, facts: {} };
    }
    if (this.kind === 'proxmox') {
      const port = a.target.settings.apiPort ?? 8006;
      const pinned = a.known.tls[idKey(host, port)];
      if (pinned !== h.tlsFingerprint) {
        return {
          ok: false, stage: 'tls', message: `New TLS certificate ${h.tlsFingerprint}`, checks, facts: {},
          needsTrust: { kind: 'tls', host, port, fingerprint: h.tlsFingerprint, changed: !!pinned },
        };
      }
    } else {
      const port = a.target.port;
      const pinned = a.known.ssh[idKey(host, port)];
      if (pinned !== h.hostKey) {
        return {
          ok: false, stage: 'hostkey', message: pinned ? `Host key changed: expected ${pinned}, got ${h.hostKey}` : `New host key ${h.hostKey}`, checks, facts: {},
          needsTrust: { kind: 'ssh', host, port, fingerprint: h.hostKey, changed: !!pinned },
        };
      }
    }
    if (!h.authOk) {
      checks.push({ name: 'Authentication', ok: false, detail: 'Authentication failed' });
      return { ok: false, stage: 'auth', message: 'Authentication failed: the key is not authorized for that user', checks, facts: {} };
    }
    checks.push({ name: 'Connection', ok: true, detail: `Connected to fake ${this.kind} ${h.name}` });
    if (h.missingPrivileges.length) {
      checks.push({ name: 'Token privileges', ok: false, detail: `Missing on "/": ${h.missingPrivileges.join(', ')}` });
      return { ok: false, stage: 'permission', message: `Token privileges: Missing on "/": ${h.missingPrivileges.join(', ')}`, checks, facts: h.facts };
    }
    return { ok: true, message: `Connected to ${h.name}`, checks, facts: { fake: true, ...h.facts } };
  }

  async discover(_a: Access): Promise<DiscoveryResult> {
    throw new NotImplementedYet('Fake discovery');
  }
  async getState(_a: Access): Promise<TargetState> {
    throw new NotImplementedYet('Fake state');
  }
  async collectLogs(_a: Access, _o: CollectLogsOptions): Promise<CollectedLogs> {
    throw new NotImplementedYet('Fake logs');
  }
  async prepareSafetyNet(_a: Access, _io: JobIO): Promise<SafetyNet> {
    throw new NotImplementedYet('Fake safety net');
  }
  async applyUpdates(_a: Access, _io: JobIO): Promise<ApplyResult> {
    throw new NotImplementedYet('Fake updates');
  }
  async healthCheck(_a: Access, _c: HealthCheckDef[], _io: JobIO): Promise<HealthResult> {
    throw new NotImplementedYet('Fake health');
  }
  async rollback(_a: Access, _n: SafetyNet, _io: JobIO): Promise<void> {
    throw new NotImplementedYet('Fake rollback');
  }
}
