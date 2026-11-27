// Proxmox VE nodes: REST API with an API token for inventory, snapshots, backups
// and guest power; SSH to the node for package upgrades and host checks.
import type {
  Access, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveryResult,
  HealthCheckDef, HealthResult, HypervisorOps, JobIO, ProbeResult, Provider, ReadinessOptions, SafetyNet, StateOptions, TargetState,
} from './types';
import { proxmoxOps } from './proxmox-ops';
import { selfAction } from './self-guest';
import { guestReadiness } from './readiness';
import { NotImplementedYet } from './types';
import { bound, collectLinuxLogs, collectProxmoxTaskFailures } from './logs';
import { failedTest, finishTest, knownTls, openSsh, parseKv, withSsh } from './common';
import { linuxStateScript } from './linux-state';
import { buildProxmoxState } from './proxmox-state';
import { ProxmoxApi } from '../transport/proxmox-api';
import { discoverProxmox } from './proxmox-inventory';

/** Privileges the Liminal role needs at "/" (docs/least-privilege.md). */
export const REQUIRED_PRIVILEGES = [
  'Sys.Audit',
  'VM.Audit',
  'VM.Snapshot',
  'VM.Snapshot.Rollback',
  'VM.Backup',
  'VM.PowerMgmt',
  'Datastore.Audit',
  'Datastore.AllocateSpace',
];
/**
 * Proxmox VE 8 and later: restoring a backup over a guest checks SDN.Use on each bridge it uses
 * (item 29: found on the lab, where the guide's role could take the backup but not restore it).
 */
export const REQUIRED_PRIVILEGES_PVE8 = ['SDN.Use'];
/** Useful but not required: guest agent IP lookup and cluster migration. */
export const OPTIONAL_PRIVILEGES_PVE9 = ['VM.GuestAgent.Audit', 'VM.Migrate'];
export const OPTIONAL_PRIVILEGES_PVE8 = ['VM.Monitor', 'VM.Migrate'];
const OPTIONAL_PURPOSE: Record<string, string> = {
  'VM.GuestAgent.Audit': 'guest IP addresses from the QEMU guest agent, used to link targets to their VMs',
  'VM.Monitor': 'guest IP addresses from the QEMU guest agent, used to link targets to their VMs',
  'VM.Migrate': 'moving guests between the nodes of a cluster; not used on a single node',
};

/**
 * The warning line for missing optional privileges, each named with what it is for. Found on
 * the lab host: with the guide's role only VM.Migrate is missing, and the old line said "guest
 * IP lookup or migration will be limited", although IP lookup was fully allowed (D-154).
 */
export function optionalPrivilegesLine(missing: string[]): CheckLine | null {
  if (!missing.length) return null;
  return { name: 'Optional privileges', ok: false, warning: true, detail: `Missing ${missing.map((p) => `${p} (${OPTIONAL_PURPOSE[p] ?? 'optional'})`).join('; ')}` };
}

export function apiFor(a: Access, host = a.target.address): ProxmoxApi {
  if (a.credential.kind !== 'proxmox_token') throw new Error('A Proxmox target needs an API token credential');
  const port = a.target.settings.apiPort ?? 8006;
  return new ProxmoxApi({
    host,
    port,
    tokenId: a.credential.tokenId,
    tokenSecret: a.credential.secret,
    tlsFingerprint: knownTls(a.known, host, port),
  });
}

export class ProxmoxProvider implements Provider {
  readonly kind = 'proxmox' as const;

  async testConnection(a: Access): Promise<ConnectionTest> {
    const host = a.target.address;
    const apiPort = a.target.settings.apiPort ?? 8006;
    const checks: CheckLine[] = [];
    const facts: ConnectionTest['facts'] = {};
    const api = apiFor(a);
    try {
      const v = await api.get<{ version: string; release: string }>('/version');
      facts.pveVersion = v.version;
      const major = Number(v.version.split('.')[0]);
      checks.push({ name: 'API', ok: true, detail: `Proxmox VE ${v.version}, token accepted` });

      const perms = await api.get<Record<string, Record<string, number>>>('/access/permissions', { path: '/' });
      const root = perms['/'] ?? {};
      const missing = [...REQUIRED_PRIVILEGES, ...(major >= 8 ? REQUIRED_PRIVILEGES_PVE8 : [])].filter((p) => !root[p]);
      checks.push({
        name: 'Token privileges',
        ok: missing.length === 0,
        detail: missing.length ? `Missing on "/": ${missing.join(', ')}` : 'All required privileges present',
      });
      const optional = major >= 9 ? OPTIONAL_PRIVILEGES_PVE9 : OPTIONAL_PRIVILEGES_PVE8;
      const optLine = optionalPrivilegesLine(optional.filter((p) => !root[p]));
      if (optLine) checks.push(optLine);

      const nodes = await api.get<Array<{ node: string; status: string }>>('/nodes');
      facts.nodes = nodes.map((n) => n.node).join(', ');
      checks.push({ name: 'Nodes', ok: nodes.length > 0, detail: nodes.map((n) => `${n.node} (${n.status})`).join(', ') || 'none visible' });
    } catch (err) {
      return failedTest(err, host, apiPort, checks, facts);
    }

    if (!a.sshCredential) {
      checks.push({ name: 'SSH', ok: false, warning: true, detail: 'No SSH key set: inventory works, host patching does not' });
      return finishTest(checks, facts, 'Proxmox API reachable');
    }
    const sshPort = a.target.settings.sshPort ?? 22;
    let ssh;
    try {
      ssh = await openSsh(a);
    } catch (err) {
      return failedTest(err, host, sshPort, checks, facts);
    }
    try {
      const res = await ssh.exec('echo "uid=$(id -u)"; echo "pve=$(pveversion 2>/dev/null)"; if [ "$(id -u)" = 0 ]; then echo sudo=root; elif sudo -n true 2>/dev/null; then echo sudo=ok; else echo sudo=no; fi', { timeoutMs: 30_000 });
      const kv = parseKv(res.stdout);
      checks.push({ name: 'SSH', ok: true, detail: `Host key ${ssh.hostKey}; ${kv.pve || 'pveversion not found'}` });
      checks.push({
        name: 'Root on node',
        ok: kv.sudo === 'root' || kv.sudo === 'ok',
        detail: kv.sudo === 'root' ? 'Connected as root' : kv.sudo === 'ok' ? 'Passwordless sudo works' : 'Needs root or passwordless sudo for apt dist-upgrade',
      });
      return finishTest(checks, facts, 'Proxmox API and SSH reachable');
    } catch (err) {
      return failedTest(err, host, sshPort, checks, facts);
    } finally {
      ssh.close();
    }
  }

