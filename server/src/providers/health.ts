// Health checks that run from the executor's side: TCP port open, HTTP status.
// Command checks run on the target through its own provider.
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import type { CheckLine, HealthCheckDef } from './types';
import { redactSecrets, safeAddress } from '../lib/redact';

export function tcpCheck(host: string, port: number, timeoutMs = 5000): Promise<CheckLine> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean, detail: string) => {
      socket.destroy();
      resolve({ name: `TCP ${host}:${port}`, ok, detail });
    };
    socket.setTimeout(timeoutMs, () => done(false, 'timed out'));
    socket.once('connect', () => done(true, 'port open'));
    socket.once('error', (e) => done(false, e.message));
  });
}

export function httpCheck(url: string, expectStatus: number, opts: { timeoutMs?: number; insecureTls?: boolean } = {}): Promise<CheckLine> {
  // Item 65b: the check is named by its address without a user part or query values, wherever the name goes (the job
  // log, the step's output, the text export, a mail).
  const name = `HTTP ${safeAddress(url)}`;
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      resolve({ name, ok: false, detail: 'invalid URL' });
      return;
    }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', timeout: opts.timeoutMs ?? 10_000, rejectUnauthorized: !opts.insecureTls }, (res) => {
      res.resume();
      const ok = res.statusCode === expectStatus;
      resolve({ name, ok, detail: `status ${res.statusCode}${ok ? '' : `, expected ${expectStatus}`}` });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (e) => resolve({ name, ok: false, detail: redactSecrets(e.message) }));
    req.end();
  });
}

/** Runs TCP and HTTP checks; returns the command checks for the provider to run. */
export async function runRemoteChecks(host: string, checks: HealthCheckDef[]): Promise<{ lines: CheckLine[]; commands: Extract<HealthCheckDef, { kind: 'command' }>[] }> {
  const lines: CheckLine[] = [];
  const commands: Extract<HealthCheckDef, { kind: 'command' }>[] = [];
  for (const c of checks) {
    if (c.kind === 'tcp') lines.push(await tcpCheck(c.host || host, c.port, c.timeoutMs));
    else if (c.kind === 'http') lines.push(await httpCheck(c.url, c.expectStatus, c));
    else commands.push(c);
  }
  return { lines, commands };
}
