// Item 57: the public demo's edge. It passes plain HTTP to its one upstream and nothing else, names the
// visitor in X-Forwarded-For (and drops whatever a client claimed), and holds its limits: body size,
// slow headers, connections and requests per address. Runs against a small echo server on loopback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { EDGE_DEFAULTS, edgeOptionsFromEnv, startEdge, type Edge, type EdgeOptions } from './edge';

interface Echo { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }

async function echoServer(): Promise<{ port: number; seen: Echo[]; close(): Promise<void> }> {
  const seen: Echo[] = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      res.setHeader('set-cookie', 'liminal_session=abc; HttpOnly');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return { port: (srv.address() as AddressInfo).port, seen, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(() => r()); }) };
}

async function withEdge(over: Partial<EdgeOptions>, fn: (edge: Edge, echo: Awaited<ReturnType<typeof echoServer>>) => Promise<void>) {
  const echo = await echoServer();
  const edge = await startEdge({
    ...EDGE_DEFAULTS, host: '127.0.0.1', port: 0, upstream: { host: '127.0.0.1', port: echo.port },
    maxBodyBytes: 1024, headersTimeoutMs: 400, requestTimeoutMs: 2000, keepAliveTimeoutMs: 1000, checkIntervalMs: 100, upstreamTimeoutMs: 1000,
    maxConnectionsPerAddress: 3, ratePerSecond: 1, rateBurst: 5, ...over,
  }).catch(async (err) => {
    await echo.close();
    throw err;
  });
  try {
    await fn(edge, echo);
  } finally {
    await edge.close();
    await echo.close();
  }
}

/** One request on a new connection. */
function request(port: number, o: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer; localAddress?: string; chunked?: boolean } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: o.method ?? 'GET', path: o.path ?? '/api/v1/x', headers: o.headers, agent: false, localAddress: o.localAddress }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (o.chunked && o.body) {
      const b = Buffer.from(o.body);
      for (let i = 0; i < b.length; i += 300) req.write(b.subarray(i, i + 300));
      req.end();
    } else req.end(o.body);
  });
}

/** Raw bytes on a socket; resolves with what came back when the server closed it (or after `ms`). */
function raw(port: number, text: string, ms = 3000): Promise<{ data: string; closed: boolean }> {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    let data = '';
    const t = setTimeout(() => { s.destroy(); resolve({ data, closed: false }); }, ms);
    s.on('data', (d) => (data += d));
    s.on('close', () => { clearTimeout(t); resolve({ data, closed: true }); });
    s.on('error', () => undefined);
    s.write(text);
  });
}

test('passes a request to its one upstream, names the visitor, and drops what a client claimed about itself', async () => {
  await withEdge({}, async (edge, echo) => {
    const res = await request(edge.port(), {
      method: 'POST', path: '/api/v1/jobs?x=1', body: '{"a":1}',
      headers: {
        'content-type': 'application/json', 'x-liminal': '1', 'x-forwarded-for': '6.6.6.6', 'x-forwarded-host': 'evil.example',
        'x-forwarded-proto': 'https', forwarded: 'for=1.2.3.4', 'x-real-ip': '1.2.3.4', via: '1.1 elsewhere', 'proxy-authorization': 'Basic eA==',
        connection: 'keep-alive, x-drop-me', 'x-drop-me': 'hop', 'x-kept': 'yes',
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers['set-cookie']?.[0], 'liminal_session=abc; HttpOnly', 'the answer comes back whole');
    const [s] = echo.seen;
    assert.equal(s.method, 'POST');
    assert.equal(s.url, '/api/v1/jobs?x=1');
    assert.equal(s.body, '{"a":1}');
    assert.equal(s.headers['content-length'], '7');
    assert.equal(s.headers['x-forwarded-for'], '127.0.0.1', 'the address the edge saw, never the claimed one');
    for (const h of ['x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip', 'via', 'proxy-authorization', 'x-drop-me']) assert.equal(s.headers[h], undefined, h);
    assert.equal(s.headers['x-kept'], 'yes');
    assert.equal(s.headers['x-liminal'], '1');
  });
});

test('a body over the limit is refused, by its length or as it streams; one at the limit passes', async () => {
  await withEdge({}, async (edge, echo) => {
    const big = await request(edge.port(), { method: 'POST', body: 'x'.repeat(2000), headers: { 'content-type': 'application/json' } });
    assert.equal(big.status, 413);
    assert.match(JSON.parse(big.body).error, /at most 1024 bytes/);
    const streamed = await request(edge.port(), { method: 'POST', body: 'y'.repeat(3000), chunked: true, headers: { 'content-type': 'application/json' } });
    assert.equal(streamed.status, 413);
    const fits = await request(edge.port(), { method: 'POST', body: 'z'.repeat(1024), headers: { 'content-type': 'text/plain' } });
    assert.equal(fits.status, 200);
    assert.deepEqual(echo.seen.map((s) => s.body.length), [1024], 'only the one that fits reached the app');
  });
});

test('requests per address: a burst, then 429 with Retry-After; another address has its own bucket', async () => {
  await withEdge({}, async (edge) => {
    for (let i = 0; i < 5; i++) assert.equal((await request(edge.port())).status, 200, `request ${i + 1}`);
    const limited = await request(edge.port());
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers['retry-after']) >= 1);
    assert.match(JSON.parse(limited.body).error, /Too many requests from your address/);
    const page = await request(edge.port(), { path: '/jobs' });
    assert.equal(page.status, 429);
    assert.match(String(page.headers['content-type']), /text\/html/, 'a page gets a page');
    assert.equal((await request(edge.port(), { localAddress: '127.0.0.2' })).status, 200, 'another address');
  });
});

