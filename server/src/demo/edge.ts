// Item 57: the public demo's edge (docs/public-demo.md). The app and its database sit on a Docker network
// with no way out (internal: true), and a container only on such a network cannot publish a port; this
// small reverse proxy stands between that network and a normal one. It passes plain HTTP/1.1 requests to
// the one upstream it was given and nothing else: no upgrade, no CONNECT, no absolute URL, no other host.
// It limits what one address can do (connections, requests, body size, slow headers) and names the
// visitor in X-Forwarded-For, which the app trusts from the edge's address alone. Node built-ins only:
// it runs from the demo image as `node server/dist/edge.js` (server/src/edge.ts), with no new image.
import http from 'node:http';
import net from 'node:net';
import { addressKey, plainAddress } from './address';

export interface EdgeOptions {
  host: string;
  port: number;
  upstream: { host: string; port: number };
  /** Largest request body passed on; the app's own largest in the public demo is a few hundred bytes. */
  maxBodyBytes: number;
  /** Largest request head (Node's maxHeaderSize). */
  maxHeaderBytes: number;
  /** Time a client has to send the whole request head (slow headers), and the whole request. */
  headersTimeoutMs: number;
  requestTimeoutMs: number;
  keepAliveTimeoutMs: number;
  /** How often Node checks those two timeouts (its default is 30 s). */
  checkIntervalMs: number;
  /** Time the app has to answer. */
  upstreamTimeoutMs: number;
  maxConnections: number;
  maxConnectionsPerAddress: number;
  /** Requests per address: a bucket of `rateBurst` that refills `ratePerSecond` a second. */
  ratePerSecond: number;
  rateBurst: number;
  /**
   * Addresses whose X-Forwarded-For names the visitor (the owner's own TLS proxy in front of the edge).
   * Their last entry is taken; from anyone else the header is ignored. Empty by default.
   */
  trustedProxies: string[];
  log?: (msg: string, fields?: Record<string, unknown>) => void;
}

export const EDGE_DEFAULTS: Omit<EdgeOptions, 'upstream'> = {
  host: '0.0.0.0',
  port: 8081,
  maxBodyBytes: 64 * 1024,
  maxHeaderBytes: 16 * 1024,
  headersTimeoutMs: 10_000,
  requestTimeoutMs: 30_000,
  keepAliveTimeoutMs: 5_000,
  checkIntervalMs: 1_000,
  upstreamTimeoutMs: 30_000,
  maxConnections: 512,
  maxConnectionsPerAddress: 24,
  ratePerSecond: 10,
  rateBurst: 120,
  trustedProxies: [],
};

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const WITH_BODY = new Set(['POST', 'PUT', 'PATCH']);
/** Hop-by-hop headers (RFC 9110 7.6.1) and the ones a client must not choose for the app. */
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'expect', 'content-length']);
/** %41-%5A, %61-%7A, %30-%39, %2D %2E %2F, %5C %5F, %7E, %00, in either case. */
const NEEDLESS_ESCAPE = /%(?:[46][1-9a-f]|[57][0-9a]|3[0-9]|2[def]|5[cf]|7e|00)/i;
const NOT_FROM_CLIENT = (k: string) => k.startsWith('x-forwarded-') || k === 'forwarded' || k === 'x-real-ip' || k === 'via';

/** The edge's settings from the environment (server/src/edge.ts); anything malformed stops the start. */
export function edgeOptionsFromEnv(env: NodeJS.ProcessEnv): EdgeOptions {
  const port = Number(env.LIMINAL_EDGE_PORT ?? EDGE_DEFAULTS.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('LIMINAL_EDGE_PORT must be a port number');
  const up = /^([A-Za-z0-9.-]+):(\d{1,5})$/.exec(env.LIMINAL_EDGE_UPSTREAM ?? 'app:8443');
  if (!up || Number(up[2]) < 1 || Number(up[2]) > 65535) throw new Error('LIMINAL_EDGE_UPSTREAM must be host:port (the app on the internal network)');
  const trustedProxies = (env.LIMINAL_EDGE_TRUSTED_PROXIES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const t of trustedProxies) if (net.isIP(t) === 0) throw new Error(`LIMINAL_EDGE_TRUSTED_PROXIES: ${t} is not an IP address`);
  return { ...EDGE_DEFAULTS, port, upstream: { host: up[1], port: Number(up[2]) }, trustedProxies: trustedProxies.map(plainAddress) };
}

class Buckets {
  private readonly map = new Map<string, { tokens: number; at: number }>();
  constructor(private readonly perSecond: number, private readonly burst: number) {}

  /** Takes one request; returns 0, or the seconds until one is allowed again. */
  take(key: string, now = Date.now()): number {
    const b = this.map.get(key) ?? { tokens: this.burst, at: now };
    b.tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.perSecond);
    b.at = now;
    this.map.set(key, b);
    if (this.map.size > 20_000) {
      for (const [k, v] of this.map) if (v.tokens + ((now - v.at) / 1000) * this.perSecond >= this.burst) this.map.delete(k);
    }
    if (b.tokens < 1) return Math.max(1, Math.ceil((1 - b.tokens) / this.perSecond));
    b.tokens -= 1;
    return 0;
  }
}

