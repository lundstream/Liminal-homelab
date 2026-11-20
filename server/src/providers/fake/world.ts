// An in-memory homelab for tests and UI development. Every real provider has a
// fake twin here; behaviour is scripted per host (unreachable, bad auth, failing
// health check after an update, storage without snapshots, ...).
import type { PendingUpdate, ProxmoxNodeState, TargetKind } from '../types';

export interface FakeContainer {
  name: string;
  /** As configured, e.g. "nginx:1.27". */
  image: string;
  imageId: string;
  digest: string | null;
  state: 'running' | 'exited' | 'restarting';
  created: string;
  imageCreated: string;
  compose?: { project: string; service: string; workingDir: string; configFiles: string[] };
  labels?: Record<string, string>;
  /** The new image breaks the container (health fails) (item 8). */
  failsAfterUpdate?: boolean;
  healthy?: boolean;
}

export interface FakeHost {
  name: string;
  kind: TargetKind;
  reachable: boolean;
  authOk: boolean;
  hostKey: string;
  tlsFingerprint: string;
  /** Simulated facts reported by the connection test. */
  facts: Record<string, string | number | boolean | null>;
  /** Missing permissions make the connection test fail at the permission stage. */
  missingPrivileges: string[];
  containers: FakeContainer[];
  /** State the fake reports (item 4). */
  os: { id: string; version: string; name: string; build?: string };
  updates: PendingUpdate[];
  rebootRequired: boolean;
  uptimeSeconds: number;
  lastInstallAt: string | null;
  proxmox: Partial<ProxmoxNodeState> | null;
  stateError: string | null;
  /** Patching behaviour (item 7). */
  diskFreeMb: number;
  applyFails: string | null;
  healthFailsAfterApply: boolean;
  rebootAfterApply: boolean;
  staysDownAfterReboot: boolean;
  /** True while the host is "broken" by an update (health fails). */
  broken: boolean;
  helperVersion: string | null;
  /** The helper install fails with this PowerShell error text (item 18d). */
  helperInstallFails: string | null;
}

/** What a snapshot or backup of a guest restores. */
export interface FakeHostImage {
  updates: PendingUpdate[];
  broken: boolean;
  rebootRequired: boolean;
}

export interface FakeGuest {
  vmid: number;
  name: string;
  node: string;
  type: 'qemu' | 'lxc';
  status: 'running' | 'stopped';
  ips: string[];
  ostype: string;
  template?: boolean;
  onboot?: boolean;
  tags?: string[];
  /** False: the guest's storage cannot snapshot (LVM-thick, raw). Default true. */
  snapshotCapable?: boolean;
  snapshots?: Array<{ name: string; description: string; image: FakeHostImage }>;
}

export interface FakeNode {
  name: string;
  ip: string;
  status: 'online' | 'offline';
}

export class FakeWorld {
  readonly hosts = new Map<string, FakeHost>();
  readonly cluster: { name: string | null; nodes: FakeNode[]; guests: FakeGuest[] } = { name: null, nodes: [], guests: [] };
  /** Every provider call, in order, for assertions: "kind:method:host[:detail]". */
  readonly calls: string[] = [];

  host(name: string, kind: TargetKind = 'linux'): FakeHost {
    let h = this.hosts.get(name);
    if (!h) {
      h = {
        name,
        kind,
        reachable: name !== 'unreachable',
        authOk: name !== 'badauth',
        hostKey: `SHA256:fake-${name}`,
        tlsFingerprint: `FA:KE:${name.toUpperCase()}`,
        facts: {},
        missingPrivileges: [],
        containers: [],
        os: kind === 'windows'
          ? { id: 'windows', version: '10.0.26100', name: 'Microsoft Windows Server 2025 Standard', build: '26100.4061' }
          : { id: 'debian', version: '13', name: 'Debian GNU/Linux 13 (trixie)' },
        updates: [],
        rebootRequired: false,
        uptimeSeconds: 86400 * 12,
        lastInstallAt: null,
        proxmox: kind === 'proxmox' ? { pveVersion: '9.0.11', runningKernel: '6.14.11-4-pve', newestKernel: '6.14.11-4-pve', rootFsType: 'ext4', rootSource: '/dev/mapper/pve-root' } : null,
        stateError: null,
        diskFreeMb: 20_000,
        applyFails: null,
        healthFailsAfterApply: false,
        rebootAfterApply: false,
        staysDownAfterReboot: false,
        broken: false,
        helperVersion: kind === 'windows' ? '1.0.0' : null,
        helperInstallFails: null,
      };
      this.hosts.set(name, h);
    }
    return h;
  }

  /** Registry digests by image reference ("nginx:1.27"); missing = same as running. */
  readonly registry = new Map<string, string>();

  /** Backup storages on every node, PBS first; and whether backups succeed. */
  backupStorages: Array<{ id: string; type: string; shared: boolean }> = [{ id: 'pbs', type: 'pbs', shared: false }];
  backupOk = true;
  readonly backups = new Map<string, FakeHostImage>();

  /** The host that runs in a guest (guest names equal host names in the fake world). */
  hostForGuest(vmid: number): FakeHost | null {
    const g = this.cluster.guests.find((x) => x.vmid === vmid);
    return g ? this.hosts.get(g.name) ?? null : null;
  }

  imageOf(h: FakeHost): FakeHostImage {
    return { updates: h.updates.map((u) => ({ ...u })), broken: h.broken, rebootRequired: h.rebootRequired };
  }

  restore(h: FakeHost, img: FakeHostImage) {
    h.updates = img.updates.map((u) => ({ ...u }));
    h.broken = img.broken;
    h.rebootRequired = img.rebootRequired;
    h.reachable = true;
  }

