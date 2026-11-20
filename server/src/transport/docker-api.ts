// Docker Engine API reached over SSH: either a forwarded stream to the remote
// Unix socket, or `docker system dial-stdio` when socket forwarding is disabled.
// Portainer is not required.
import type { Duplex } from 'node:stream';
import type { SshSession } from './ssh';
import { httpOver, type HttpOverResponse } from './http-over';

export class DockerApiError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
  }
}

const MAX_TESTED_API = 1.51;

export class DockerApi {
  private apiPrefix = '';
  private dialMode: 'socket' | 'dial-stdio' = 'socket';

  constructor(private readonly ssh: SshSession, private readonly socketPath = '/var/run/docker.sock') {}

  private async open(): Promise<Duplex> {
    if (this.dialMode === 'socket') {
      try {
        return await this.ssh.openUnixSocket(this.socketPath);
      } catch {
        this.dialMode = 'dial-stdio';
      }
    }
    return this.ssh.execStream('docker system dial-stdio');
  }

  /** Negotiates the API version: the lower of the daemon's and the newest we test against. */
  async connect(): Promise<{ version: string; apiVersion: string; os: string; arch: string; mode: string }> {
    const res = await this.raw('GET', '/version');
    if (res.status !== 200) throw new DockerApiError(`Docker API answered ${res.status}`, res.status);
    const v = JSON.parse(res.body.toString('utf8')) as { Version: string; ApiVersion: string; Os: string; Arch: string };
    this.apiPrefix = Number(v.ApiVersion) > MAX_TESTED_API ? `/v${MAX_TESTED_API.toFixed(2)}` : `/v${v.ApiVersion}`;
    return { version: v.Version, apiVersion: v.ApiVersion, os: v.Os, arch: v.Arch, mode: this.dialMode };
  }

  async raw(method: string, path: string, body?: unknown, opts: { timeoutMs?: number; stream?: boolean; headers?: Record<string, string> } = {}): Promise<HttpOverResponse> {
    let socket: Duplex;
    try {
      socket = await this.open();
    } catch (err) {
      throw new DockerApiError(`Cannot reach the Docker socket over SSH: ${(err as Error).message}`);
    }
    return httpOver(socket, {
      method,
      path: this.apiPrefix + path,
      host: 'docker',
      headers: body !== undefined ? { 'Content-Type': 'application/json', ...opts.headers } : opts.headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      timeoutMs: opts.timeoutMs ?? 60_000,
      stream: opts.stream,
    });
  }

  async json<T>(method: string, path: string, body?: unknown, opts: { timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<T> {
    const res = await this.raw(method, path, body, opts);
    const text = res.body.toString('utf8');
    if (res.status >= 400) {
      let msg = text;
      try {
        msg = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {
        /* not JSON */
      }
      if (res.status === 403 || /permission denied/i.test(msg)) {
        throw new DockerApiError(`Permission denied on the Docker socket: add the SSH user to the docker group (${msg})`, res.status);
      }
      throw new DockerApiError(`${method} ${path} failed (${res.status}): ${msg.trim().slice(0, 400)}`, res.status);
    }
    return (text ? JSON.parse(text) : null) as T;
  }
}
