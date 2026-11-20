// Proxmox discovery: nodes and guests (VMs and LXC) through the API, with the IP
// addresses needed to match a guest to its SSH or Docker target.
import net from 'node:net';
import type { ProxmoxApi } from '../transport/proxmox-api';
import type { DiscoveredItem } from './types';
import { Semaphore } from '../lib/semaphore';

interface ClusterResource {
  id: string;
  type: string;
  node: string;
  vmid?: number;
  name?: string;
  status: string;
  template?: number;
  tags?: string;
  maxmem?: number;
  maxdisk?: number;
  uptime?: number;
}

interface ClusterStatusEntry {
  type: 'cluster' | 'node';
  name: string;
  ip?: string;
  online?: number;
  nodes?: number;
  quorate?: number;
}

interface AgentInterface {
  name: string;
  'ip-addresses'?: Array<{ 'ip-address': string; 'ip-address-type': string }>;
}

/** IPv4/IPv6 addresses from "ip=192.168.1.20/24" style config values (net0, ipconfig0). */
export function ipsFromConfig(config: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(config)) {
    if (!/^(net|ipconfig)\d+$/.test(k) || typeof v !== 'string') continue;
    for (const m of v.matchAll(/(?:^|,)ip6?=([^,]+)/g)) {
      const addr = m[1].split('/')[0];
      if (net.isIP(addr)) out.push(addr);
    }
  }
  return out;
}

export function usableIp(ip: string): boolean {
  if (!net.isIP(ip)) return false;
  if (ip.startsWith('127.') || ip === '::1') return false;
  if (ip.toLowerCase().startsWith('fe80')) return false;
  if (ip.startsWith('169.254.')) return false;
  return true;
}

async function guestIps(api: ProxmoxApi, r: ClusterResource, config: Record<string, unknown>): Promise<{ ips: string[]; source: string }> {
  const fromConfig = ipsFromConfig(config);
  if (r.status !== 'running') return { ips: fromConfig, source: fromConfig.length ? 'config' : 'none' };
  const node = encodeURIComponent(r.node);
  try {
    if (r.type === 'lxc') {
      const ifs = await api.get<Array<{ name: string; inet?: string; inet6?: string }>>(`/nodes/${node}/lxc/${r.vmid}/interfaces`);
      const ips = ifs.flatMap((i) => [i.inet, i.inet6]).filter(Boolean).map((a) => String(a).split('/')[0]).filter(usableIp);
      return { ips: [...new Set([...ips, ...fromConfig])], source: 'interfaces' };
    }
    const agentEnabled = /^(1|enabled=1)/.test(String(config.agent ?? ''));
    if (!agentEnabled) return { ips: fromConfig, source: fromConfig.length ? 'config' : 'none' };
    const res = await api.get<{ result: AgentInterface[] }>(`/nodes/${node}/qemu/${r.vmid}/agent/network-get-interfaces`);
    const ips = (res.result ?? []).flatMap((i) => (i['ip-addresses'] ?? []).map((a) => a['ip-address'])).filter(usableIp);
    return { ips: [...new Set([...ips, ...fromConfig])], source: 'guest-agent' };
  } catch {
    // Guest agent not running, or the token lacks VM.GuestAgent.Audit: fall back to config.
    return { ips: fromConfig, source: fromConfig.length ? 'config' : 'none' };
  }
}

export async function discoverProxmox(api: ProxmoxApi): Promise<DiscoveredItem[]> {
  const [resources, status, nodes] = await Promise.all([
    api.get<ClusterResource[]>('/cluster/resources', { type: 'vm' }),
    api.get<ClusterStatusEntry[]>('/cluster/status').catch(() => [] as ClusterStatusEntry[]),
    api.get<Array<{ node: string; status: string; uptime?: number; maxmem?: number; maxcpu?: number }>>('/nodes'),
  ]);
  const cluster = status.find((s) => s.type === 'cluster');
  const nodeIp = new Map(status.filter((s) => s.type === 'node').map((s) => [s.name, s.ip ?? null]));

  const items: DiscoveredItem[] = nodes.map((n) => ({
    kind: 'node',
    externalId: n.node,
    name: n.node,
    data: {
      status: n.status,
      ip: nodeIp.get(n.node) ?? null,
      uptime: n.uptime ?? null,
      maxmem: n.maxmem ?? null,
      maxcpu: n.maxcpu ?? null,
      cluster: cluster ? { name: cluster.name, nodes: cluster.nodes ?? null, quorate: cluster.quorate ?? null } : null,
    },
  }));

  const slots = new Semaphore(4);
  const guests = await Promise.all(
    resources
      .filter((r) => (r.type === 'qemu' || r.type === 'lxc') && r.vmid !== undefined)
      .map((r) => slots.run(async (): Promise<DiscoveredItem> => {
        const node = encodeURIComponent(r.node);
        const config = await api.get<Record<string, unknown>>(`/nodes/${node}/${r.type}/${r.vmid}/config`).catch(() => ({} as Record<string, unknown>));
        const { ips, source } = await guestIps(api, r, config);
        return {
          kind: r.type === 'qemu' ? 'vm' : 'lxc',
          externalId: String(r.vmid),
          name: r.name ?? String(config.hostname ?? `${r.type}-${r.vmid}`),
          parentExternalId: r.node,
          data: {
            vmid: r.vmid,
            type: r.type,
            node: r.node,
            status: r.status,
            template: r.template === 1,
            tags: r.tags ? r.tags.split(/[;,\s]+/).filter(Boolean) : [],
            ostype: config.ostype ?? null,
            hostname: config.hostname ?? null,
            onboot: config.onboot === 1 || config.onboot === '1',
            agent: /^(1|enabled=1)/.test(String(config.agent ?? '')),
            ips,
            ipSource: source,
          },
        };
      })),
  );
  return [...items, ...guests];
}