test('connections per address: past the limit a new one is closed at once; another address may connect', async () => {
  await withEdge({ rateBurst: 100 }, async (edge) => {
    const open: net.Socket[] = [];
    for (let i = 0; i < 3; i++) {
      const s = net.connect(edge.port(), '127.0.0.1');
      await new Promise((r) => s.once('connect', r));
      open.push(s);
    }
    await new Promise((r) => setTimeout(r, 100));
    const fourth = await raw(edge.port(), 'GET /api/v1/x HTTP/1.1\r\nHost: a\r\n\r\n', 1500);
    assert.equal(fourth.closed, true);
    assert.equal(fourth.data, '', 'closed without an answer');
    assert.equal((await request(edge.port(), { localAddress: '127.0.0.2' })).status, 200, 'another address');
    open[0].destroy();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await request(edge.port())).status, 200, 'a free place again');
    for (const s of open) s.destroy();
  });
});

test('slow or oversized headers are cut off', async () => {
  await withEdge({}, async (edge) => {
    const started = Date.now();
    const slow = await raw(edge.port(), 'GET /api/v1/x HTTP/1.1\r\nHost: a\r\nX-Slow: 1\r\n', 4000);
    assert.equal(slow.closed, true, 'the server closed it');
    assert.ok(Date.now() - started < 3000, `within the header timeout (${Date.now() - started} ms)`);
    const huge = await raw(edge.port(), `GET /api/v1/x HTTP/1.1\r\nHost: a\r\nX-Big: ${'b'.repeat(20 * 1024)}\r\n\r\n`);
    assert.match(huge.data, /^HTTP\/1\.1 431/);
  });
});

test('only plain HTTP with a path on this site: no other method, absolute URL, upgrade or CONNECT', async () => {
  await withEdge({ rateBurst: 100 }, async (edge, echo) => {
    assert.equal((await request(edge.port(), { method: 'TRACE' })).status, 405);
    assert.equal((await request(edge.port(), { method: 'OPTIONS' })).status, 405);
    const absolute = await raw(edge.port(), 'GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n');
    assert.match(absolute.data, /^HTTP\/1\.1 400/);
    const doubled = await raw(edge.port(), 'GET //example.com/ HTTP/1.1\r\nHost: a\r\n\r\n');
    assert.match(doubled.data, /^HTTP\/1\.1 400/);
    const ws = await raw(edge.port(), 'GET /api/v1/x HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
    assert.match(ws.data, /^HTTP\/1\.1 400/);
    assert.equal(ws.closed, true);
    const tunnel = await raw(edge.port(), 'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
    assert.match(tunnel.data, /^HTTP\/1\.1 405/);
    assert.equal(tunnel.closed, true);
    const noHost = await raw(edge.port(), 'GET /api/v1/x HTTP/1.1\r\n\r\n');
    assert.match(noHost.data, /^HTTP\/1\.1 400/);
    // Another spelling of a path: escapes the router would decode (found in item 57).
    for (const p of ['/%61pi/v1/audit', '/api/v1/%41udit', '/api%2Fv1%2Faudit', '/api/v1/x%5c..', '/api/v1/%2e%2e/audit', '/api/v1/audit%00', '/api/v1/%7Eaudit']) {
      assert.equal((await request(edge.port(), { path: p })).status, 400, p);
    }
    assert.equal(echo.seen.length, 0, 'none of them reached the app');
    // An escape that is needed passes, and the query is not the path's business.
    assert.equal((await request(edge.port(), { path: '/api/v1/installed/search?q=%61b%20c' })).status, 200);
    assert.equal((await request(edge.port(), { path: '/api/v1/x%20y' })).status, 200);
  });
});

test('while the app starts again, a visitor is told so (JSON for the API, a page that retries for a page)', async () => {
  // An upstream that is not there: a port that was just free.
  const probe = net.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()));
  const freePort = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  await withEdge({ upstream: { host: '127.0.0.1', port: freePort } }, async (edge) => {
    const api = await request(edge.port());
    assert.equal(api.status, 503);
    assert.match(JSON.parse(api.body).error, /starting again from the beginning/);
    const page = await request(edge.port(), { path: '/' });
    assert.equal(page.status, 503);
    assert.match(page.body, /http-equiv="refresh"/);
    assert.equal(page.headers['retry-after'], '5');
  });
});