  async discover(a: Access): Promise<DiscoveryResult> {
    return { items: await discoverProxmox(apiFor(a)) };
  }

  async getState(a: Access, opts: StateOptions): Promise<TargetState> {
    if (!a.sshCredential) {
      throw new Error('No SSH key set for this Proxmox node: package and kernel state need SSH');
    }
    return withSsh(a, async (ssh) => {
      const res = await ssh.exec(linuxStateScript(opts.refreshPackageLists), { timeoutMs: 15 * 60_000, maxBytes: 8 * 1024 * 1024 });
      const now = new Date();
      const state = buildProxmoxState(res.stdout, now);
      if (opts.refreshPackageLists) state.refreshedAt = now.toISOString();
      return state;
    });
  }

  async collectLogs(a: Access, o: CollectLogsOptions): Promise<CollectedLogs> {
    // Failed tasks come from the API; the journal needs the node's SSH key.
    const tasks = await collectProxmoxTaskFailures(apiFor(a), o);
    if (!a.sshCredential) {
      const b = bound(tasks, o);
      return { lines: b.lines, truncated: b.truncated, facts: { journal: 'no SSH key set for this node', failedTasks: tasks.length } };
    }
    const node = await withSsh(a, (ssh) => collectLinuxLogs(ssh, o));
    const b = bound([...tasks, ...node.lines].sort((x, y) => (x.ts ?? '').localeCompare(y.ts ?? '')).reverse(), o);
    return { lines: b.lines.reverse(), truncated: b.truncated || node.truncated, facts: { ...node.facts, failedTasks: tasks.length } };
  }

  async prepareSafetyNet(_a: Access, _io: JobIO): Promise<SafetyNet> {
    throw new NotImplementedYet('Proxmox restore plan');
  }

  async applyUpdates(_a: Access, _io: JobIO): Promise<ApplyResult> {
    throw new NotImplementedYet('Proxmox host updates');
  }

  async healthCheck(_a: Access, _c: HealthCheckDef[], _io: JobIO): Promise<HealthResult> {
    throw new NotImplementedYet('Proxmox health check');
  }

  async rollback(_a: Access, _n: SafetyNet, _io: JobIO): Promise<void> {
    throw new NotImplementedYet('Proxmox restore');
  }

  async preflight(_a: Access, _io: JobIO): Promise<CheckLine[]> {
    throw new NotImplementedYet('Proxmox host preflight (item 10)');
  }

  /**
   * The owner's read-only preflight of a Proxmox target (item 20): the safety net of
   * every guest that is linked to a target. The connection test already checked the
   * API, the pinned TLS certificate and the privileges on "/"; this checks them on
   * the paths the snapshot, rollback, backup and restore actually use.
   */
  async readiness(a: Access, opts: ReadinessOptions): Promise<CheckLine[]> {
    const ops = this.hypervisorOps(a);
    const guests = opts.guests ?? [];
    if (!guests.length) {
      return [{
        name: 'Guests to patch', ok: true, warning: true, detail: 'No guest is linked to a Linux or Windows target yet, so there is no safety net to check',
        fix: 'Add each guest as a Linux or Windows target in Targets. It links to its VM by address or host name, or by hand: Edit > Runs in Proxmox guest.',
      }];
    }
    const lines: CheckLine[] = [];
    for (const g of guests) lines.push(...await guestReadiness(ops, g, { backupStorage: opts.backupStorage, allowBackup: true, prefix: `${g.name}: ` }));
    return lines;
  }

  async reboot(_a: Access, _io: JobIO): Promise<void> {
    throw new NotImplementedYet('Proxmox host reboot (item 10)');
  }

  async probe(a: Access): Promise<ProbeResult> {
    try {
      const st = await apiFor(a).get<Array<{ node: string; uptime?: number; status: string }>>('/nodes');
      return { up: st.some((n) => n.status === 'online'), uptimeSeconds: st[0]?.uptime ?? null };
    } catch (err) {
      return { up: false, uptimeSeconds: null, error: (err as Error).message };
    }
  }

  /** Snapshot, backup and power operations on this node's guests. */
  hypervisorOps(a: Access): HypervisorOps {
    return proxmoxOps(apiFor(a));
  }

  /** Item 56: the app's own VM (self.find, self.check, self.snapshot, self.note, self.rollback); never another VM. */
  async maintenance(a: Access, action: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (!action.startsWith('self.')) throw new Error(`Proxmox nodes have no "${action}" action`);
    return selfAction(this.hypervisorOps(a), action, args);
  }
}
