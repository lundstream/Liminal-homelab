// Item 44 (D-206): the pretend home of the demo. One Proxmox node, Linux and Windows guests, an
// LXC container, a Docker host with a few containers, each scripted like the test fakes. Nothing
// here is real: every address starts with "fake:" and the demo has no real provider at all.
import type { PendingUpdate } from '../types';
import type { FakeWorld } from './world';

const digest = (s: string) => 'sha256:' + Buffer.from(s).toString('hex').padEnd(64, '0').slice(0, 64);
const pkg = (name: string, from: string, to: string, security = false): PendingUpdate => ({ name, currentVersion: from, newVersion: to, security, severity: null });

/** The machines the demo adds as targets, by kind: name and the fake host behind `fake:<name>`. */
export const DEMO_TARGETS: Array<{ name: string; kind: 'proxmox' | 'linux' | 'windows' | 'docker' }> = [
  { name: 'pve', kind: 'proxmox' },
  { name: 'docker01', kind: 'linux' },
  { name: 'docker01', kind: 'docker' },
  { name: 'files01', kind: 'linux' },
  { name: 'git01', kind: 'linux' },
  { name: 'web-lab', kind: 'linux' },
  { name: 'dns01', kind: 'linux' },
  { name: 'dc01', kind: 'windows' },
  { name: 'app01', kind: 'windows' },
];

