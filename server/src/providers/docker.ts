// Docker hosts: the Docker Engine API reached over SSH.
import type {
  Access, ApplyResult, CheckLine, CollectedLogs, CollectLogsOptions, ConnectionTest, DiscoveryResult,
  HealthCheckDef, HealthResult, JobIO, ProbeResult, Provider, SafetyNet, StateOptions, TargetState,
} from './types';
import { collectDockerState } from './docker-state';
import { NotImplementedYet } from './types';
import { failedTest, finishTest, openSsh, defaultSshTarget, withSsh } from './common';
import { DockerApi } from '../transport/docker-api';
import { discoverDocker } from './docker-inventory';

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

  async collectLogs(_a: Access, _o: CollectLogsOptions): Promise<CollectedLogs> {
    throw new NotImplementedYet('Docker log collection');
  }

  async prepareSafetyNet(_a: Access, _io: JobIO): Promise<SafetyNet> {
    throw new NotImplementedYet('Container safety net');
  }

  async applyUpdates(_a: Access, _io: JobIO): Promise<ApplyResult> {
    throw new NotImplementedYet('Container updates');
  }

  async healthCheck(_a: Access, _c: HealthCheckDef[], _io: JobIO): Promise<HealthResult> {
    throw new NotImplementedYet('Container health check');
  }

  async rollback(_a: Access, _n: SafetyNet, _io: JobIO): Promise<void> {
    throw new NotImplementedYet('Container rollback');
  }

  async preflight(_a: Access, _io: JobIO): Promise<CheckLine[]> {
    throw new NotImplementedYet('Container preflight (item 8)');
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
