// Item 50: the certificate reader against real TLS servers on 127.0.0.1, with the committed fixture
// certificates (server/src/test/tls, made by make-fixtures.sh). It reads the certificate the server
// presents, with SNI for a name and none for an IP address, and the server receives no application
// data at all: the client writes nothing after the handshake and closes at once.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { readPeerCertificate } from './tls-cert';
import { certificateFromPem } from '../lib/x509';

const DIR = path.resolve(import.meta.dirname, '../test/tls');
const read = (f: string) => fs.readFileSync(path.join(DIR, f));

interface Seen { servername: string | false | null | undefined; bytes: number; closed: Promise<void> }
const seen: Seen[] = [];
const servers: net.Server[] = [];
const open = new Set<net.Socket>();
const handshakeErrors: string[] = [];

/** Every connection a test server takes, so the servers can be closed at the end whatever happened. */
function listen(server: net.Server): Promise<number> {
  server.on('connection', (raw: net.Socket) => { raw.on('error', () => undefined); open.add(raw); raw.once('close', () => open.delete(raw)); });
  servers.push(server);
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port)));
}

function serve(cert: string, key: string): Promise<number> {
  const secure = { cert: read(cert), key: read(key) };
  const server = tls.createServer({
    ...secure,
    // Called only when the client sends a server name (SNI).
    SNICallback: (name, cb) => cb(null, tls.createSecureContext(secure)),
  }, (s) => {
    const entry: Seen = { servername: s.servername, bytes: 0, closed: new Promise((r) => s.once('close', () => r())) };
    seen.push(entry);
    s.on('data', (d: Buffer) => { entry.bytes += d.length; });
    s.on('error', () => undefined);
  });
  server.on('tlsClientError', (err) => { handshakeErrors.push(err.message); });
  return listen(server);
}

/** Until every connection to the test servers has closed: the server's side of each one is recorded by then. */
async function quiet() {
  for (let i = 0; i < 150 && open.size; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(open.size, 0, 'every connection closed within 3 s');
}
beforeEach(async () => {
  await quiet();
  seen.length = 0;
  handshakeErrors.length = 0;
});

let longPort = 0;
let chainPort = 0;
before(async () => {
  longPort = await serve('long.pem', 'long.key');
  chainPort = await serve('expiring-chain.pem', 'expiring.key');
});
after(async () => {
  for (const s of open) s.destroy();
  for (const s of servers) await new Promise((r) => s.close(() => r(undefined)));
});

test('a self-signed certificate: its names, dates, issuer and fingerprint, read over a real handshake', async () => {
  const c = await readPeerCertificate({ host: '127.0.0.1', port: longPort });
  assert.equal(c.subject, 'long.test');
  assert.equal(c.issuer, 'long.test');
  assert.deepEqual(c.names, ['long.test', '127.0.0.1']);
  assert.equal(c.notBefore, '2026-01-01T00:00:00.000Z');
  assert.equal(c.notAfter, '2036-01-01T00:00:00.000Z');
  assert.equal(c.selfSigned, true, 'a self-signed leaf without keyCertSign is still self-signed');
  assert.equal(c.fingerprint256, new crypto.X509Certificate(read('long.pem')).fingerprint256);
  assert.deepEqual(certificateFromPem(read('long.pem')), c, 'the same as read from its file');
});

test('a certificate issued by a CA: the leaf of the chain, not self-signed, all its names', async () => {
  const c = await readPeerCertificate({ host: '127.0.0.1', port: chainPort });
  assert.equal(c.subject, 'expiring.test');
  assert.equal(c.issuer, 'Fixture Test CA, Test fixtures');
  assert.deepEqual(c.names, ['expiring.test', 'www.expiring.test', '127.0.0.1']);
  assert.equal(c.notAfter, '2026-12-10T00:00:00.000Z');
  assert.equal(c.selfSigned, false);
  assert.equal(certificateFromPem(read('expiring-chain.pem')).subject, 'expiring.test', 'a chain file: its first certificate');
});

test('the server receives no application data: the handshake completes, then the connection closes', async () => {
  await readPeerCertificate({ host: '127.0.0.1', port: longPort });
  await readPeerCertificate({ host: '127.0.0.1', port: chainPort });
  await quiet();
  // The server's side of each handshake completed (a connection cut halfway is a handshake error there).
  assert.deepEqual(handshakeErrors, []);
  assert.equal(seen.length, 2);
  await Promise.all(seen.map((s) => s.closed));
  assert.deepEqual(seen.map((s) => s.bytes), [0, 0], 'not one byte of application data');
  assert.deepEqual(seen.map((s) => s.servername), [false, false], 'no server name is sent for an IP address');
});

test('a host name is sent as SNI', async () => {
  // localhost resolves on this machine, without the network; the server listens on 127.0.0.1.
  const c = await readPeerCertificate({ host: 'localhost', port: longPort }).catch((e: Error) => e);
  if (c instanceof Error && /refused/.test(c.message)) return; // localhost is only ::1 here: nothing to learn
  assert.ok(!(c instanceof Error), String(c));
  await quiet();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].servername, 'localhost');
  assert.equal(seen[0].bytes, 0);
});

test('a refused port, a server that does not speak TLS and one that never answers each say so', async () => {
  const closed = await new Promise<number>((r) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => r(p));
    });
  });
  await assert.rejects(readPeerCertificate({ host: '127.0.0.1', port: closed }), /Connection refused on 127\.0\.0\.1:\d+/);

  const plainPort = await listen(net.createServer((s) => s.end('SSH-2.0-OpenSSH_9.6\r\n')));
  await assert.rejects(readPeerCertificate({ host: '127.0.0.1', port: plainPort }), (e: Error) => /^127\.0\.0\.1:\d+ does not answer with TLS$/.test(e.message));

  // A server that only speaks TLS 1.1: refused by the client's defaults, and said so, without OpenSSL's codes.
  const oldPort = await listen(tls.createServer({ cert: read('long.pem'), key: read('long.key'), minVersion: 'TLSv1', maxVersion: 'TLSv1.1', ciphers: 'DEFAULT@SECLEVEL=0' }));
  await assert.rejects(readPeerCertificate({ host: '127.0.0.1', port: oldPort }), (e: Error) => /^127\.0\.0\.1:\d+ offers only TLS older than 1\.2, which is not read$/.test(e.message));

  const silentPort = await listen(net.createServer(() => undefined));
  const t0 = Date.now();
  await assert.rejects(readPeerCertificate({ host: '127.0.0.1', port: silentPort, timeoutMs: 300 }), /No answer from 127\.0\.0\.1:\d+ within/);
  assert.ok(Date.now() - t0 < 3000, 'the timeout holds');
});