export function seedDemoHome(world: FakeWorld) {
  world.cluster.name = null;
  world.cluster.nodes = [{ name: 'pve', ip: '10.20.0.10', status: 'online' }];
  world.cluster.guests = [
    { vmid: 100, name: 'pbs', node: 'pve', type: 'qemu', status: 'running', ips: ['10.20.0.11'], ostype: 'l26', onboot: true },
    { vmid: 101, name: 'docker01', node: 'pve', type: 'qemu', status: 'running', ips: ['10.20.0.20'], ostype: 'l26', onboot: true },
    { vmid: 102, name: 'dc01', node: 'pve', type: 'qemu', status: 'running', ips: ['10.20.0.5'], ostype: 'win11', onboot: true },
    { vmid: 103, name: 'app01', node: 'pve', type: 'qemu', status: 'running', ips: ['10.20.0.30'], ostype: 'win11', onboot: true },
    { vmid: 104, name: 'liminal', node: 'pve', type: 'qemu', status: 'running', ips: ['10.20.0.50'], ostype: 'l26', onboot: true },
    { vmid: 105, name: 'web-lab', node: 'pve', type: 'qemu', status: 'running', ips: ['10.20.0.40'], ostype: 'l26', onboot: true },
    { vmid: 106, name: 'files01', node: 'pve', type: 'qemu', status: 'running', ips: ['10.20.0.21'], ostype: 'l26', onboot: true },
    { vmid: 107, name: 'git01', node: 'pve', type: 'qemu', status: 'running', ips: ['10.20.0.22'], ostype: 'l26', onboot: true },
    { vmid: 108, name: 'dns01', node: 'pve', type: 'lxc', status: 'running', ips: ['10.20.0.53'], ostype: 'debian', onboot: true },
    { vmid: 900, name: 'debian-template', node: 'pve', type: 'qemu', status: 'stopped', ips: [], ostype: 'l26', template: true },
  ];

  const pve = world.host('pve', 'proxmox');
  pve.updates = [pkg('proxmox-kernel-6.17.2-1-pve-signed', '', '6.17.2-1', true), pkg('pve-manager', '9.1.2', '9.1.4')];
  pve.proxmox = { pveVersion: '9.1.2', runningKernel: '6.17.1-1-pve', newestKernel: '6.17.1-1-pve', rootFsType: 'ext4', rootSource: '/dev/mapper/pve-root' };

  for (const name of ['docker01', 'files01', 'git01', 'web-lab', 'dns01']) {
    world.host(name, 'linux').facts = { hostname: name };
  }
  world.host('dc01', 'windows').facts = { hostname: 'DC01', domainController: true };
  world.host('app01', 'windows').facts = { hostname: 'APP01' };

  // The first updates, seen when the machines were added (the history starts from here).
  world.host('files01').updates = [
    pkg('linux-image-amd64', '6.12.41-1', '6.12.57-1', true),
    pkg('libc6', '2.41-12', '2.41-12+deb13u1', true),
    pkg('openssh-server', '1:10.0p1-7', '1:10.0p1-7+deb13u1', true),
    pkg('samba', '2:4.22.4+dfsg-1', '2:4.22.6+dfsg-0+deb13u1', true),
    pkg('tzdata', '2025b-4', '2025b-4+deb13u1'),
  ];
  world.host('files01').rebootAfterApply = true;
  world.host('docker01').updates = [
    pkg('openssh-server', '1:10.0p1-7', '1:10.0p1-7+deb13u1', true),
    pkg('libc6', '2.41-12', '2.41-12+deb13u1', true),
    pkg('docker-ce', '5:29.9.1-1~debian.13~trixie', '5:29.9.2-1~debian.13~trixie'),
  ];
  world.host('git01').updates = [
    pkg('git', '1:2.47.2-0.2', '1:2.47.3-0+deb13u1', true),
    pkg('libpcre2-8-0', '10.45-1', '10.46-1~deb13u1'),
    pkg('nginx', '1.26.3-3', '1:1.26.3-3+deb13u1', true),
  ];
  // git01's update stops its web front: the history's rollback, and still so if offered again.
  world.host('git01').healthFailsAfterApply = true;
  world.host('git01').brokenService = 'forgejo.service';
  world.host('dns01').updates = [
    pkg('unbound', '1.22.0-2', '1.22.0-2+deb13u1', true),
    pkg('libssl3t64', '3.5.1-1', '3.5.4-1~deb13u1', true),
  ];
  world.host('dc01').updates = [
    { name: 'KB5070773', currentVersion: null, newVersion: 'KB5070773', security: true, severity: 'Critical', advisories: ['KB5070773'], cves: [], title: '2026-10 Cumulative Update for Microsoft server operating system version 24H2 (KB5070773)' },
  ];
  world.host('dc01').rebootAfterApply = true;
  world.host('app01').updates = [
    { name: 'KB5070773', currentVersion: null, newVersion: 'KB5070773', security: true, severity: 'Critical', advisories: ['KB5070773'], cves: [], title: '2026-10 Cumulative Update for Microsoft server operating system version 24H2 (KB5070773)' },
    { name: 'KB5070851', currentVersion: null, newVersion: 'KB5070851', security: true, severity: 'Important', advisories: ['KB5070851'], cves: [], title: '2026-10 Security Update for .NET Framework 4.8.1 for Microsoft server operating system version 24H2 (KB5070851)' },
  ];

  // web-lab is the one a visitor can break: its update stops nginx, and the job rolls it back.
  const lab = world.host('web-lab');
  lab.updates = [
    pkg('nginx', '1.26.3-3', '1.26.3-3+deb13u1', true),
    pkg('libssl3t64', '3.5.1-1', '3.5.4-1~deb13u1', true),
    pkg('openssl', '3.5.1-1', '3.5.4-1~deb13u1', true),
    pkg('libnginx-mod-http-geoip', '1.26.3-3', '1.26.3-3+deb13u1'),
  ];
  lab.healthFailsAfterApply = true;

  const now = Date.now();
  const days = (n: number) => new Date(now - n * 86400_000).toISOString();
  world.host('docker01', 'docker').containers = [
    { name: 'portainer', image: 'portainer/portainer-ce:2.33.4', imageId: digest('portainer-img'), digest: digest('portainer-2.33.4'), state: 'running', created: days(40), imageCreated: days(60) },
    { name: 'nginx-proxy', image: 'nginx:1.29', imageId: digest('nginx-img'), digest: digest('nginx-1.29-a'), state: 'running', created: days(30), imageCreated: days(35), compose: { project: 'proxy', service: 'nginx', workingDir: '/opt/proxy', configFiles: ['/opt/proxy/compose.yaml'] } },
    { name: 'homeassistant', image: 'ghcr.io/home-assistant/home-assistant:stable', imageId: digest('ha-img'), digest: digest('ha-stable-a'), state: 'running', created: days(12), imageCreated: days(14), compose: { project: 'ha', service: 'homeassistant', workingDir: '/opt/ha', configFiles: ['/opt/ha/compose.yaml'] } },
    { name: 'uptime-kuma', image: 'louislam/uptime-kuma:2', imageId: digest('kuma-img'), digest: digest('kuma-2-a'), state: 'running', created: days(90), imageCreated: days(120) },
    { name: 'mosquitto', image: 'eclipse-mosquitto:2.0', imageId: digest('mqtt-img'), digest: digest('mqtt-2.0-a'), state: 'exited', created: days(200), imageCreated: days(210) },
  ];
  // A newer image published upstream for nginx-proxy (updated in the history).
  world.registry.set('nginx:1.29', digest('nginx-1.29-b'));
  seedDemoInstalled(world);
}

// ---------------------------------------------------------------------------
// Item 49: what is installed on the pretend machines, and what changes outside the app in the story.
// ---------------------------------------------------------------------------

