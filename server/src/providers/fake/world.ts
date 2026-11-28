// An in-memory homelab for tests and UI development. Every real provider has a
// fake twin here; behaviour is scripted per host (unreachable, bad auth, failing
// health check after an update, storage without snapshots, ...).
import type { PendingUpdate, ProxmoxNodeState, TargetKind } from '../types';
import { helperFiles } from '../../lib/windows-helper-files';

/** Fake Windows hosts run the helper version this app ships, unless a test says otherwise. */
export const FAKE_HELPER_VERSION = helperFiles().version;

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
  os: { id: string; version: string; name: string; build?: string; codename?: string };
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
  /** The service a broken update stops (shown by the health check); nginx.service by default. */
  brokenService?: string;
  /** True while the host is "broken" by an update (health fails). */
  broken: boolean;
  /** Another package operation holds the lock (item 20). */
  packageLocked: boolean;
  /** Dev demo only: log one line per package and wait this long between them, so the live job view has something to show (item 21). */
  applyStepMs?: number;
  /** Privileges the Proxmox token lacks on guest paths only ("/vms/<id>"), not on "/" (item 20). */
  missingGuestPrivileges: string[];
  helperVersion: string | null;
  /** The helper install fails with this PowerShell error text (item 18d). */
  helperInstallFails: string | null;
  /** Log lines the host produces (item 13), expanded over the requested window. */
  logs: FakeLogTemplate[];
  /** Item 16: how scripts behave here, by script name. */
  scripts: Record<string, FakeScript>;
  /**
   * Installed packages (name or winget id, and version). Item 49: the state collection reports these,
   * plus the current version of every pending Linux update; a patch sets the new versions here.
   */
  installed: Record<string, string>;
  /** Item 49: more about an installed entry (architecture, source, publisher; a Windows display name). */
  installedInfo: Record<string, { arch?: string; source?: string | null; publisher?: string | null; installedOn?: string | null; displayName?: string }>;
  /** Item 49: reading the installed list fails with this message. */
  installedError: string | null;
  /** What the package manager or winget can install here (name, and the version it would install). */
  available: Record<string, string>;
  /** Files and registry keys that exist (zip detection rules). */
  files: string[];
  /** winget on a Windows host; null when App Installer is missing. */
  winget: { path: string; version: string } | null;
  /** A zip install command fails with this exit code. */
  zipExitCode: number;
}

export interface FakeScript {
  exitCode?: number;
  output?: string[];
  /** Runs past its time limit. */
  hangs?: boolean;
  /** Leaves the machine unhealthy (a service stops). */
  breaks?: boolean;
}

/** What a snapshot or backup of a guest restores. */
/** A repeating log line: every N minutes, or N times spread over the window. "{n}" becomes a counter. */
export interface FakeLogTemplate {
  source: string;
  level: 'critical' | 'error' | 'warning';
  text: string;
  everyMinutes?: number;
  count?: number;
}

export interface FakeHostImage {
  updates: PendingUpdate[];
  broken: boolean;
  rebootRequired: boolean;
  installed?: Record<string, string>;
  files?: string[];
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
  /** False: the QEMU guest agent is not enabled (item 20). Default true. */
  agent?: boolean;
  snapshots?: Array<{ name: string; description: string; image: FakeHostImage }>;
  /** Item 56: the SMBIOS UUID in its configuration (smbios1), which the app compares with its own machine's. */
  uuid?: string;
  /** Set: deleting a snapshot fails with this message (Proxmox's "VM is locked", item 29). */
  deleteFails?: string;
  /** Set: taking a snapshot fails with this message (item 63: a locked VM, as made on the lab with `qm set --lock`). */
  createFails?: string;
  /** Set: a snapshot rollback or a restore fails with this message (item 29). */
  rollbackFails?: string;
  /** Set: the rollback succeeds, but the guest's host never answers again afterwards. */
  downAfterRollback?: boolean;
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
  /** Item 56: rollbacks the app asked for its own VM (rollback and start; the app itself is inside it). */
  readonly selfRollbacks: Array<{ vmid: number; name: string }> = [];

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
        packageLocked: false,
        missingGuestPrivileges: [],
        helperVersion: kind === 'windows' ? FAKE_HELPER_VERSION : null,
        helperInstallFails: null,
        logs: [],
        scripts: {},
        installed: {},
        installedInfo: {},
        installedError: null,
        available: kind === 'windows'
          ? { 'Notepad++.Notepad++': '8.8.7', '7zip.7zip': '25.01', 'Mozilla.Firefox': '145.0.1' }
          : { tree: '2.2.1-1', sl: '5.02-1+b1', htop: '3.4.1-5' },
        files: [],
        winget: kind === 'windows' ? { path: 'C:\\Program Files\\WindowsApps\\Microsoft.DesktopAppInstaller_1.26.430.0_x64__8wekyb3d8bbwe\\winget.exe', version: 'v1.26.430' } : null,
        zipExitCode: 0,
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
  /** Free space on every fake storage, in GiB (item 20). */
  storageFreeGiB = 180;
  readonly backups = new Map<string, FakeHostImage>();

