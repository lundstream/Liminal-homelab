import type {
  Access, ActionInspection, ActionResult, ApplyResult, AttachmentSource, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, ContainerState, DiscoveredItem, DiscoveryResult, TargetAction,
  HealthCheckDef, HealthResult, HypervisorOps, InstalledList, InstalledPackage, JobIO, LogLine, ProbeResult, Provider, ReadinessOptions, SafetyNet, StateOptions, TargetKind, TargetState,
} from '../types';
import { guestNetPreflight, guestRollback, guestSafetyNet } from '../guest-safety';
import { guestReadiness, safetyNetReadiness } from '../readiness';
import { NotImplementedYet } from '../types';
import { idKey } from '../common';
import { familiarName, parseImageRef } from '../../lib/image-ref';
import { SELF_LABEL } from '../docker-inventory';
import { containerUpdates } from '../docker-state';
import { lifecycleFor, windowsServerProduct } from '../../lib/eol';
import { compareVersions } from '../../lib/version';
import { FAKE_HELPER_VERSION, fakeName, type FakeHost, type FakeWorld } from './world';
import { PowerShellError } from '../../transport/powershell';
import { bound } from '../logs';
import { HELPER_SINCE, helperAtLeast } from '../windows-helper';
import { WINGET_MIN_BUILD, windowsFakesOnly, wingetCommand } from '../windows-action';
import { packageCommand } from '../linux-action';
import { wingetLine } from '../windows-patch';
import { selfAction } from '../self-guest';

/** Item 49: the uninstall entry a winget id leaves on a real machine (its name is not the id). */
export const FAKE_WINGET_ENTRIES: Record<string, { displayName: string; publisher: string }> = {
  'Notepad++.Notepad++': { displayName: 'Notepad++ (64-bit x64)', publisher: 'Notepad++ Team' },
  '7zip.7zip': { displayName: '7-Zip 25.01 (x64)', publisher: 'Igor Pavlov' },
  'Mozilla.Firefox': { displayName: 'Mozilla Firefox (x64 en-US)', publisher: 'Mozilla' },
};

/**
 * Item 49: what the fake machine reports as installed. Linux: its `installed` map, plus the current
 * version of each pending update not in it; Windows: its `installed` map as uninstall entries.
 */
