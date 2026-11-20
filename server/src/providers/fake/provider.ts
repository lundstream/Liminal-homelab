import type {
  Access, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, ContainerState, DiscoveredItem, DiscoveryResult,
  HealthCheckDef, HealthResult, HypervisorOps, JobIO, LogLine, ProbeResult, Provider, SafetyNet, StateOptions, TargetKind, TargetState,
} from '../types';
import { guestNetPreflight, guestRollback, guestSafetyNet } from '../guest-safety';
import { NotImplementedYet } from '../types';
import { idKey } from '../common';
import { familiarName, parseImageRef } from '../../lib/image-ref';
import { SELF_LABEL } from '../docker-inventory';
import { containerUpdates } from '../docker-state';
import { lifecycleFor, windowsServerProduct } from '../../lib/eol';
import { compareVersions } from '../../lib/version';
import { fakeName, type FakeWorld } from './world';
import { PowerShellError } from '../../transport/powershell';
import { bound } from '../logs';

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
  /** Expands the host's log templates over the window; a Docker target sees only container lines. */
  async collectLogs(a: Access, o: CollectLogsOptions): Promise<CollectedLogs> {
    const h = this.hostFor(a);
    if (!h.reachable) throw new Error('Connection refused');
    this.world.record(`${this.kind}:collectLogs:${h.name}`);
    const from = o.since.getTime();
    const span = Math.max(1, o.until.getTime() - from);
    const lines: LogLine[] = [];
    let n = 100;
    for (const t of h.logs) {
      if ((this.kind === 'docker') !== t.source.startsWith('container/')) continue;
      const times: number[] = [];
      if (t.everyMinutes) for (let at = from + 60_000; at < from + span; at += t.everyMinutes * 60_000) times.push(at);
      else for (let i = 0; i < (t.count ?? 1); i++) times.push(from + Math.floor(((i + 0.5) * span) / (t.count ?? 1)) + i * 7_013);
      for (const at of times) lines.push({ source: t.source, ts: new Date(at).toISOString(), level: t.level, text: t.text.replace(/\{n\}/g, () => String(n++)) });
    }
    lines.sort((x, y) => (x.ts ?? '').localeCompare(y.ts ?? ''));
    const b = bound(lines, o);
    return { lines: b.lines, truncated: b.truncated, facts: { journal: 'read', uptimeSeconds: h.uptimeSeconds } };
  }
  // ---- containers (item 8)
  private fakeContainer(a: Access, io: JobIO) {
    const h = this.hostFor(a);
    const name = String(io.params.container);
    const c = h.containers.find((x) => x.name === name);
    if (!c) throw new Error(`No container named ${name}`);
    return { h, c, name };
  }

  private async dockerPreflight(a: Access, io: JobIO): Promise<CheckLine[]> {
    const h = this.hostFor(a);
    this.world.record(`docker:preflight:${h.name}:${String(io.params.container)}`);
    if (!h.reachable) return [{ name: 'Reachable', ok: false, detail: 'Connection refused' }];
    const c = h.containers.find((x) => x.name === io.params.container);
    if (!c) return [{ name: 'Container', ok: false, detail: `No container named ${String(io.params.container)}` }];
    if (c.labels?.[SELF_LABEL] === 'true') return [{ name: 'Not this app', ok: false, detail: 'This app never updates its own containers this way' }];
    const registry = this.world.registry.get(c.image) ?? c.digest;
    io.memo.image = c.image;
    io.memo.runningDigest = c.digest;
    io.memo.registryDigest = registry;
    io.memo.updateAvailable = registry !== c.digest;
    io.memo.compose = c.compose ?? null;
    const lines: CheckLine[] = [{ name: 'Container', ok: true, detail: c.name }, { name: 'Newer image', ok: true, detail: io.memo.updateAvailable ? 'yes' : 'current' }];
    if (io.params.hostSnapshot) lines.push(await guestNetPreflight(a, { ...io, memo: { ...io.memo, allowBackup: false } }));
    return lines;
  }

  // ---- patching (item 7): the real shared safety-net logic over fake hypervisor ops.
  async preflight(a: Access, io: JobIO): Promise<CheckLine[]> {
    if (this.kind === 'docker') return this.dockerPreflight(a, io);
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:preflight:${h.name}`);
    if (!h.reachable) return [{ name: 'Reachable', ok: false, detail: 'Connection refused' }];
    io.memo.servicesBefore = ['sshd.service', 'cron.service'];
    io.memo.packageManager = this.kind === 'windows' ? 'wua' : 'apt';
    const lines: CheckLine[] = [
      { name: 'Reachable', ok: true, detail: 'fake' },
      { name: 'Free space', ok: h.diskFreeMb >= 1024, detail: `${h.diskFreeMb} MB free, 1024 MB needed` },
    ];
    if (this.kind === 'windows') {
      lines.push({ name: 'Windows helper', ok: h.helperVersion === '1.0.0', detail: h.helperVersion ? `Version ${h.helperVersion}` : 'Not installed' });
    }
    lines.push(await guestNetPreflight(a, io));
    return lines;
  }

  async prepareSafetyNet(a: Access, io: JobIO): Promise<SafetyNet> {
    this.world.record(`${this.kind}:prepareSafetyNet:${this.hostFor(a).name}`);
    if (this.kind === 'docker') {
      const { c, name } = this.fakeContainer(a, io);
      const host = io.params.hostSnapshot ? await guestSafetyNet(a, io, { allowBackup: false }) : null;
      return { kind: 'image', description: `Recorded configuration of ${name}`, ref: { name, imageId: c.imageId, digest: c.digest, hostSnapshot: host } };
    }
    return guestSafetyNet(a, io, { allowBackup: io.memo.allowBackup !== false });
  }

  async applyUpdates(a: Access, io: JobIO): Promise<ApplyResult> {
    if (this.kind === 'docker') {
      const { c, name } = this.fakeContainer(a, io);
      this.world.record(`docker:applyUpdates:${name}`);
      const next = this.world.registry.get(c.image) ?? c.digest;
      if (next === c.digest) return { changed: false, rebootRequired: false, summary: 'already current' };
      c.digest = next;
      c.imageId = `${c.imageId}-new`;
      c.healthy = !c.failsAfterUpdate;
      return { changed: true, rebootRequired: false, summary: `${name} updated` };
    }
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:applyUpdates:${h.name}`);
    if (h.applyFails) throw new Error(h.applyFails);
    // Held versions stay pending, like an apt pin of priority -1 (item 18b).
    const holds = (io.memo.hold as Array<{ name: string; version: string }> | undefined) ?? [];
    const isHeld = (u: { name: string; newVersion?: string | null }) => holds.some((x) => x.name === u.name && x.version === (u.newVersion ?? ''));
    const n = h.updates.filter((u) => !isHeld(u)).length;
    await io.log(`fake: installing ${n} update(s)${holds.length ? `, holding ${holds.length}` : ''}`);
    this.world.record(`${this.kind}:applied:${h.name}:${h.updates.filter((u) => !isHeld(u)).map((u) => `${u.name}@${u.newVersion}`).join(',')}`);
    h.updates = h.updates.filter(isHeld);
    h.broken = h.healthFailsAfterApply;
    h.rebootRequired = h.rebootAfterApply;
    return { changed: n > 0, rebootRequired: h.rebootAfterApply, summary: `${n} upgraded` };
  }

  async reboot(a: Access, _io: JobIO): Promise<void> {
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:reboot:${h.name}`);
    h.uptimeSeconds = 5;
    h.rebootRequired = false;
    if (h.staysDownAfterReboot) h.reachable = false;
  }

  async probe(a: Access): Promise<ProbeResult> {
    const h = this.hostFor(a);
    return h.reachable ? { up: true, uptimeSeconds: h.uptimeSeconds } : { up: false, uptimeSeconds: null, error: 'Connection refused' };
  }

  async healthCheck(a: Access, checks: HealthCheckDef[], io: JobIO): Promise<HealthResult> {
    if (this.kind === 'docker') {
      const { c } = this.fakeContainer(a, io);
      const ok = c.healthy !== false;
      return { ok, checks: [{ name: 'Running', ok: true, detail: 'running' }, { name: 'Docker healthcheck', ok, detail: ok ? 'healthy' : 'unhealthy' }] };
    }
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:healthCheck:${h.name}`);
    if (!h.reachable) return { ok: false, checks: [{ name: 'Reachable', ok: false, detail: 'Connection refused' }] };
    const lines: CheckLine[] = [
      { name: 'Reachable', ok: true, detail: 'fake' },
      { name: 'Services', ok: !h.broken, detail: h.broken ? 'Not running any more: nginx.service' : 'all services that ran before still run' },
    ];
    for (const c of checks) lines.push({ name: `${c.kind} check`, ok: !h.broken, detail: h.broken ? 'failed' : 'ok' });
    return { ok: lines.every((l) => l.ok), checks: lines };
  }

  async rollback(a: Access, net: SafetyNet, io: JobIO): Promise<void> {
    this.world.record(`${this.kind}:rollback:${this.hostFor(a).name}`);
    if (this.kind === 'docker') {
      const { c } = this.fakeContainer(a, io);
      c.digest = String(net.ref.digest);
      c.imageId = String(net.ref.imageId);
      c.healthy = true;
      return;
    }
    await guestRollback(a, net, io);
  }

  async maintenance(a: Access, action: string, args: Record<string, unknown> = {}, io?: JobIO): Promise<Record<string, unknown>> {
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:maintenance:${action}:${h.name}${args.container ? `:${String(args.container)}` : ''}`);
    if (action === 'finish-container') return { ok: true };
    if (action === 'install-helper') {
      await io?.log(`Running PowerShell "Windows helper: install" on ${h.name}`);
      if (h.helperInstallFails) {
        throw new PowerShellError('Windows helper: install', { code: 1, signal: null, stdout: 'Creating C:\\ProgramData\\LiminalHelper', stderr: h.helperInstallFails, truncated: false });
      }
      h.helperVersion = '1.0.0';
      return { version: '1.0.0' };
    }
    if (action === 'helper-status') return { installed: !!h.helperVersion, version: h.helperVersion, bundled: '1.0.0' };
    throw new Error(`Unknown action ${action}`);
  }

  hypervisorOps(_a: Access): HypervisorOps {
    const w = this.world;
    const guest = (vmid: number) => w.guest(vmid);
    return {
      async canSnapshot(_node, _type, vmid) {
        return guest(vmid).snapshotCapable === false ? { ok: false, reason: 'the disk is on LVM-thick storage' } : { ok: true, reason: '' };
      },
      async createSnapshot(_node, _type, vmid, name, description) {
        w.record(`hv:createSnapshot:${vmid}:${name}`);
        const g = guest(vmid);
        const h = w.hostForGuest(vmid);
        g.snapshots = [...(g.snapshots ?? []), { name, description, image: h ? w.imageOf(h) : { updates: [], broken: false, rebootRequired: false } }];
      },
      async rollbackSnapshot(_node, _type, vmid, name) {
        w.record(`hv:rollbackSnapshot:${vmid}:${name}`);
        const snap = guest(vmid).snapshots?.find((s) => s.name === name);
        if (!snap) throw new Error(`snapshot ${name} not found`);
        const h = w.hostForGuest(vmid);
        if (h) w.restore(h, snap.image);
        guest(vmid).status = 'stopped';
      },
      async deleteSnapshot(_node, _type, vmid, name) {
        w.record(`hv:deleteSnapshot:${vmid}:${name}`);
        const g = guest(vmid);
        g.snapshots = (g.snapshots ?? []).filter((s) => s.name !== name);
      },
      async listSnapshots(_node, _type, vmid) {
        return (guest(vmid).snapshots ?? []).map((s) => ({ name: s.name, description: s.description, snaptime: null }));
      },
      async backupStorages() {
        return w.backupStorages;
      },
      async backupGuest(_node, _type, vmid, opts) {
        w.record(`hv:backupGuest:${vmid}:${opts.storage}`);
        if (!w.backupOk) return { ok: false, volid: null, storage: opts.storage, log: 'ERROR: backup failed: storage full' };
        const volid = `${opts.storage}:backup/vm/${vmid}/fake-${w.backups.size + 1}`;
        const h = w.hostForGuest(vmid);
        w.backups.set(volid, h ? w.imageOf(h) : { updates: [], broken: false, rebootRequired: false });
        return { ok: true, volid, storage: opts.storage, log: 'INFO: Finished Backup' };
      },
      async restoreBackup(_node, _type, vmid, volid) {
        w.record(`hv:restoreBackup:${vmid}:${volid}`);
        const img = w.backups.get(volid);
        if (!img) throw new Error(`backup ${volid} not found`);
        const h = w.hostForGuest(vmid);
        if (h) w.restore(h, img);
        guest(vmid).status = 'stopped';
      },
      async guestStatus(_node, _type, vmid) {
        return guest(vmid).status;
      },
      async startGuest(_node, _type, vmid) {
        w.record(`hv:startGuest:${vmid}`);
        guest(vmid).status = 'running';
      },
      async listGuests(node) {
        return w.cluster.guests.filter((g) => g.node === node).map((g) => ({ vmid: g.vmid, type: g.type, name: g.name, status: g.status }));
      },
    };
  }
}