  /** The host that runs in a guest (guest names equal host names in the fake world). */
  hostForGuest(vmid: number): FakeHost | null {
    const g = this.cluster.guests.find((x) => x.vmid === vmid);
    return g ? this.hosts.get(g.name) ?? null : null;
  }

  imageOf(h: FakeHost): FakeHostImage {
    return { updates: h.updates.map((u) => ({ ...u })), broken: h.broken, rebootRequired: h.rebootRequired, installed: { ...h.installed }, files: [...h.files] };
  }

  restore(h: FakeHost, img: FakeHostImage) {
    h.updates = img.updates.map((u) => ({ ...u }));
    h.broken = img.broken;
    h.rebootRequired = img.rebootRequired;
    if (img.installed) h.installed = { ...img.installed };
    if (img.files) h.files = [...img.files];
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
  // Item 13: what the demo machines write to their logs on a normal day.
  world.host('docker01').logs = [
    { source: 'smartd.service', level: 'warning', text: 'Device: /dev/sda [SAT], 8 Currently unreadable (pending) sectors', everyMinutes: 30 },
    { source: 'kernel', level: 'error', text: 'EXT4-fs warning (device sda1): ext4_end_bio:343: I/O error 10 writing to inode {n} starting block {n}', count: 3 },
    { source: 'ssh.service', level: 'warning', text: 'error: kex_exchange_identification: Connection closed by remote host from 192.168.1.{n} port {n}', count: 14 },
    { source: 'container/nginx-proxy', level: 'error', text: '[error] 29#29: *{n} upstream timed out (110: Connection timed out) while reading response header from upstream, client: 192.168.1.44, server: ha.home.lan', count: 25 },
    { source: 'container/homeassistant', level: 'warning', text: 'WARNING (MainThread) [homeassistant.components.zha] Device 0x{n} did not respond to a poll', everyMinutes: 60 },
  ];
  world.host('dc01').logs = [
    { source: 'System/Microsoft-Windows-Time-Service', level: 'warning', text: '[36] The time service has not synchronized the system time for 86400 seconds because none of the time service providers provided a usable time stamp.', everyMinutes: 240 },
    { source: 'System/Microsoft-Windows-GroupPolicy', level: 'error', text: '[1129] The processing of Group Policy failed because of lack of network connectivity to a domain controller.', count: 2 },
    { source: 'Microsoft-Windows-Windows Defender/Operational/Microsoft-Windows-Windows Defender', level: 'warning', text: '[5007] Microsoft Defender Antivirus Configuration has changed.', count: 1 },
  ];
  world.host('pve').logs = [
    { source: 'pvestatd.service', level: 'warning', text: "storage 'nas-backup' is not online", everyMinutes: 10 },
    { source: 'pve-task/vzdump', level: 'error', text: 'vzdump 103 on pve by root@pam failed: job errors', count: 1 },
  ];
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

/**
 * Development only (not used by tests): a lab VM whose next update breaks its
 * health check, so the demo homelab can show a real rollback story, and paced
 * installs so a screen recording of a fake job shows it working (item 21).
 */
export function seedDemoTrouble(world: FakeWorld) {
  world.cluster.guests.push({ vmid: 105, name: 'web-lab', node: 'pve', type: 'qemu', status: 'running', ips: ['192.168.1.40'], ostype: 'l26', onboot: true });
  const lab = world.host('web-lab', 'linux');
  lab.facts = { hostname: 'web-lab' };
  const pkg = (name: string, from: string, to: string, security = false): PendingUpdate => ({ name, currentVersion: from, newVersion: to, security, severity: null });
  lab.updates = [
    pkg('nginx', '1.26.3-3', '1.26.3-3+deb13u1', true),
    pkg('libssl3t64', '3.5.1-1', '3.5.4-1~deb13u1', true),
    pkg('openssl', '3.5.1-1', '3.5.4-1~deb13u1', true),
    pkg('libnginx-mod-http-geoip', '1.26.3-3', '1.26.3-3+deb13u1'),
  ];
  lab.healthFailsAfterApply = true;
  lab.applyStepMs = 4000;
  world.host('docker01').applyStepMs = 4000;
}
