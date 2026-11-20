import type {
  Access, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveredItem, DiscoveryResult,
  HealthCheckDef, HealthResult, JobIO, Provider, SafetyNet, TargetKind, TargetState,
} from '../types';
import { NotImplementedYet } from '../types';
import { idKey } from '../common';
import { familiarName, parseImageRef } from '../../lib/image-ref';
import { SELF_LABEL } from '../docker-inventory';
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

  async discover(a: Access): Promise<DiscoveryResult> {
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:discover:${h.name}`);
    if (!h.reachable) throw new Error('Connection refused');
    if (this.kind === 'proxmox') {
      const c = this.world.cluster;
      const items: DiscoveredItem[] = c.nodes.map((n) => ({
        kind: 'node', externalId: n.name, name: n.name,
        data: { status: n.status, ip: n.ip, cluster: c.name ? { name: c.name, nodes: c.nodes.length, quorate: 1 } : null },
      }));
      for (const g of c.guests) {
        items.push({
          kind: g.type === 'qemu' ? 'vm' : 'lxc',
          externalId: String(g.vmid),
          name: g.name,
          parentExternalId: g.node,
          data: {
            vmid: g.vmid, type: g.type, node: g.node, status: g.status, template: !!g.template, tags: g.tags ?? [],
            ostype: g.ostype, hostname: null, onboot: !!g.onboot, agent: true, ips: g.status === 'running' ? g.ips : [], ipSource: 'fake',
          },
        });
      }
      return { items };
    }
    if (this.kind === 'docker') {
      return {
        items: h.containers.map((c) => {
          const ref = parseImageRef(c.image);
          return {
            kind: 'container' as const,
            externalId: c.name,
            name: c.name,
            data: {
              containerId: `fake-${c.name}`, state: c.state, status: c.state === 'running' ? 'Up' : 'Exited', createdAt: c.created,
              image: familiarName(ref), registry: ref.registry, repository: ref.repository, tag: ref.tag,
              imageId: c.imageId, digest: c.digest, imageCreated: c.imageCreated,
              compose: c.compose ?? null, self: c.labels?.[SELF_LABEL] === 'true',
            },
          };
        }),
      };
    }
    return { items: [] };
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
