// Item 44 (D-206): in the demo the process may open exactly one kind of connection, to its own
// database. Everything else (a TCP or TLS socket, fetch, an SSH session, a DNS lookup of another
// name, a UDP socket, a child process) is refused here, below every library, so no code path of the
// app can reach a real machine or the internet from the demo, whatever a route or module does.
import net from 'node:net';
import dns from 'node:dns';
import dgram from 'node:dgram';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

export const DEMO_REFUSED = 'The demo makes no outside connection: only its own database is allowed';

export interface AllowedEndpoint {
  host: string;
  port: number;
}

/** Host and port of a postgres:// URL, the one endpoint the demo may reach. */
export function databaseEndpoint(url: string): AllowedEndpoint {
  const u = new URL(url);
  return { host: u.hostname, port: Number(u.port || 5432) };
}

interface Restore {
  (): void;
}

/** What a socket's connect() arguments ask for: a host and port, or a local path. */
function target(args: unknown[]): { host: string; port: number } | { path: string } | null {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (first && typeof first === 'object') {
    const o = first as { host?: string; port?: number | string; path?: string };
    if (o.path) return { path: String(o.path) };
    return { host: o.host ?? 'localhost', port: Number(o.port) };
  }
  if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))) {
    return { host: typeof args[1] === 'string' ? args[1] : 'localhost', port: Number(first) };
  }
  if (typeof first === 'string') return { path: first };
  return null;
}

/**
 * Installs the guard. Returns a function that removes it (tests only; the demo never removes it).
 * A refused socket fails the way an unreachable address fails: with an error event, never a throw
 * from connect(), so a caller's own error handling takes over.
 */
export function installNetworkGuard(allowed: AllowedEndpoint[], onRefuse: (what: string) => void = () => undefined): Restore {
  const allowedHosts = new Set(allowed.map((a) => a.host.toLowerCase()));
  const ok = (host: string, port: number) => allowed.some((a) => a.host.toLowerCase() === host.toLowerCase() && a.port === port);
  const refusal = (what: string) => {
    onRefuse(what);
    const err = new Error(`${DEMO_REFUSED} (refused: ${what})`) as NodeJS.ErrnoException;
    err.code = 'EDEMO';
    return err;
  };

  const proto = net.Socket.prototype as unknown as { connect: (...a: unknown[]) => net.Socket };
  const realConnect = proto.connect;
  proto.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const t = target(args);
    const what = !t ? 'a socket' : 'path' in t ? `local socket ${t.path}` : `${t.host}:${t.port}`;
    if (t && !('path' in t) && ok(t.host, t.port)) return realConnect.apply(this, args);
    const err = refusal(what);
    process.nextTick(() => this.destroy(err));
    return this;
  };

  // A lookup that asks no DNS server: an IP literal (the listen address 0.0.0.0), localhost, the database.
  const noQuery = (hostname: string) => net.isIP(String(hostname)) !== 0 || String(hostname).toLowerCase() === 'localhost' || allowedHosts.has(String(hostname).toLowerCase());
  const realLookup = dns.lookup;
  const realPromiseLookup = dns.promises.lookup;
  const guardedLookup = function (hostname: string, ...rest: unknown[]) {
    if (noQuery(hostname)) return (realLookup as (...a: unknown[]) => unknown)(hostname, ...rest);
    const cb = rest.find((r) => typeof r === 'function') as ((e: Error) => void) | undefined;
    const err = refusal(`DNS lookup of ${hostname}`);
    if (cb) process.nextTick(() => cb(err));
    return undefined;
  };
  (dns as unknown as { lookup: unknown }).lookup = guardedLookup;
  (dns.promises as unknown as { lookup: unknown }).lookup = async (hostname: string, ...rest: unknown[]) => {
    if (noQuery(hostname)) return (realPromiseLookup as (...a: unknown[]) => unknown)(hostname, ...rest);
    throw refusal(`DNS lookup of ${hostname}`);
  };

  const realCreateSocket = dgram.createSocket;
  (dgram as unknown as { createSocket: unknown }).createSocket = () => {
    throw refusal('a UDP socket');
  };

  const cp = childProcess as unknown as Record<string, unknown>;
  const spawners = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];
  const realSpawners = Object.fromEntries(spawners.map((k) => [k, cp[k]]));
  for (const k of spawners) {
    cp[k] = (file: unknown) => {
      throw refusal(`starting a program (${String(file).split(/\s/)[0]})`);
    };
  }

  // Named ESM imports of these built-ins (`import { spawn } from ...`) see the change only after this.
  syncBuiltinESMExports();
  return () => {
    proto.connect = realConnect;
    (dns as unknown as { lookup: unknown }).lookup = realLookup;
    (dns.promises as unknown as { lookup: unknown }).lookup = realPromiseLookup;
    (dgram as unknown as { createSocket: unknown }).createSocket = realCreateSocket;
    for (const k of spawners) cp[k] = realSpawners[k];
    syncBuiltinESMExports();
  };
}
