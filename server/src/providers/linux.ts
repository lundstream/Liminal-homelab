// Linux guests (VMs and LXC) over SSH with a key.
import type {
  Access, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveryResult,
  HealthCheckDef, HealthResult, JobIO, Provider, SafetyNet, StateOptions, TargetState,
} from './types';
import { NotImplementedYet } from './types';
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

  async collectLogs(_a: Access, _o: CollectLogsOptions): Promise<CollectedLogs> {
    throw new NotImplementedYet('Linux log collection');
  }

  async prepareSafetyNet(_a: Access, _io: JobIO): Promise<SafetyNet> {
    throw new NotImplementedYet('Linux safety net');
  }

  async applyUpdates(_a: Access, _io: JobIO): Promise<ApplyResult> {
    throw new NotImplementedYet('Linux updates');
  }

  async healthCheck(_a: Access, _c: HealthCheckDef[], _io: JobIO): Promise<HealthResult> {
    throw new NotImplementedYet('Linux health check');
  }

  async rollback(_a: Access, _n: SafetyNet, _io: JobIO): Promise<void> {
    throw new NotImplementedYet('Linux rollback');
  }
}
