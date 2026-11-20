import type {
  Access, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, ContainerState, DiscoveredItem, DiscoveryResult,
  HealthCheckDef, HealthResult, JobIO, Provider, SafetyNet, StateOptions, TargetKind, TargetState,
} from '../types';
import { NotImplementedYet } from '../types';
import { idKey } from '../common';
import { familiarName, parseImageRef } from '../../lib/image-ref';
import { SELF_LABEL } from '../docker-inventory';
import { containerUpdates } from '../docker-state';
import { lifecycleFor, windowsServerProduct } from '../../lib/eol';
import { compareVersions } from '../../lib/version';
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
  async getState(a: Access, opts: StateOptions): Promise<TargetState> {
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:getState:${h.name}${opts.refreshPackageLists ? ':refresh' : ''}`);
    if (!h.reachable) throw new Error('Connection refused');
    if (h.stateError) throw new Error(h.stateError);
    const now = new Date();
    if (this.kind === 'docker') {
      const containers: ContainerState[] = h.containers.map((c) => {
        const ref = parseImageRef(c.image);
        const registryDigest = this.world.registry.get(c.image) ?? c.digest;
        return {
          name: c.name,
          image: familiarName(ref, false),
          tag: ref.tag ?? 'latest',
          runningDigest: c.digest,
          registryDigest,
          updateAvailable: c.digest ? registryDigest !== c.digest : null,
          imageCreated: c.imageCreated,
          imageAgeDays: Math.floor((now.getTime() - new Date(c.imageCreated).getTime()) / 86400_000),
          compose: c.compose ?? null,
          self: c.labels?.[SELF_LABEL] === 'true',
        };
      });
      return {
        collectedAt: now.toISOString(), reachable: true, packageManager: null, pendingUpdates: containerUpdates(containers),
        rebootRequired: null, containers, warnings: [], registryCheckedAt: opts.checkRegistries ? now.toISOString() : null,
      };
    }
    const eolId = this.kind === 'proxmox' ? 'proxmox-ve' : this.kind === 'windows' ? 'windows-server' : h.os.id;
    const eolVersion = this.kind === 'proxmox' ? String(h.proxmox?.pveVersion ?? '9').split('.')[0]
      : this.kind === 'windows' ? (windowsServerProduct(Number((h.os.build ?? '26100').split('.')[0])) ?? '') : h.os.version;
    const state: TargetState = {
      collectedAt: now.toISOString(),
      reachable: true,
      os: { name: h.os.name, version: h.os.version, id: h.os.id, build: h.os.build ?? null, kernel: null, eol: lifecycleFor(eolId, eolVersion, now) },
      packageManager: this.kind === 'windows' ? 'wua' : 'apt',
      pendingUpdates: h.updates.map((u) => ({ ...u })),
      rebootRequired: h.rebootRequired,
      uptimeSeconds: h.uptimeSeconds,
      lastInstallAt: h.lastInstallAt,
      warnings: [],
      refreshedAt: opts.refreshPackageLists ? now.toISOString() : null,
    };
    if (this.kind === 'proxmox' && h.proxmox) {
      const p = h.proxmox;
      const running = p.runningKernel ?? '';
      const newestK = p.newestKernel ?? running;
      state.proxmox = {
        node: h.name, pveVersion: p.pveVersion ?? '', pveMajor: Number(String(p.pveVersion ?? '0').split('.')[0]),
        runningKernel: running, newestKernel: newestK, kernelUpgradePending: compareVersions(newestK, running) > 0,
        rootFsType: p.rootFsType ?? 'ext4', rootIsZfs: (p.rootFsType ?? '') === 'zfs', rootSource: p.rootSource ?? '',
        majorUpgradeAvailable: p.majorUpgradeAvailable ?? null, removals: p.removals ?? [],
      };
      state.rebootRequired = h.rebootRequired || state.proxmox.kernelUpgradePending;
    }
    return state;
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