/** A Debian 13 server's usual packages (a real one has about 400 to 1500; the demo keeps the familiar ones). */
const DEBIAN_BASE: Record<string, string> = {
  adduser: '3.152', apt: '3.0.4', 'apt-utils': '3.0.4', 'base-files': '13.8+deb13u7', 'base-passwd': '3.6.7', bash: '5.2.37-2+b10',
  bsdutils: '1:2.41.5-0+deb13u1', 'ca-certificates': '20250419', coreutils: '9.7-3', cron: '3.0pl1-197', curl: '8.14.1-2', dash: '0.5.12-12',
  dbus: '1.16.2-2', debconf: '1.5.91', debianutils: '5.23.2', diffutils: '1:3.10-4', dpkg: '1.22.22', e2fsprogs: '1.47.2-3+b3',
  findutils: '4.10.0-3', grep: '3.11-4', gzip: '1.13-1+deb13u1', hostname: '3.25', 'init-system-helpers': '1.69~deb13u1', iproute2: '6.15.0-1',
  less: '668-1', libc6: '2.41-12+deb13u1', 'libcurl4t64': '8.14.1-2', 'libpam-systemd': '257.9-1~deb13u1', 'libssl3t64': '3.5.4-1~deb13u1',
  'libsystemd0': '257.9-1~deb13u1', 'linux-image-amd64': '6.12.57-1', login: '1:4.16.0-2+really2.41-2', logrotate: '3.22.0-1', mount: '2.41.5-0+deb13u1',
  nftables: '1.1.3-1', 'openssh-client': '1:10.0p1-7+deb13u1', 'openssh-server': '1:10.0p1-7+deb13u1', openssl: '3.5.4-1~deb13u1', passwd: '1:4.17.4-2',
  'perl-base': '5.40.1-6', procps: '2:4.0.4-9', 'qemu-guest-agent': '1:10.0.6+ds-0+deb13u2', sed: '4.9-2', sudo: '1.9.16p2-3', systemd: '257.9-1~deb13u1',
  'systemd-sysv': '257.9-1~deb13u1', tar: '1.35+dfsg-3.1', tzdata: '2025b-4+deb13u1', 'unattended-upgrades': '2.12', 'util-linux': '2.41.5-0+deb13u1',
  'vim-tiny': '2:9.1.1230-2', zlib1g: '1:1.3.dfsg+really1.3.1-1+b1',
};
const ALL_ARCH = ['adduser', 'base-passwd', 'ca-certificates', 'debconf', 'init-system-helpers', 'tzdata', 'unattended-upgrades'];
const SOURCES: Record<string, string> = {
  bsdutils: 'util-linux', mount: 'util-linux', libc6: 'glibc', 'libcurl4t64': 'curl', 'libssl3t64': 'openssl', 'libsystemd0': 'systemd', 'libpam-systemd': 'systemd',
  'systemd-sysv': 'systemd', login: 'shadow', passwd: 'shadow', 'openssh-client': 'openssh', 'openssh-server': 'openssh', 'linux-image-amd64': 'linux-signed-amd64',
  'perl-base': 'perl', 'qemu-guest-agent': 'qemu', 'apt-utils': 'apt', 'samba-common-bin': 'samba', smbclient: 'samba', 'libnginx-mod-http-geoip': 'nginx',
  'docker-ce-cli': 'docker-ce', 'postgresql-17': 'postgresql-17', 'bind9-dnsutils': 'bind9', 'python3-certbot-nginx': 'python-certbot-nginx',
};

/** Gives a Debian machine the base list and its own packages; a pending update's current version wins over the list. */
function debian(world: FakeWorld, name: string, own: Record<string, string>) {
  const h = world.host(name);
  const pending = new Set(h.updates.map((u) => u.name));
  h.installed = Object.fromEntries(Object.entries({ ...DEBIAN_BASE, ...own }).filter(([n]) => !pending.has(n)));
  // Also for the packages that wait for an update: a patch puts them into `installed`.
  for (const n of [...Object.keys(h.installed), ...pending]) h.installedInfo[n] = { arch: ALL_ARCH.includes(n) ? 'all' : 'amd64', source: SOURCES[n] ?? null };
}

/** A Windows machine's uninstall entries: name, version, publisher, registry view, install date. */
function windows(world: FakeWorld, name: string, entries: Array<[string, string, string, 'x64' | 'x86', string]>) {
  const h = world.host(name, 'windows');
  for (const [n, version, publisher, arch, on] of entries) {
    h.installed[n] = version;
    h.installedInfo[n] = { publisher, arch, installedOn: on };
  }
}

