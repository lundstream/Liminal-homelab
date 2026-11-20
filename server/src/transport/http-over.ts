// HTTP/1.1 requests over a stream we already hold: a pinned TLS socket (Proxmox)
// or an SSH-forwarded Unix socket (Docker). One request per stream.
import http from 'node:http';
import type { Duplex } from 'node:stream';

export interface HttpOverOptions {
  method: string;
  path: string;
  host: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  maxBytes?: number;
  /** Return the raw response stream instead of buffering (large downloads). */
  stream?: boolean;
}

export interface HttpOverResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  raw?: http.IncomingMessage;
}

export function httpOver(socket: Duplex, opts: HttpOverOptions): Promise<HttpOverResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: opts.host, Connection: 'close', ...opts.headers };
    if (opts.body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(opts.body));
    // No `agent` option: with `agent: false` Node ignores createConnection and
    // opens a plain TCP connection to localhost:80 instead (decisions.md D-030).
    const req = http.request({
      method: opts.method,
      path: opts.path,
      headers,
      createConnection: () => socket as unknown as import('node:net').Socket,
    });
    req.on('socket', (s) => {
      if ((s as unknown) !== socket) req.destroy(new Error('Refusing to send a request over a socket other than the one provided'));
    });
    const timer = setTimeout(() => {
      req.destroy(new Error(`Request timed out after ${Math.round((opts.timeoutMs ?? 30_000) / 1000)}s`));
    }, opts.timeoutMs ?? 30_000);
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.on('response', (res) => {
      if (opts.stream) {
        clearTimeout(timer);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.alloc(0), raw: res });
        return;
      }
      const chunks: Buffer[] = [];
      let len = 0;
      const max = opts.maxBytes ?? 32 * 1024 * 1024;
      res.on('data', (d: Buffer) => {
        len += d.length;
        if (len > max) {
          req.destroy(new Error(`Response larger than ${max} bytes`));
          return;
        }
        chunks.push(d);
      });
      res.on('end', () => {
        clearTimeout(timer);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
      });
      res.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    if (opts.body !== undefined) req.end(opts.body);
    else req.end();
  });
}