export function fakeInstalled(h: FakeHost, kind: TargetKind): InstalledList {
  const source = kind === 'windows' ? 'registry' : 'dpkg';
  if (h.installedError) return { source, packages: [], truncated: false, error: h.installedError };
  const out = new Map<string, InstalledPackage>();
  if (kind !== 'windows') {
    for (const u of h.updates) {
      const name = u.name.replace(/:[a-z0-9-]+$/, '');
      const source = u.source?.name ?? h.installedInfo[name]?.source ?? null;
      if (u.currentVersion && !(name in h.installed)) out.set(name, { name, version: u.currentVersion, arch: h.installedInfo[name]?.arch ?? 'amd64', source: source && source !== name ? source : null });
    }
  }
  for (const [key, version] of Object.entries(h.installed)) {
    const info = h.installedInfo[key] ?? {};
    if (kind === 'windows') {
      const entry = FAKE_WINGET_ENTRIES[key];
      const name = info.displayName ?? entry?.displayName ?? key;
      out.set(name, { name, version, arch: info.arch ?? 'x64', publisher: info.publisher ?? entry?.publisher ?? null, installedOn: info.installedOn ?? null });
    } else {
      out.set(key, { name: key, version, arch: info.arch ?? 'amd64', source: info.source ?? null });
    }
  }
  return { source, packages: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)), truncated: false, error: null };
}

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
      os: { name: h.os.name, version: h.os.version, id: h.os.id, codename: h.os.codename ?? (h.os.id === 'debian' && h.os.version === '13' ? 'trixie' : null), build: h.os.build ?? null, kernel: null, eol: lifecycleFor(eolId, eolVersion, now) },
      packageManager: this.kind === 'windows' ? 'wua' : 'apt',
      pendingUpdates: h.updates.map((u) => ({ ...u })),
      rebootRequired: h.rebootRequired,
      uptimeSeconds: h.uptimeSeconds,
      lastInstallAt: h.lastInstallAt,
      warnings: [],
      refreshedAt: opts.refreshPackageLists ? now.toISOString() : null,
    };
    state.installed = fakeInstalled(h, this.kind);
    if (state.installed.error) state.warnings.push(`The installed ${this.kind === 'windows' ? 'programs' : 'packages'} could not be read: ${state.installed.error}`);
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
      lines.push({ name: 'Windows helper', ok: h.helperVersion === FAKE_HELPER_VERSION, detail: h.helperVersion ? `Version ${h.helperVersion}` : 'Not installed' });
    }
    lines.push(await guestNetPreflight(a, io));
    return lines;
  }

  /** The read-only preflight (item 20), with the real shared safety-net checks over fake hypervisor ops. */
  async readiness(a: Access, opts: ReadinessOptions): Promise<CheckLine[]> {
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:readiness:${h.name}`);
    if (!h.reachable) return [{ name: 'Reachable', ok: false, detail: 'Connection refused' }];
    if (this.kind === 'proxmox') {
      const ops = this.hypervisorOps(a);
      const lines: CheckLine[] = [];
      for (const g of opts.guests ?? []) lines.push(...await guestReadiness(ops, g, { backupStorage: opts.backupStorage, allowBackup: true, prefix: `${g.name}: ` }));
      return lines.length ? lines : [{ name: 'Guests to patch', ok: true, warning: true, detail: 'No guest is linked to a Linux or Windows target yet' }];
    }
    const lines: CheckLine[] = [];
    if (this.kind === 'linux') {
      lines.push({ name: 'sudo for the patch commands', ok: true, detail: 'Allowed without a password: sh, apt-get, systemctl, systemd-run, journalctl' });
      lines.push(h.packageLocked
        ? { name: 'Package manager free', ok: false, detail: 'In use: unattended-upgr, lock /var/lib/dpkg/lock-frontend', fix: `Wait for it to finish (on ${h.name}: ps -ef | grep -E 'apt|dpkg|unattended')` }
        : { name: 'Package manager free', ok: true, detail: 'No package operation running, no lock held' });
      lines.push({ name: 'Free space on /', ok: h.diskFreeMb >= 1024, detail: `${h.diskFreeMb} MB free, 1024 MB needed`, fix: h.diskFreeMb >= 1024 ? undefined : `On ${h.name}: free space (sudo apt clean)` });
      lines.push({ name: 'Reboot possible', ok: true, detail: 'systemctl reboot (kvm)' });
    } else if (this.kind === 'windows') {
      const ok = h.helperVersion === FAKE_HELPER_VERSION;
      lines.push({ name: 'Windows helper', ok, detail: !h.helperVersion ? "Not installed" : ok ? `Version ${h.helperVersion}` : `Version ${h.helperVersion} installed, ${FAKE_HELPER_VERSION} expected`, fix: ok ? undefined : 'Machines, its page, Helper, Install (it shows the scripts first and runs as a job).' });
      lines.push({ name: 'Windows Update service', ok: true, detail: 'wuauserv start type Manual; the Windows Update API answers' });
      lines.push({ name: 'Free space on C:', ok: h.diskFreeMb >= 5120, detail: `${(h.diskFreeMb / 1024).toFixed(1)} GB free, 5 GB needed` });
      // Item 16.4: the same winget line as the real preflight.
      lines.push(wingetLine({ path: h.winget?.path ?? null, source: 'the App Installer package folder', version: h.winget?.version ?? null, build: Number((h.os.build ?? '26100').split('.')[0]), error: h.winget ? null : 'App Installer is not installed' }, h.name));
    } else if (this.kind === 'docker') {
      const projects = [...new Set(h.containers.filter((c) => c.compose).map((c) => c.compose!.project))];
      if (projects.length) lines.push({ name: 'docker compose', ok: true, detail: `Version 2.40.3, used by ${projects.length} project(s)` });
      for (const p of projects) lines.push({ name: `Compose project ${p}`, ok: true, detail: h.containers.filter((c) => c.compose?.project === p).map((c) => c.compose!.configFiles.join(', ')).join(', ') });
      lines.push({ name: 'Free space for images', ok: true, detail: `${h.diskFreeMb} MB free under /var/lib/docker, 2048 MB needed` });
      if (a.target.settings.snapshotHostBeforeBatch) lines.push(...await safetyNetReadiness(a, { ...opts, allowBackup: false }));
      return lines;
    }
    lines.push(...await safetyNetReadiness(a, opts));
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
    if (h.applyStepMs) {
      // Dev demo pacing (item 21): one line per package, as a real run prints them.
      for (const u of h.updates.filter((x) => !isHeld(x))) {
        await io.sleep(h.applyStepMs);
        await io.log(`Unpacking ${u.name} (${u.newVersion ?? ''}) over (${u.currentVersion ?? ''}) ...\nSetting up ${u.name} (${u.newVersion ?? ''}) ...`);
      }
    }
    this.world.record(`${this.kind}:applied:${h.name}:${h.updates.filter((u) => !isHeld(u)).map((u) => `${u.name}@${u.newVersion}`).join(',')}`);
    // Item 49: what a Linux patch installed is what the installed list shows next (Windows updates are KB numbers).
    if (this.kind !== 'windows') for (const u of h.updates.filter((x) => !isHeld(x) && x.newVersion)) h.installed[u.name.replace(/:[a-z0-9-]+$/, '')] = u.newVersion!;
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
      { name: 'Services', ok: !h.broken, detail: h.broken ? `Not running any more: ${h.brokenService ?? 'nginx.service'}` : 'all services that ran before still run' },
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

  // ---- scripts and software installs (item 16): the same lines and decisions as the real providers, on the fake host.
  async inspectAction(a: Access, action: TargetAction, io: JobIO): Promise<ActionInspection> {
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:inspectAction:${h.name}:${action.kind}`);
    if (!h.reachable) throw new Error('Connection refused');
    const lines: CheckLine[] = [];
    let installed: boolean | null = null;
    let detail = '';
    let command: string | undefined;
    if (this.kind === 'windows') {
      if (action.kind === 'package') throw new Error('Distribution packages are for Linux targets');
      const untried = windowsFakesOnly(action);
      if (untried) lines.push({ name: 'Verified only against fakes', ok: true, warning: true, detail: untried });
      const need = HELPER_SINCE[action.kind === 'script' ? 'script' : action.kind === 'winget' ? 'winget' : 'install-zip'];
      const ok = helperAtLeast(h.helperVersion, need);
      lines.push({ name: 'Windows helper for this job', ok, detail: !h.helperVersion ? 'Not installed' : ok ? `Version ${h.helperVersion}` : `Version ${h.helperVersion} is older than ${need}`, fix: ok ? undefined : 'Machines, its page, Helper, Install (it shows the scripts first and runs as a job).' });
      if (action.kind === 'winget') {
        command = wingetCommand(action);
        const build = Number((h.os.build ?? '26100').split('.')[0]);
        if (build < WINGET_MIN_BUILD) lines.push({ name: 'winget', ok: false, detail: `This Windows version (build ${build}) does not support winget: Windows 10 1809, Windows Server 2019 or later is needed`, fix: 'Use a zip package for this machine instead' });
        else if (!h.winget) lines.push({ name: 'winget', ok: false, detail: 'winget is not installed: App Installer (Microsoft.DesktopAppInstaller) is not installed', fix: 'Install App Installer (Microsoft.DesktopAppInstaller) for all users on this machine, or use a zip package instead' });
        else lines.push({ name: 'winget', ok: true, detail: `${h.winget.version} at ${h.winget.path}; run as SYSTEM from there, since winget is not on the path for SYSTEM` });
        detail = 'winget checks whether it is installed when the job runs';
      } else if (action.kind === 'zip') {
        command = action.op === 'install' ? action.installCommand : action.uninstallCommand ?? undefined;
        if (action.op === 'uninstall' && !action.uninstallCommand) lines.push({ name: 'Uninstall command', ok: false, detail: 'This package has no uninstall command' });
        const rule = action.detection;
        if (rule && rule.kind !== 'command') {
          const key = rule.kind === 'file' ? rule.path : rule.key;
          installed = h.files.includes(key);
          detail = installed ? `${key} exists` : `${key} does not exist`;
        } else detail = rule ? 'the detection command runs first in a real run, as SYSTEM (never in a dry run)' : 'no detection rule: it runs every time';
      } else {
        command = `powershell.exe -File script.ps1 as SYSTEM; stopped after ${action.timeoutSeconds} s`;
      }
      return { lines, installed, detail, command };
    }
    if (action.kind === 'zip' || action.kind === 'winget') throw new Error(`${action.kind} packages are for Windows targets`);
    if (action.kind === 'package') {
      const have = h.installed[action.name];
      installed = have !== undefined && (!action.version || have === action.version);
      detail = have !== undefined ? `${action.name} ${have} is installed` : `${action.name} is not installed`;
      command = packageCommand('apt', action);
      if (action.op === 'install' && !installed) {
        lines.push(h.available[action.name]
          ? { name: 'In the package lists', ok: true, detail: `${action.name} ${h.available[action.name]} can be installed` }
          : { name: 'In the package lists', ok: true, warning: true, detail: `${action.name} is not in the package lists as they are now; a real run refreshes them first (apt-get update), and fails if it is still not found` });
      }
      return { lines, installed, detail, command };
    }
    lines.push({ name: 'Time limit', ok: true, detail: `The script is stopped after ${action.timeoutSeconds} s` });
    const rule = action.op === 'install' ? action.detection : null;
    if (rule?.kind === 'file') {
      installed = h.files.includes(rule.path);
      detail = installed ? `${rule.path} exists` : `${rule.path} does not exist`;
    } else if (rule?.kind === 'command') {
      const m = /dpkg\s+-s\s+(\S+)/.exec(rule.command);
      if (io.dryRun || !m) detail = 'the detection command runs first in a real run (never in a dry run)';
      else {
        installed = h.installed[m[1]] !== undefined;
        detail = `the detection command exited ${installed ? 0 : 1} (${installed ? 'installed' : 'not installed'} when ${rule.expectExit})`;
      }
    }
    return { lines, installed, detail, command: `timeout -k 30 ${action.timeoutSeconds} /bin/sh script, as root` };
  }

  async runAction(a: Access, action: TargetAction, io: JobIO, files: AttachmentSource): Promise<ActionResult> {
    const h = this.hostFor(a);
    const name = action.kind === 'script' ? action.name : action.kind === 'package' ? action.name : action.kind === 'winget' ? action.id : action.file.name;
    this.world.record(`${this.kind}:runAction:${h.name}:${action.kind}:${'op' in action ? action.op ?? 'run' : 'run'}:${name}`);
    if (!h.reachable) throw new Error('Connection refused');
    if (this.kind === 'windows') {
      if (action.kind === 'package') throw new Error('Distribution packages are for Linux targets');
      const untried = windowsFakesOnly(action);
      await io.log(`Through the Windows helper as SYSTEM.${untried ? ` Note: ${untried}.` : ''}`);
      const need = HELPER_SINCE[action.kind === 'script' ? 'script' : action.kind === 'winget' ? 'winget' : 'install-zip'];
      if (!helperAtLeast(h.helperVersion, need)) throw new Error(`The helper on ${h.name} is ${h.helperVersion ?? 'not installed'}; this job needs ${need}`);
    }
    if (action.kind === 'script') {
      const b = h.scripts[action.name] ?? {};
      await io.log(`fake: running ${action.name} v${action.version}`);
      // A fake script prints its parameters, so tests see that secret values never reach the log.
      for (const p of action.params) await io.log(`${p.name}=${p.value}`);
      for (const line of b.output ?? []) await io.log(line);
      if (h.applyStepMs) await io.sleep(h.applyStepMs);
      if (b.hangs) throw new Error(`${action.name} did not finish within ${action.timeoutSeconds} s and was stopped (exit 124)`);
      if (b.breaks) h.broken = true;
      const rc = b.exitCode ?? 0;
      if (action.op === 'install' && action.detection?.kind === 'file' && rc === 0) h.files.push(action.detection.path);
      if (!action.expectedExitCodes.includes(rc)) throw new Error(`${action.name} exited with ${rc}, expected ${action.expectedExitCodes.join(' or ')}`);
      return { exitCode: rc, summary: `${action.name} v${action.version} exited ${rc} after 1 s`, changed: true };
    }
    if (action.kind === 'package') {
      await io.log(`Running as root: ${packageCommand('apt', action)}`);
      if (action.op === 'install') {
        const v = action.version ?? h.available[action.name];
        if (!h.available[action.name]) throw new Error(`apt-get exited with 100 while installing ${action.name}: E: Unable to locate package ${action.name}`);
        h.installed[action.name] = v;
        if (h.healthFailsAfterApply) h.broken = true;
      } else delete h.installed[action.name];
      return { exitCode: 0, summary: `${action.op === 'install' ? 'Installed' : 'Removed'} ${action.name}${action.version ? ` ${action.version}` : ''} in 1 s`, changed: true };
    }
    if (action.kind === 'winget') {
      if (!h.winget) throw new Error('winget was not found: App Installer is not installed. Install App Installer for all users, or use a zip package instead.');
      await io.log(`Running as SYSTEM: ${wingetCommand(action)}`);
      if (action.op === 'install') {
        if (h.installed[action.id] && !action.version) return { exitCode: 0, summary: `Nothing to do: ${action.id} is installed`, changed: false };
        if (!h.available[action.id]) throw new Error(`${action.id}: winget install exited -1978335212 (no package found matching the id), expected 0`);
        h.installed[action.id] = action.version ?? h.available[action.id];
      } else {
        if (!h.installed[action.id]) return { exitCode: 0, summary: `Nothing to do: ${action.id} is not installed`, changed: false };
        delete h.installed[action.id];
      }
      return { exitCode: 0, summary: `${action.op === 'install' ? 'Installed' : 'Removed'} ${action.id}`, changed: true };
    }
    // A zip: the bytes come from the app's file store and are checked against their SHA-256 there.
    const data = await files.read(action.file);
    await io.log(`Copying ${action.file.name} (${data.length} bytes) to the helper's inbox; checksum verified by the runner; extracted to a temp folder; command run as SYSTEM; cleaned up afterwards`);
    const cmd = action.op === 'install' ? action.installCommand : action.uninstallCommand;
    if (!cmd) throw new Error('No uninstall command was given for this package');
    const key = action.detection && action.detection.kind !== 'command' ? (action.detection.kind === 'file' ? action.detection.path : action.detection.key) : null;
    if (h.zipExitCode && !action.expectedExitCodes.includes(h.zipExitCode)) throw new Error(`${action.file.name}: ${action.op} command exited ${h.zipExitCode}, expected ${action.expectedExitCodes.join(' or ')}`);
    if (key) {
      if (action.op === 'install' && !h.files.includes(key)) h.files.push(key);
      if (action.op === 'uninstall') h.files = h.files.filter((f) => f !== key);
    }
    return { exitCode: h.zipExitCode, summary: `${action.op === 'install' ? 'Installed' : 'Removed'} ${action.file.name}`, changed: true };
  }

  async maintenance(a: Access, action: string, args: Record<string, unknown> = {}, io?: JobIO): Promise<Record<string, unknown>> {
    // Item 56: the app's own VM, with the same checks as the real Proxmox (providers/self-guest.ts).
    if (this.kind === 'proxmox' && action.startsWith('self.')) {
      this.world.record(`proxmox:maintenance:${action}:${String(args.vmid ?? '')}`);
      return selfAction(this.hypervisorOps(a), action, args);
    }
    const h = this.hostFor(a);
    this.world.record(`${this.kind}:maintenance:${action}:${h.name}${args.container ? `:${String(args.container)}` : ''}`);
    if (action === 'finish-container') return { ok: true };
    if (action === 'install-helper') {
      await io?.log(`Running PowerShell "Windows helper: install" on ${h.name}`);
      if (h.helperInstallFails) {
        throw new PowerShellError('Windows helper: install', { code: 1, signal: null, stdout: 'Creating C:\\ProgramData\\LiminalHelper', stderr: h.helperInstallFails, truncated: false });
      }
      h.helperVersion = FAKE_HELPER_VERSION;
      return { version: FAKE_HELPER_VERSION };
    }
    if (action === 'helper-status') return { installed: !!h.helperVersion, version: h.helperVersion, bundled: FAKE_HELPER_VERSION };
    throw new Error(`Unknown action ${action}`);
  }

  hypervisorOps(a: Access): HypervisorOps {
    const w = this.world;
    const guest = (vmid: number) => w.guest(vmid);
    const pve = this.hostFor(a);
    const GiB = 1024 ** 3;
    return {
      async permissions(path) {
        w.record(`hv:permissions:${path}`);
        const all = ['Sys.Audit', 'VM.Audit', 'VM.Snapshot', 'VM.Snapshot.Rollback', 'VM.Backup', 'VM.PowerMgmt', 'Datastore.Audit', 'Datastore.AllocateSpace', 'SDN.Use'];
        const missing = new Set([...pve.missingPrivileges, ...(path.startsWith('/vms/') ? pve.missingGuestPrivileges : [])]);
        return Object.fromEntries(all.filter((p) => !missing.has(p)).map((p) => [p, true]));
      },
      async guestConfig(_node, type, vmid) {
        const g = guest(vmid);
        return type === 'lxc'
          ? { rootfs: `local-lvm:vm-${vmid}-disk-0,size=8G`, net0: 'name=eth0,bridge=vmbr0,ip=dhcp' }
          : { scsi0: `local-lvm:vm-${vmid}-disk-0,iothread=1,size=32G`, ide2: 'none,media=cdrom', agent: g.agent === false ? '0' : '1', net0: 'virtio=BC:24:11:00:00:01,bridge=vmbr0', ...(g.uuid ? { smbios1: `uuid=${g.uuid}` } : {}) };
      },
      async allGuests() {
        return w.cluster.guests.map((g) => ({ node: g.node, vmid: g.vmid, type: g.type, name: g.name, template: !!g.template }));
      },
      async setSnapshotDescription(_node, _type, vmid, name, description) {
        w.record(`hv:setSnapshotDescription:${vmid}:${name}`);
        const s = guest(vmid).snapshots?.find((x) => x.name === name);
        if (!s) throw new Error(`snapshot ${name} not found`);
        s.description = description;
      },
      async rollbackAndStart(_node, _type, vmid, name) {
        w.record(`hv:rollbackAndStart:${vmid}:${name}`);
        if (!guest(vmid).snapshots?.some((s) => s.name === name)) throw new Error(`snapshot ${name} not found`);
        w.selfRollbacks.push({ vmid, name });
        return `UPID:fake:rollback:${vmid}:${name}`;
      },
      async restoreBlockers() {
        // As the real node: SDN.Use on the bridge, from the role on "/" (Proxmox VE 8 and later).
        return pve.missingPrivileges.includes('SDN.Use') ? ['SDN.Use on /sdn/zones/localnetwork/vmbr0'] : [];
      },
      async storageStatus(_node, storage) {
        return { type: storage === 'pbs' ? 'pbs' : 'lvmthin', totalBytes: 500 * GiB, availBytes: w.storageFreeGiB * GiB, active: true };
      },
      async agentAnswers(_node, vmid) {
        return guest(vmid).agent === false ? { ok: false, reason: 'not running' } : { ok: true, reason: '' };
      },
      async canSnapshot(_node, _type, vmid) {
        return guest(vmid).snapshotCapable === false ? { ok: false, reason: 'the disk is on LVM-thick storage' } : { ok: true, reason: '' };
      },
      async createSnapshot(_node, _type, vmid, name, description) {
        w.record(`hv:createSnapshot:${vmid}:${name}`);
        const g = guest(vmid);
        if (g.createFails) throw new Error(g.createFails);
        const h = w.hostForGuest(vmid);
        g.snapshots = [...(g.snapshots ?? []), { name, description, image: h ? w.imageOf(h) : { updates: [], broken: false, rebootRequired: false } }];
      },
      async rollbackSnapshot(_node, _type, vmid, name) {
        w.record(`hv:rollbackSnapshot:${vmid}:${name}`);
        if (guest(vmid).rollbackFails) throw new Error(guest(vmid).rollbackFails);
        const snap = guest(vmid).snapshots?.find((s) => s.name === name);
        if (!snap) throw new Error(`snapshot ${name} not found`);
        const h = w.hostForGuest(vmid);
        if (h) w.restore(h, snap.image);
        if (h && guest(vmid).downAfterRollback) h.reachable = false;
        guest(vmid).status = 'stopped';
      },
      async deleteSnapshot(_node, _type, vmid, name) {
        w.record(`hv:deleteSnapshot:${vmid}:${name}`);
        const g = guest(vmid);
        if (g.deleteFails) throw new Error(g.deleteFails);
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
        if (guest(vmid).rollbackFails) { guest(vmid).status = 'stopped'; throw new Error(guest(vmid).rollbackFails); }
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
