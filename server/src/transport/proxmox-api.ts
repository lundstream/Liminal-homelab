// Proxmox VE REST API client. Authenticates with an API token. The node's TLS
// certificate is pinned by its SHA-256 fingerprint: the TLS handshake finishes
// and the fingerprint is checked before the request (and the token) is sent.
import tls from 'node:tls';
import net from 'node:net';
import { httpOver } from './http-over';

export interface ProxmoxApiOptions {
  host: string;
  port: number;
  tokenId: string; // user@realm!tokenname
  tokenSecret: string;
  /** Pinned certificate fingerprint ("AB:CD:..."). Null = not trusted yet: requests stop. */
  tlsFingerprint: string | null;
  timeoutMs?: number;
}

export type ProxmoxErrorStage = 'dns' | 'tcp' | 'tls' | 'auth' | 'permission' | 'api' | 'timeout';

export class ProxmoxApiError extends Error {
  constructor(
    public readonly stage: ProxmoxErrorStage,
    message: string,
    public readonly status?: number,
    public readonly fingerprint?: string,
    public readonly fingerprintChanged?: boolean,
  ) {
    super(message);
  }
}

function connectPinned(opts: ProxmoxApiOptions): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: opts.host,
      port: opts.port,
      servername: net.isIP(opts.host) ? undefined : opts.host,
      // The certificate is verified by fingerprint below instead of a CA chain:
      // Proxmox nodes use a self-signed cluster CA by default.
      rejectUnauthorized: false,
      timeout: opts.timeoutMs ?? 15_000,
    });
    const onError = (err: NodeJS.ErrnoException) => {
      socket.destroy();
      if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') reject(new ProxmoxApiError('dns', `Host name could not be resolved (${err.message})`));
      else if (err.code === 'ECONNREFUSED') reject(new ProxmoxApiError('tcp', 'Connection refused on the API port (default 8006)'));
      else if (err.code === 'ETIMEDOUT' || err.code === 'EHOSTUNREACH') reject(new ProxmoxApiError('timeout', 'Timed out connecting to the API'));
      else reject(new ProxmoxApiError('tcp', err.message));
    };
    socket.once('error', onError);
    socket.once('timeout', () => onError(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    socket.once('secureConnect', () => {
      socket.setTimeout(0);
      const fp = socket.getPeerCertificate()?.fingerprint256 ?? '';
      const pinned = opts.tlsFingerprint;
      if (pinned) {
        if (fp.toUpperCase() !== pinned.toUpperCase()) {
          socket.destroy();
          reject(new ProxmoxApiError('tls', `TLS certificate changed: expected ${pinned}, got ${fp}. If the certificate was renewed, confirm the new fingerprint in Targets.`, undefined, fp, true));
          return;
        }
      } else {
        socket.destroy();
        reject(new ProxmoxApiError('tls', `New TLS certificate ${fp}: compare it with the node (node > System > Certificates) and confirm it`, undefined, fp, false));
        return;
      }
      socket.removeListener('error', onError);
      resolve(socket);
    });
  });
}

export class ProxmoxApi {
  constructor(private readonly opts: ProxmoxApiOptions) {}

  async request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, params?: Record<string, string | number | boolean | undefined>): Promise<T> {
    const socket = await connectPinned(this.opts);
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v === undefined) continue;
      query.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
    }
    const encoded = query.toString();
    const fullPath = `/api2/json${path}` + (method === 'GET' || method === 'DELETE' ? (encoded ? `?${encoded}` : '') : '');
    const res = await httpOver(socket, {
      method,
      path: fullPath,
      host: `${this.opts.host}:${this.opts.port}`,
      headers: {
        Authorization: `PVEAPIToken=${this.opts.tokenId}=${this.opts.tokenSecret}`,
        Accept: 'application/json',
        ...(method === 'POST' || method === 'PUT' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: method === 'POST' || method === 'PUT' ? encoded : undefined,
      timeoutMs: this.opts.timeoutMs ?? 30_000,
    }).catch((err: Error) => {
      throw new ProxmoxApiError('api', err.message);
    });
    const text = res.body.toString('utf8');
    if (res.status === 401) throw new ProxmoxApiError('auth', 'API token rejected: check the token id (user@realm!name) and secret', 401);
    if (res.status === 403) throw new ProxmoxApiError('permission', `Permission denied for ${method} ${path}: the token lacks a privilege (see docs/least-privilege.md)`, 403);
    if (res.status >= 400) {
      const reason = res.headers['x-proxmox-reason'] ?? (/"message":"([^"]+)"/.exec(text)?.[1]) ?? text.slice(0, 300);
      throw new ProxmoxApiError('api', `${method} ${path} failed (${res.status}): ${String(reason).trim()}`, res.status);
    }
    try {
      return (JSON.parse(text) as { data: T }).data;
    } catch {
      throw new ProxmoxApiError('api', `Unexpected response from ${path}`);
    }
  }

  get<T>(path: string, params?: Record<string, string | number | boolean | undefined>) {
    return this.request<T>('GET', path, params);
  }
  post<T>(path: string, params?: Record<string, string | number | boolean | undefined>) {
    return this.request<T>('POST', path, params);
  }
  del<T>(path: string, params?: Record<string, string | number | boolean | undefined>) {
    return this.request<T>('DELETE', path, params);
  }

  /** Waits for a task (UPID) to finish. Returns its exit status ("OK" on success). */
  async waitTask(node: string, upid: string, opts: { timeoutMs?: number; pollMs?: number } = {}): Promise<{ ok: boolean; exitstatus: string }> {
    const deadline = Date.now() + (opts.timeoutMs ?? 30 * 60_000);
    for (;;) {
      const st = await this.get<{ status: string; exitstatus?: string }>(`/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}/status`);
      if (st.status === 'stopped') return { ok: st.exitstatus === 'OK', exitstatus: st.exitstatus ?? 'unknown' };
      if (Date.now() > deadline) throw new ProxmoxApiError('timeout', `Task ${upid} did not finish in time`);
      await new Promise((r) => setTimeout(r, opts.pollMs ?? 2000));
    }
  }

  async taskLog(node: string, upid: string, limit = 200): Promise<string> {
    const lines = await this.get<Array<{ n: number; t: string }>>(`/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}/log`, { limit });
    return lines.map((l) => l.t).join('\n');
  }
}
