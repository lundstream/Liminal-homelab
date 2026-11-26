// Linux guests (VMs and LXC) over SSH with a key.
import type {
  Access, ActionInspection, ActionResult, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveryResult, TargetAction,
  HealthCheckDef, HealthResult, JobIO, ProbeResult, Provider, ReadinessOptions, SafetyNet, StateOptions, TargetState,
} from './types';
import { guestNetPreflight, guestRollback, guestSafetyNet } from './guest-safety';
import { LINUX_READINESS_SCRIPT, linuxReadinessLines, safetyNetReadiness } from './readiness';
import { shq } from '../transport/ssh';
import { linuxApply, linuxHealth, linuxPreflight, linuxProbe, linuxReboot } from './linux-patch';
import { collectLinuxLogs } from './logs';
import { linuxInspectAction, linuxRunAction } from './linux-action';
import { failedTest, finishTest, openSsh, parseKv, defaultSshTarget, withSsh } from './common';
import { buildLinuxState, linuxStateScript } from './linux-state';

export const LINUX_PROBE = `
set +e
echo "uid=$(id -u)"
echo "user=$(id -un)"
echo "kernel=$(uname -r)"
echo "arch=$(uname -m)"
echo "hostname=$(hostname)"
if [ -r /etc/os-release ]; then . /etc/os-release; echo "os=$PRETTY_NAME"; echo "os_id=$ID"; echo "os_version=$VERSION_ID"; fi
if command -v apt-get >/dev/null 2>&1; then echo pm=apt; elif command -v dnf >/dev/null 2>&1; then echo pm=dnf; else echo pm=none; fi
if [ "$(id -u)" = 0 ]; then echo sudo=root; elif sudo -n true 2>/dev/null; then echo sudo=ok; else echo sudo=no; fi
if [ -d /run/systemd/system ]; then echo systemd=yes; else echo systemd=no; fi
if command -v docker >/dev/null 2>&1; then echo docker=yes; else echo docker=no; fi
`;

export class LinuxProvider implements Provider {
  readonly kind = 'linux' as const;

  async testConnection(a: Access): Promise<ConnectionTest> {
    const { host, port } = defaultSshTarget(a);
    const checks: CheckLine[] = [];
    const facts: ConnectionTest['facts'] = {};
    let ssh;
    try {
      ssh = await openSsh(a);
    } catch (err) {
      return failedTest(err, host, port, checks, facts);
    }
    try {
      checks.push({ name: 'SSH', ok: true, detail: `Signed in as ${a.credential.kind === 'ssh_key' ? a.credential.username : '?'}; host key ${ssh.hostKey}` });
      const res = await ssh.exec(LINUX_PROBE, { timeoutMs: 30_000 });
      const kv = parseKv(res.stdout);
      Object.assign(facts, {
        os: kv.os ?? null, kernel: kv.kernel ?? null, arch: kv.arch ?? null, hostname: kv.hostname ?? null,
        user: kv.user ?? null, packageManager: kv.pm ?? null, privilege: kv.sudo ?? null, docker: kv.docker === 'yes',
      });
      checks.push({ name: 'Operating system', ok: !!kv.os, detail: kv.os ? `${kv.os}, kernel ${kv.kernel}` : 'Could not read /etc/os-release' });
      checks.push({
        name: 'Package manager',
        ok: kv.pm === 'apt' || kv.pm === 'dnf',
        detail: kv.pm === 'none' ? 'Neither apt nor dnf found; v1 patches apt and dnf systems only' : kv.pm ?? 'unknown',
      });
      checks.push({
        name: 'Root access',
        ok: kv.sudo === 'root' || kv.sudo === 'ok',
        detail: kv.sudo === 'root' ? 'Connected as root'
          : kv.sudo === 'ok' ? 'Passwordless sudo works'
          : 'This user cannot run sudo without a password; updates and reboots need it (docs/setup-linux.md)',
      });
      checks.push({ name: 'systemd', ok: kv.systemd === 'yes', warning: true, detail: kv.systemd === 'yes' ? 'Running' : 'Not running: service health checks are limited to your own checks' });
      return finishTest(checks, facts, `Connected to ${kv.hostname ?? host}`);
    } catch (err) {
      return failedTest(err, host, port, checks, facts);
    } finally {
      ssh.close();
    }
  }

  async discover(_a: Access): Promise<DiscoveryResult> {
    // A Linux guest has no children of its own; Docker containers come from a docker target.
    return { items: [] };
  }

  async getState(a: Access, opts: StateOptions): Promise<TargetState> {
    return withSsh(a, async (ssh) => {
      const res = await ssh.exec(linuxStateScript(opts.refreshPackageLists), { timeoutMs: 15 * 60_000, maxBytes: 8 * 1024 * 1024 });
      const now = new Date();
      const { state } = buildLinuxState(res.stdout, now);
      if (opts.refreshPackageLists) state.refreshedAt = now.toISOString();
      return state;
    });
  }

  async collectLogs(a: Access, o: CollectLogsOptions): Promise<CollectedLogs> {
    return withSsh(a, (ssh) => collectLinuxLogs(ssh, o));
  }

  async preflight(a: Access, io: JobIO): Promise<CheckLine[]> {
    let lines: CheckLine[];
    try {
      lines = await withSsh(a, (ssh) => linuxPreflight(ssh, io));
    } catch (err) {
      return [{ name: 'Reachable', ok: false, detail: (err as Error).message }];
    }
    lines.push(await guestNetPreflight(a, io));
    return lines;
  }

  async readiness(a: Access, opts: ReadinessOptions): Promise<CheckLine[]> {
    const lines = await withSsh(a, async (ssh) => {
      const res = await ssh.exec(`sh -c ${shq(LINUX_READINESS_SCRIPT)}`, { timeoutMs: 60_000 });
      return linuxReadinessLines(res.stdout, a.target.address);
    });
    return [...lines, ...await safetyNetReadiness(a, opts)];
  }

  async prepareSafetyNet(a: Access, io: JobIO): Promise<SafetyNet> {
    return guestSafetyNet(a, io, { allowBackup: io.memo.allowBackup !== false });
  }

  async applyUpdates(a: Access, io: JobIO): Promise<ApplyResult> {
    const pm = io.memo.packageManager === 'dnf' ? 'dnf' : 'apt';
    return linuxApply(() => openSsh(a), io, pm);
  }

  async reboot(a: Access, _io: JobIO): Promise<void> {
    await withSsh(a, (ssh) => linuxReboot(ssh));
  }

  async probe(a: Access): Promise<ProbeResult> {
    try {
      return await withSsh(a, (ssh) => linuxProbe(ssh));
    } catch (err) {
      return { up: false, uptimeSeconds: null, error: (err as Error).message };
    }
  }

  async healthCheck(a: Access, checks: HealthCheckDef[], io: JobIO): Promise<HealthResult> {
    try {
      return await withSsh(a, (ssh) => linuxHealth(ssh, a.target.address, checks, io));
    } catch (err) {
      return { ok: false, checks: [{ name: 'Reachable', ok: false, detail: (err as Error).message }] };
    }
  }

  async rollback(a: Access, net: SafetyNet, io: JobIO): Promise<void> {
    await guestRollback(a, net, io);
  }

  async inspectAction(a: Access, action: TargetAction, io: JobIO): Promise<ActionInspection> {
    return withSsh(a, (ssh) => linuxInspectAction(ssh, action, io));
  }

  async runAction(a: Access, action: TargetAction, io: JobIO): Promise<ActionResult> {
    return linuxRunAction(() => openSsh(a), io, action);
  }
}