test('an answer that never ends is cut off in time, so it cannot hold a connection to the app', async () => {
  const hang = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.write('start'); });
  await new Promise<void>((r) => hang.listen(0, '127.0.0.1', () => r()));
  try {
    await withEdge({ upstream: { host: '127.0.0.1', port: (hang.address() as AddressInfo).port }, upstreamTimeoutMs: 300, headersTimeoutMs: 300, requestTimeoutMs: 300 }, async (edge) => {
      const started = Date.now();
      const got = await new Promise<string>((resolve) => {
        const req = http.get({ host: '127.0.0.1', port: edge.port(), path: '/api/v1/x', agent: false }, (res) => {
          res.on('data', () => undefined);
          res.on('end', () => resolve('ended'));
          res.on('error', () => resolve('cut'));
          res.on('close', () => resolve('cut'));
        });
        req.on('error', () => resolve('cut'));
      });
      assert.equal(got, 'cut');
      assert.ok(Date.now() - started < 3000, `cut after ${Date.now() - started} ms`);
    });
  } finally {
    hang.closeAllConnections();
    await new Promise((r) => hang.close(r));
  }
});

test('behind the owner\'s own proxy: its X-Forwarded-For is taken (the last entry), from it alone', async () => {
  await withEdge({ trustedProxies: ['127.0.0.1'], maxConnectionsPerAddress: 1 }, async (edge, echo) => {
    await request(edge.port(), { headers: { 'x-forwarded-for': '203.0.113.9, 198.51.100.7' } });
    assert.equal(echo.seen[0].headers['x-forwarded-for'], '198.51.100.7', 'the address the trusted proxy saw');
    await request(edge.port(), { headers: { 'x-forwarded-for': 'junk' } });
    assert.equal(echo.seen[1].headers['x-forwarded-for'], '127.0.0.1', 'not an address: the proxy\'s own');
    await request(edge.port(), { localAddress: '127.0.0.2', headers: { 'x-forwarded-for': '198.51.100.7' } });
    assert.equal(echo.seen[2].headers['x-forwarded-for'], '127.0.0.2', 'from anyone else the header is ignored');
    // The trusted proxy carries every visitor: it is not held to one connection.
    const a = net.connect(edge.port(), '127.0.0.1');
    await new Promise((r) => a.once('connect', r));
    assert.equal((await request(edge.port(), { headers: { 'x-forwarded-for': '198.51.100.8' } })).status, 200);
    a.destroy();
    // And the visitors behind it are limited one by one.
    for (let i = 0; i < 5; i++) await request(edge.port(), { headers: { 'x-forwarded-for': '198.51.100.20' } });
    assert.equal((await request(edge.port(), { headers: { 'x-forwarded-for': '198.51.100.20' } })).status, 429);
    assert.equal((await request(edge.port(), { headers: { 'x-forwarded-for': '198.51.100.21' } })).status, 200);
  });
});

test('its settings from the environment, and a start refused on anything malformed', () => {
  const d = edgeOptionsFromEnv({});
  assert.equal(d.port, 8081);
  assert.deepEqual(d.upstream, { host: 'app', port: 8443 });
  assert.deepEqual(d.trustedProxies, []);
  assert.equal(d.maxBodyBytes, 64 * 1024);
  assert.deepEqual(edgeOptionsFromEnv({ LIMINAL_EDGE_TRUSTED_PROXIES: '10.231.58.1, ::ffff:10.0.0.2' }).trustedProxies, ['10.231.58.1', '10.0.0.2']);
  assert.throws(() => edgeOptionsFromEnv({ LIMINAL_EDGE_PORT: 'x' }), /port number/);
  assert.throws(() => edgeOptionsFromEnv({ LIMINAL_EDGE_UPSTREAM: 'http://app:8443' }), /host:port/);
  assert.throws(() => edgeOptionsFromEnv({ LIMINAL_EDGE_UPSTREAM: 'app' }), /host:port/);
  assert.throws(() => edgeOptionsFromEnv({ LIMINAL_EDGE_TRUSTED_PROXIES: '10.0.0.0/8' }), /not an IP address/);
});
