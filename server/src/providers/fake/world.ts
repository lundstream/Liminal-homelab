// An in-memory homelab for tests and UI development. Every real provider has a
// fake twin here; behaviour is scripted per host (unreachable, bad auth, failing
// health check after an update, storage without snapshots, ...).
import type { TargetKind } from '../types';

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
      };
      this.hosts.set(name, h);
    }
    return h;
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
  docker.containers = [
    { name: 'portainer', image: 'portainer/portainer-ce:2.21.4', imageId: digest('portainer-img'), digest: digest('portainer-2.21.4'), state: 'running', created: days(40), imageCreated: days(60) },
    { name: 'nginx-proxy', image: 'nginx:1.27', imageId: digest('nginx-img'), digest: digest('nginx-1.27-a'), state: 'running', created: days(30), imageCreated: days(35), compose: { project: 'proxy', service: 'nginx', workingDir: '/opt/proxy', configFiles: ['/opt/proxy/compose.yaml'] } },
    { name: 'homeassistant', image: 'ghcr.io/home-assistant/home-assistant:stable', imageId: digest('ha-img'), digest: digest('ha-stable-a'), state: 'running', created: days(12), imageCreated: days(14), compose: { project: 'ha', service: 'homeassistant', workingDir: '/opt/ha', configFiles: ['/opt/ha/compose.yaml'] } },
    { name: 'uptime-kuma', image: 'louislam/uptime-kuma:1', imageId: digest('kuma-img'), digest: digest('kuma-1-a'), state: 'running', created: days(90), imageCreated: days(120) },
  ];
}
