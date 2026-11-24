// Docker hosts: the Docker Engine API reached over SSH.
import type {
  Access, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveryResult,
  HealthCheckDef, HealthResult, JobIO, ProbeResult, Provider, ReadinessOptions, SafetyNet, StateOptions, TargetState,
} from './types';
import { collectDockerState } from './docker-state';
import { containerHealth, dockerPreflight, dockerReadiness, finishContainer, recordContainer, restoreContainer, updateContainer } from './docker-update';
import { safetyNetReadiness } from './readiness';
import { guestNetPreflight, guestSafetyNet } from './guest-safety';
import type { SshSession } from '../transport/ssh';
import { NotImplementedYet } from './types';
import { failedTest, finishTest, openSsh, defaultSshTarget, withSsh } from './common';
import { DockerApi } from '../transport/docker-api';
import { discoverDocker } from './docker-inventory';
import { collectDockerLogs } from './logs';

export class DockerProvider implements Provider {
  readonly kind = 'docker' as const;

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
      checks.push({ name: 'SSH', ok: true, detail: `Host key ${ssh.hostKey}` });
      const docker = new DockerApi(ssh, a.target.settings.dockerSocket);
      let v;
      try {
        v = await docker.connect();
      } catch (err) {
        checks.push({ name: 'Docker API', ok: false, detail: (err as Error).message });
        return finishTest(checks, facts, '');
      }
      Object.assign(facts, { dockerVersion: v.version, apiVersion: v.apiVersion, os: v.os, arch: v.arch, access: v.mode });
      checks.push({ name: 'Docker API', ok: true, detail: `Docker ${v.version} (API ${v.apiVersion}) via ${v.mode === 'socket' ? 'forwarded socket' : 'docker system dial-stdio'}` });
      try {
        const containers = await docker.json<unknown[]>('GET', '/containers/json?all=1');
        facts.containers = containers.length;
        checks.push({ name: 'List containers', ok: true, detail: `${containers.length} container(s)` });
      } catch (err) {
        checks.push({ name: 'List containers', ok: false, detail: (err as Error).message });
      }
      return finishTest(checks, facts, `Connected to Docker ${v.version}`);
    } catch (err) {
      return failedTest(err, host, port, checks, facts);
    } finally {
      ssh.close();
    }
  }

  async discover(a: Access): Promise<DiscoveryResult> {
    return withSsh(a, async (ssh) => ({ items: await discoverDocker(new DockerApi(ssh, a.target.settings.dockerSocket)) }));
  }

  async getState(a: Access, opts: StateOptions): Promise<TargetState> {
    return withSsh(a, (ssh) => collectDockerState(new DockerApi(ssh, a.target.settings.dockerSocket), opts, new Date()));
  }

  async collectLogs(a: Access, o: CollectLogsOptions): Promise<CollectedLogs> {
    return withSsh(a, (ssh) => collectDockerLogs(new DockerApi(ssh, a.target.settings.dockerSocket), o));
  }

  private api(a: Access, ssh: SshSession) {
    return new DockerApi(ssh, a.target.settings.dockerSocket);
  }

  /** The container a job works on (job parameter). */
  private static container(io: JobIO): string {
    const name = io.params.container;
    if (typeof name !== 'string' || !name) throw new Error('No container named in the job');
    return name;
  }

  async preflight(a: Access, io: JobIO): Promise<CheckLine[]> {
    const name = DockerProvider.container(io);
    let lines: CheckLine[];
    try {
      lines = await withSsh(a, (ssh) => dockerPreflight(ssh, this.api(a, ssh), io, name));
    } catch (err) {
      return [{ name: 'Reachable', ok: false, detail: (err as Error).message }];
    }
    // Optional manual fallback: a snapshot of the Docker host VM before the batch.
    if (io.params.hostSnapshot) lines.push(await guestNetPreflight(a, { ...io, memo: { ...io.memo, allowBackup: false } }));
    return lines;
  }

  /** Read-only: compose where the host uses it, free space for images, and the optional host snapshot. */
  async readiness(a: Access, opts: ReadinessOptions): Promise<CheckLine[]> {
    const lines = await withSsh(a, (ssh) => dockerReadiness(ssh, this.api(a, ssh), a.target.address));
    if (a.target.settings.snapshotHostBeforeBatch) lines.push(...await safetyNetReadiness(a, { ...opts, allowBackup: false }));
    return lines;
  }

  async prepareSafetyNet(a: Access, io: JobIO): Promise<SafetyNet> {
    const name = DockerProvider.container(io);
    const host = io.params.hostSnapshot ? await guestSafetyNet(a, io, { allowBackup: false }) : null;
    const net = await withSsh(a, (ssh) => recordContainer(this.api(a, ssh), name));
    return { ...net, ref: { ...net.ref, hostSnapshot: host } };
  }

  async applyUpdates(a: Access, io: JobIO): Promise<ApplyResult> {
    return withSsh(a, (ssh) => updateContainer(ssh, this.api(a, ssh), io, io.memo.safetyNet as SafetyNet));
  }

  async healthCheck(a: Access, checks: HealthCheckDef[], io: JobIO): Promise<HealthResult> {
    const name = DockerProvider.container(io);
    try {
      return await withSsh(a, (ssh) => containerHealth(this.api(a, ssh), a.target.address, name, checks, io));
    } catch (err) {
      return { ok: false, checks: [{ name: 'Reachable', ok: false, detail: (err as Error).message }] };
    }
  }

  async rollback(a: Access, net: SafetyNet, io: JobIO): Promise<void> {
    await withSsh(a, (ssh) => restoreContainer(ssh, this.api(a, ssh), io, net));
  }

  async maintenance(a: Access, action: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (action === 'finish-container') {
      await withSsh(a, (ssh) => finishContainer(this.api(a, ssh), String(args.container)));
      return { ok: true };
    }
    throw new Error(`Unknown action ${action}`);
  }

  async reboot(_a: Access, _io: JobIO): Promise<void> {
    throw new Error('Docker hosts are rebooted through their Linux target');
  }

  async probe(a: Access): Promise<ProbeResult> {
    try {
      return await withSsh(a, async (ssh) => {
        const r = await ssh.exec("cut -d' ' -f1 /proc/uptime", { timeoutMs: 20_000 });
        return { up: true, uptimeSeconds: Math.round(Number(r.stdout.trim()) || 0) };
      });
    } catch (err) {
      return { up: false, uptimeSeconds: null, error: (err as Error).message };
    }
  }
}