export function seedDemoInstalled(world: FakeWorld) {
  debian(world, 'pve', {
    'proxmox-ve': '9.1.0', 'pve-qemu-kvm': '10.1.2-1', 'qemu-server': '9.1.2', 'lxc-pve': '6.0.5-3', 'zfsutils-linux': '2.3.4-pve1', corosync: '3.1.9-pve2',
    'proxmox-kernel-6.17.1-1-pve-signed': '6.17.1-1', 'proxmox-backup-client': '4.0.19-1', 'libpve-common-perl': '9.0.13',
  });
  debian(world, 'docker01', {
    'docker-ce-cli': '5:29.9.1-1~debian.13~trixie', 'containerd.io': '2.1.5-1~debian.13~trixie', 'docker-compose-plugin': '2.40.3-1~debian.13~trixie',
    'docker-buildx-plugin': '0.29.1-1~debian.13~trixie', 'libc6': '2.41-12', 'openssh-server': '1:10.0p1-7',
  });
  debian(world, 'files01', {
    'samba-common-bin': '2:4.22.4+dfsg-1', smbclient: '2:4.22.4+dfsg-1', 'nfs-kernel-server': '1:2.8.3-1', smartmontools: '7.4-3', 'openssh-server': '1:10.0p1-7',
  });
  debian(world, 'git01', { 'postgresql-17': '17.6-0+deb13u1', 'git-lfs': '3.6.1-1+b3' });
  debian(world, 'web-lab', { certbot: '4.0.0-2', 'python3-certbot-nginx': '4.0.0-2' });
  debian(world, 'dns01', { 'bind9-dnsutils': '1:9.20.15-1~deb13u1' });
  const shared: Array<[string, string, string, 'x64' | 'x86', string]> = [
    ['Microsoft Edge', '142.0.3595.94', 'Microsoft Corporation', 'x86', '2025-11-21'],
    ['Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.44.35211', '14.44.35211.0', 'Microsoft Corporation', 'x86', '2025-10-02'],
    ['Microsoft Update Health Tools', '5.72.0.0', 'Microsoft Corporation', 'x64', '2025-10-02'],
    ['QEMU guest agent', '109.0.0', 'RedHat', 'x64', '2025-10-02'],
    ['Virtio-win-driver-installer', '0.1.271', 'Red Hat, Inc.', 'x64', '2025-10-02'],
  ];
  windows(world, 'dc01', [...shared, ['7-Zip 24.09 (x64)', '24.09', 'Igor Pavlov', 'x64', '2025-03-14']]);
  windows(world, 'app01', [
    ...shared,
    ['7-Zip 25.01 (x64)', '25.01', 'Igor Pavlov', 'x64', '2025-11-12'],
    ['Mozilla Firefox (x64 en-US)', '144.0.2', 'Mozilla', 'x64', '2025-10-30'],
    ['Mozilla Maintenance Service', '144.0.2', 'Mozilla', 'x64', '2025-10-30'],
    ['Notepad++ (64-bit x64)', '8.8.6', 'Notepad++ Team', 'x64', '2025-10-15'],
    ['PowerShell 7-x64', '7.5.4.0', 'Microsoft Corporation', 'x64', '2025-10-24'],
    ['Microsoft ODBC Driver 18 for SQL Server', '18.5.1.1', 'Microsoft Corporation', 'x64', '2025-09-08'],
  ]);
}

/** Day -9 of the story: someone installed htop on files01 by hand. */
export function demoHandInstall(world: FakeWorld) {
  world.host('files01').installed.htop = '3.4.1-5';
  world.host('files01').installedInfo.htop = { arch: 'amd64' };
}

/** A quarter of an hour ago: Edge updated itself on dc01, as it does without being asked. */
export function demoSelfUpdates(world: FakeWorld) {
  world.host('dc01').installed['Microsoft Edge'] = '142.0.3595.110';
}

/** Later in the story: what appeared after the history's jobs (day -1). */
export function demoNewUpdates(world: FakeWorld) {
  world.host('docker01').updates = [
    pkg('curl', '8.14.1-2', '8.14.1-2+deb13u2', true),
    pkg('libcurl4t64', '8.14.1-2', '8.14.1-2+deb13u2', true),
  ];
  world.host('dc01').updates = [
    { name: 'KB5072033', currentVersion: null, newVersion: 'KB5072033', security: true, severity: 'Critical', advisories: ['KB5072033'], cves: [], title: '2026-11 Cumulative Update for Microsoft server operating system version 24H2 (KB5072033)' },
  ];
  world.registry.set('ghcr.io/home-assistant/home-assistant:stable', digest('ha-stable-b'));
  // Item 49: outside the app the same day: Firefox updated itself on app01, tcpdump installed by hand on dns01.
  world.host('app01').installed['Mozilla Firefox (x64 en-US)'] = '145.0.1';
  world.host('app01').installed['Mozilla Maintenance Service'] = '145.0.1';
  world.host('dns01').installed.tcpdump = '4.99.5-2';
  world.host('dns01').installedInfo.tcpdump = { arch: 'amd64' };
}

/** While a visitor watches: one line per package and a pause, as a real run prints them. */
export function demoPacing(world: FakeWorld, stepMs: number) {
  for (const h of world.hosts.values()) h.applyStepMs = stepMs;
}