export interface Edge {
  server: http.Server;
  /** The port it listens on (useful with port 0 in tests). */
  port(): number;
  close(): Promise<void>;
}

/** Starts the edge. Resolves once it listens. */
export async function startEdge(o: EdgeOptions): Promise<Edge> {
  const log = o.log ?? (() => undefined);
  const trusted = new Set(o.trustedProxies.map(plainAddress));
  const buckets = new Buckets(o.ratePerSecond, o.rateBurst);
  const conns = new Map<string, number>();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 8 });
  // A refusal is logged once a minute per reason and address, so a flood cannot fill the disk.
  const told = new Map<string, number>();
  const refused = (why: string, address: string) => {
    const k = `${why} ${address}`;
    const now = Date.now();
    if ((told.get(k) ?? 0) > now - 60_000) return;
    if (told.size > 10_000) told.clear();
    told.set(k, now);
    log('edge: refused', { why, address });
  };

  const clientOf = (req: http.IncomingMessage): string => {
    const peer = plainAddress(req.socket.remoteAddress);
    if (!trusted.has(peer)) return peer;
    const list = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => plainAddress(s)).filter(Boolean);
    const last = list[list.length - 1];
    return last && net.isIP(last) ? last : peer;
  };

  const answer = (req: http.IncomingMessage, res: http.ServerResponse, status: number, text: string, extra: Record<string, string> = {}, close = false) => {
    if (res.headersSent) return void res.destroy();
    const api = (req.url ?? '').startsWith('/api/');
    const body = api
      ? JSON.stringify({ error: text })
      : `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Demo</title>${status === 503 ? '<meta http-equiv="refresh" content="5">' : ''}</head><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 16px;line-height:1.5"><p>${text}</p></body></html>`;
    res.writeHead(status, {
      'content-type': api ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
      'content-length': String(Buffer.byteLength(body)),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      ...(close ? { connection: 'close' } : {}),
      ...extra,
    });
    res.end(body);
  };

  /** The request body, at most maxBodyBytes; null when it was larger (and the 413 is sent). */
  const readBody = (req: http.IncomingMessage, res: http.ServerResponse): Promise<Buffer | null> => new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > o.maxBodyBytes) {
        over = true;
        answer(req, res, 413, `A request body may be at most ${o.maxBodyBytes} bytes here.`, {}, true);
        res.once('finish', () => req.destroy());
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', () => resolve(null));
    req.on('aborted', () => resolve(null));
  });

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const client = clientOf(req);
    const method = req.method ?? '';
    if (!METHODS.has(method)) {
      refused('method', client);
      return answer(req, res, 405, 'This method is not passed on here.', { allow: [...METHODS].join(', ') }, true);
    }
    // Origin-form only (a path): an absolute URL (`GET http://elsewhere/`) would ask a proxy for another host.
    const url = req.url ?? '';
    if (!url.startsWith('/') || url.startsWith('//') || url.length > 4096) {
      refused('url', client);
      return answer(req, res, 400, 'Only a path on this site is passed on.', {}, true);
    }
    // A path never needs a letter, digit, `-._~`, slash, backslash or NUL escaped; the app's router decodes
    // such escapes, so `/%61pi/...` would be another spelling of `/api/...` (item 57). Refused here too.
    if (NEEDLESS_ESCAPE.test(url.split('?')[0])) {
      refused('escape', client);
      return answer(req, res, 400, 'Only a path on this site is passed on.', {}, true);
    }
    if (req.headers.upgrade) {
      refused('upgrade', client);
      return answer(req, res, 400, 'Only plain HTTP requests are passed on here.', {}, true);
    }
    const wait = buckets.take(addressKey(client));
    if (wait) {
      refused('rate', client);
      return answer(req, res, 429, `Too many requests from your address. Try again in ${wait} second${wait === 1 ? '' : 's'}.`, { 'retry-after': String(wait) });
    }
    const declared = Number(req.headers['content-length'] ?? 0);
    if (!Number.isFinite(declared) || declared > o.maxBodyBytes) {
      refused('body', client);
      res.once('finish', () => req.destroy());
      return answer(req, res, 413, `A request body may be at most ${o.maxBodyBytes} bytes here.`, {}, true);
    }
    const body = await readBody(req, res);
    if (body === null) return;

    const headers: http.OutgoingHttpHeaders = {};
    const named = new Set(String(req.headers.connection ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean));
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || HOP.has(k) || named.has(k) || NOT_FROM_CLIENT(k)) continue;
      headers[k] = v;
    }
    headers['x-forwarded-for'] = client;
    if (body.length || WITH_BODY.has(method)) headers['content-length'] = String(body.length);

    const up = http.request({ host: o.upstream.host, port: o.upstream.port, method, path: url, headers, agent, timeout: o.upstreamTimeoutMs }, (ur) => {
      const out: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(ur.headers)) if (v !== undefined && !HOP.has(k) && k !== 'content-length') out[k] = v;
      if (ur.headers['content-length'] !== undefined) out['content-length'] = ur.headers['content-length'];
      res.writeHead(ur.statusCode ?? 502, out);
      ur.pipe(res);
      ur.on('error', () => res.destroy());
    });
    up.on('timeout', () => up.destroy(new Error('the app did not answer in time')));
    up.on('error', () => {
      // Almost always the reset: the app is starting the story again for a few seconds.
      answer(req, res, 503, 'The demo is starting again from the beginning. Try again in a few seconds.', { 'retry-after': '5' });
    });
    // A client that reads its answer very slowly would hold a connection to the app: everything ends in time.
    const deadline = setTimeout(() => { up.destroy(); res.destroy(); }, o.upstreamTimeoutMs + o.requestTimeoutMs);
    res.on('close', () => {
      clearTimeout(deadline);
      if (!res.writableFinished) up.destroy();
    });
    up.end(body);
  };

  const server = http.createServer({
    maxHeaderSize: o.maxHeaderBytes,
    headersTimeout: o.headersTimeoutMs,
    requestTimeout: o.requestTimeoutMs,
    keepAliveTimeout: o.keepAliveTimeoutMs,
    connectionsCheckingInterval: o.checkIntervalMs,
    requireHostHeader: true,
  }, (req, res) => {
    handle(req, res).catch(() => answer(req, res, 502, 'The request could not be passed on.'));
  });
  server.maxConnections = o.maxConnections;
  server.maxRequestsPerSocket = 1000;
  server.on('connection', (socket) => {
    const peer = plainAddress(socket.remoteAddress);
    // The owner's own proxy carries every visitor on its connections, and has limits of its own.
    if (trusted.has(peer)) return;
    const key = addressKey(peer);
    const n = (conns.get(key) ?? 0) + 1;
    if (n > o.maxConnectionsPerAddress) {
      refused('connections', peer);
      socket.destroy();
      return;
    }
    conns.set(key, n);
    socket.once('close', () => {
      const left = (conns.get(key) ?? 1) - 1;
      if (left > 0) conns.set(key, left);
      else conns.delete(key);
    });
  });
  // An upgrade (WebSocket) or CONNECT would carry a stream past the checks above: refused.
  server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
  server.on('connect', (_req, socket) => socket.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, () => resolve());
  });
  log('edge: listening', { port: (server.address() as net.AddressInfo).port, upstream: `${o.upstream.host}:${o.upstream.port}`, trustedProxies: o.trustedProxies });
  return {
    server,
    port: () => (server.address() as net.AddressInfo).port,
    close: () => new Promise<void>((resolve) => {
      agent.destroy();
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
