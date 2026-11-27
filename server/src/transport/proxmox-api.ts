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
  /** Item 39: Proxmox Backup Server takes the same API with its own token header. */
  product?: 'pve' | 'pbs';
  /** Where the owner confirms a changed certificate ("Targets", "Settings, Backups"). */
  confirmWhere?: string;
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

export function connectPinned(opts: ProxmoxApiOptions): Promise<tls.TLSSocket> {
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
      // The port that was asked, and the product's own default (found on the lab in item 48: a stopped backup
      // server was said to refuse "the API port (default 8006)", Proxmox VE's, while it listens on 8007).
      else if (err.code === 'ECONNREFUSED') reject(new ProxmoxApiError('tcp', `Connection refused on port ${opts.port} (${opts.product === 'pbs' ? "the backup server's API, by default 8007" : 'the Proxmox VE API, by default 8006'})`));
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
          reject(new ProxmoxApiError('tls', `TLS certificate changed: expected ${pinned}, got ${fp}. If the certificate was renewed, confirm the new fingerprint in ${opts.confirmWhere ?? 'Targets'}.`, undefined, fp, true));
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

/** Parameters as text for logs; anything that looks like a secret is left out. */
export function describeParams(params?: Record<string, string | number | boolean | undefined>): string {
  const parts = Object.entries(params ?? {})
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => (/password|secret|token|key/i.test(k) ? `${k}=[redacted]` : `${k}=${String(v)}`));
  return parts.length ? ` ${parts.join(' ')}` : '';
}

export class ProxmoxApi {
  /** Receives one line per API call and its outcome (item 18d); never the token. */
  private trace: ((line: string) => void | Promise<void>) | null = null;

  constructor(private readonly opts: ProxmoxApiOptions) {}

  setTrace(fn: ((line: string) => void | Promise<void>) | null) {
    this.trace = fn;
  }

  private async note(line: string) {
    if (this.trace) await this.trace(line);
  }

  async request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, params?: Record<string, string | number | boolean | undefined>): Promise<T> {
    const call = `${method} /api2/json${path}${describeParams(params)}`;
    // Task polling is noisy; trace everything else.
    const quiet = method === 'GET' && /\/tasks\//.test(path);
    if (!quiet) await this.note(`Proxmox API: ${call}`);
    const fail = async (err: ProxmoxApiError) => {
      await this.note(`Proxmox API failed: ${err.message}`);
      throw err;
    };
    let socket;
    try {
      socket = await connectPinned(this.opts);
    } catch (err) {
      return fail(err instanceof ProxmoxApiError ? err : new ProxmoxApiError('tcp', `${call}: ${(err as Error).message}`));
    }
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v === undefined) continue;
      query.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
    }
    const encoded = query.toString();
    const fullPath = `/api2/json${path}` + (method === 'GET' || method === 'DELETE' ? (encoded ? `?${encoded}` : '') : '');
    let res;
    try {
      res = await httpOver(socket, {
        method,
        path: fullPath,
        host: `${this.opts.host}:${this.opts.port}`,
        headers: {
          Authorization: this.opts.product === 'pbs' ? `PBSAPIToken=${this.opts.tokenId}:${this.opts.tokenSecret}` : `PVEAPIToken=${this.opts.tokenId}=${this.opts.tokenSecret}`,
          Accept: 'application/json',
          ...(method === 'POST' || method === 'PUT' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: method === 'POST' || method === 'PUT' ? encoded : undefined,
        timeoutMs: this.opts.timeoutMs ?? 30_000,
      });
    } catch (err) {
      return fail(new ProxmoxApiError('api', `${call}: no response: ${(err as Error).message}`));
    }
    const text = res.body.toString('utf8');
    const reason = String(res.headers['x-proxmox-reason'] ?? '').trim();
    const detail = `HTTP ${res.status}${reason ? ` ${reason}` : ''}; response: ${text.slice(0, 2000) || '(empty)'}`;
    if (res.status === 401) return fail(new ProxmoxApiError('auth', `API token rejected: check the token id (user@realm!name) and secret. ${call}: ${detail}`, 401));
    if (res.status === 403) return fail(new ProxmoxApiError('permission', `Permission denied: the token lacks a privilege (see docs/least-privilege.md). ${call}: ${detail}`, 403));
    if (res.status >= 400) return fail(new ProxmoxApiError('api', `${call} failed: ${detail}`, res.status));
    if (!quiet) await this.note(`Proxmox API: HTTP ${res.status}`);
    try {
      return (JSON.parse(text) as { data: T }).data;
    } catch {
      return fail(new ProxmoxApiError('api', `${call}: unexpected response: ${text.slice(0, 500)}`));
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