  guest(vmid: number): FakeGuest {
    const g = this.cluster.guests.find((x) => x.vmid === vmid);
    if (!g) throw new Error(`fake guest ${vmid} not found`);
    return g;
  }

  record(entry: string) {
    this.calls.push(entry);
  }
}

export function fakeName(address: string): string {
  return address.replace(/^fake:/, '').trim().toLowerCase();
}

const digest = (s: string) => 'sha256:' + Buffer.from(s).toString('hex').padEnd(64, '0').slice(0, 64);

/**
 * The owner's homelab, as the brief describes it: one node "pve" (ext4 on LVM),
 * a PBS VM, a Docker VM with Portainer and services, a Windows DC with CA, a
 * Windows app/lab server, and the Liminal VM itself.
 */
export function seedDemoWorld(world: FakeWorld) {
  world.cluster.name = null;
  world.cluster.nodes = [{ name: 'pve', ip: '192.168.1.10', status: 'online' }];
  world.cluster.guests = [
    { vmid: 100, name: 'pbs', node: 'pve', type: 'qemu', status: 'running', ips: ['192.168.1.11'], ostype: 'l26', onboot: true },
    { vmid: 101, name: 'docker01', node: 'pve', type: 'qemu', status: 'running', ips: ['192.168.1.20'], ostype: 'l26', onboot: true },
    { vmid: 102, name: 'dc01', node: 'pve', type: 'qemu', status: 'running', ips: ['192.168.1.5'], ostype: 'win11', onboot: true },
    { vmid: 103, name: 'app01', node: 'pve', type: 'qemu', status: 'running', ips: ['192.168.1.30'], ostype: 'win11', onboot: true },
    { vmid: 104, name: 'liminal', node: 'pve', type: 'qemu', status: 'running', ips: ['192.168.1.50'], ostype: 'l26', onboot: true },
    { vmid: 900, name: 'debian-template', node: 'pve', type: 'qemu', status: 'stopped', ips: [], ostype: 'l26', template: true },
  ];
  world.host('pve', 'proxmox');
  world.host('pbs', 'linux').facts = { hostname: 'pbs' };
  world.host('docker01', 'linux').facts = { hostname: 'docker01' };
  world.host('dc01', 'windows').facts = { hostname: 'DC01', domainController: true };
  world.host('app01', 'windows').facts = { hostname: 'APP01' };
  // The Linux target and the Docker target for one machine share its address.
  const docker = world.host('docker01');
  const now = Date.now();
  const days = (n: number) => new Date(now - n * 86400_000).toISOString();
  const pkg = (name: string, from: string, to: string, security = false): PendingUpdate => ({ name, currentVersion: from, newVersion: to, security, severity: null });
  world.host('pbs').updates = [pkg('proxmox-backup-server', '4.0.14-1', '4.0.18-1'), pkg('libssl3t64', '3.5.1-1', '3.5.4-1~deb13u1', true)];
  world.host('docker01').updates = [
    pkg('openssh-server', '1:10.0p1-7', '1:10.0p1-7+deb13u1', true),
    pkg('libc6', '2.41-12', '2.41-12+deb13u1', true),
    pkg('docker-ce', '5:29.9.1-1~debian.13~trixie', '5:29.9.2-1~debian.13~trixie'),
  ];
  world.host('docker01').rebootRequired = true;
  world.host('dc01').updates = [
    { name: 'KB5068861', currentVersion: null, newVersion: 'KB5068861', security: true, severity: 'Critical', advisories: ['KB5068861'], cves: ['CVE-2026-20151', 'CVE-2026-20177'], title: '2026-11 Cumulative Update for Microsoft server operating system version 24H2 (KB5068861)' },
  ];
  world.host('dc01').lastInstallAt = new Date(Date.now() - 32 * 86400_000).toISOString();
  world.host('pve').updates = [pkg('proxmox-kernel-6.14.11-5-pve-signed', '', '6.14.11-5', true), pkg('pve-manager', '9.0.11', '9.0.15')];
  world.host('pve').proxmox = { pveVersion: '9.0.11', runningKernel: '6.14.11-4-pve', newestKernel: '6.14.11-4-pve', rootFsType: 'ext4', rootSource: '/dev/mapper/pve-root' };
  docker.containers = [
    { name: 'portainer', image: 'portainer/portainer-ce:2.21.4', imageId: digest('portainer-img'), digest: digest('portainer-2.21.4'), state: 'running', created: days(40), imageCreated: days(60) },
    { name: 'nginx-proxy', image: 'nginx:1.27', imageId: digest('nginx-img'), digest: digest('nginx-1.27-a'), state: 'running', created: days(30), imageCreated: days(35), compose: { project: 'proxy', service: 'nginx', workingDir: '/opt/proxy', configFiles: ['/opt/proxy/compose.yaml'] } },
    { name: 'homeassistant', image: 'ghcr.io/home-assistant/home-assistant:stable', imageId: digest('ha-img'), digest: digest('ha-stable-a'), state: 'running', created: days(12), imageCreated: days(14), compose: { project: 'ha', service: 'homeassistant', workingDir: '/opt/ha', configFiles: ['/opt/ha/compose.yaml'] } },
    { name: 'uptime-kuma', image: 'louislam/uptime-kuma:1', imageId: digest('kuma-img'), digest: digest('kuma-1-a'), state: 'running', created: days(90), imageCreated: days(120) },
  ];
  // Newer images published upstream for two of them.
  world.registry.set('nginx:1.27', digest('nginx-1.27-b'));
  world.registry.set('ghcr.io/home-assistant/home-assistant:stable', digest('ha-stable-b'));
}
