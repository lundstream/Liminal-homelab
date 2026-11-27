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
}

/** While a visitor watches: one line per package and a pause, as a real run prints them. */
export function demoPacing(world: FakeWorld, stepMs: number) {
  for (const h of world.hosts.values()) h.applyStepMs = stepMs;
}
