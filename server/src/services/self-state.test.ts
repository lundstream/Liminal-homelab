// Item 38: the app's own patch state, shown as openly as a guest's: what runs, the scan of its own
// image by severity and place, and said plainly when the scan is stale, failed, or used an old database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { auditLog, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { parseSelfReport } from '../scanner/trivy';
import type { SelfVuln } from '../scanner/types';
import { readRunning, scanSelf, selfScanDue, selfState } from './self-state';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';

before(async () => {
  ctx = await createTestContext();
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
});
after(async () => {
  await app.close();
  await ctx.close();
});

const v = (vulnId: string, pkg: string, severity: SelfVuln['severity'], type: string, fixedVersion: string | null = null): SelfVuln => ({
  vulnId, pkg, installedVersion: '1.0', fixedVersion, severity, title: null, status: null, type, target: type === 'debian' ? 'debian 13.2' : 'Node.js',
});

test('before any scan: says it has not been scanned, and that what runs was not recorded', async () => {
  const s = await selfState(ctx);
  assert.equal(s.scan, null);
  assert.equal(s.verdict.tone, 'warn');
  assert.match(s.verdict.headline, /not been scanned yet/);
  assert.equal(s.running, null);
  assert.match(s.runningNote ?? '', /Not recorded: deploy\/update\.sh writes it/);
  assert.equal(s.commit, null, 'a test build has no commit');
  assert.equal(await selfScanDue(ctx), true);
});

test('what update.sh recorded is read, checked, and compared with the build', async () => {
  const file = ctx.cfg.runningStateFile;
  fs.writeFileSync(file, JSON.stringify({
    writtenAt: '2026-11-27T00:30:00Z', commit: 'abcdef1234567890abcdef1234567890abcdef12',
    containers: [
      { service: 'app', name: '/liminal-homelab-app-1', image: 'liminal-homelab:local', imageId: 'sha256:1111', repoDigests: [], started: '2026-11-27T00:29:00Z' },
      { service: 'db', name: '/liminal-homelab-db-1', image: 'postgres:18-alpine', imageId: 'sha256:2222', repoDigests: ['postgres@sha256:3333'], started: null },
      { service: 7, image: 'x' },
    ],
  }));
  const r = readRunning(file)!;
  assert.equal(r.containers.length, 2, 'a malformed entry is left out');
  assert.deepEqual(r.containers[1].repoDigests, ['postgres@sha256:3333']);
  ctx.cfg.build = { commit: '0123456789012345678901234567890123456789', builtAt: '2026-11-27T00:20:00Z' };
  const s = await selfState(ctx);
  assert.match(s.runningNote ?? '', /Recorded by an update for commit abcdef1, while this image was built from 0123456/);
  ctx.cfg.build = { commit: 'abcdef1234567890abcdef1234567890abcdef12', builtAt: null };
  assert.equal((await selfState(ctx)).runningNote, null, 'the same commit: no note');
  fs.writeFileSync(file, '{ not json');
  assert.equal(readRunning(file), null);
  fs.rmSync(file);
});

test('a scan of its own image: by severity and place, one row per CVE and package, the fixable ones named', async () => {
  ctx.scanner.self = {
    dbUpdatedAt: ctx.clock.now().toISOString(),
    vulnerabilities: [
      v('CVE-2026-0001', 'libssl3t64', 'CRITICAL', 'debian', '3.5.4-1~deb13u2'),
      v('CVE-2026-0002', 'tar', 'HIGH', 'node-pkg', '7.5.2'),
      v('CVE-2026-0002', 'tar', 'HIGH', 'node-pkg', '7.5.2'), // the same package found at a second path
      v('CVE-2026-0003', 'zlib1g', 'MEDIUM', 'debian'),
      v('CVE-2026-0004', 'golang.org/x/net', 'LOW', 'gobinary', '0.40.0'),
    ],
  };
  await scanSelf(ctx, null);
  const s = await selfState(ctx);
  assert.equal(s.scan!.ok, true);
  assert.deepEqual(s.scan!.counts, { CRITICAL: 1, HIGH: 1, MEDIUM: 1, LOW: 1, UNKNOWN: 0 });
  assert.deepEqual(s.scan!.byPlace.os, { CRITICAL: 1, HIGH: 0, MEDIUM: 1, LOW: 0, UNKNOWN: 0 });
  assert.equal(s.scan!.byPlace.dependencies.HIGH, 1);
  assert.equal(s.scan!.byPlace.other.LOW, 1);
  assert.deepEqual(s.scan!.findings.map((f) => f.vulnId), ['CVE-2026-0001', 'CVE-2026-0002', 'CVE-2026-0003', 'CVE-2026-0004']);
  assert.equal(s.verdict.tone, 'warn');
  assert.match(s.verdict.headline, /^1 critical and 1 high findings have a fix$/);
  assert.match(s.verdict.detail, /deploy\/update\.sh/);
  assert.equal(await selfScanDue(ctx), false);
});

test('a failed scan says so, and keeps the last good findings with their date', async () => {
  const good = (await selfState(ctx)).scan!.at;
  ctx.clock.advance(3600_000);
  ctx.scanner.self = new Error('Trivy failed (exit 1): --skip-db-update cannot be specified on the first run');
  await scanSelf(ctx, null);
  const s = await selfState(ctx);
  assert.equal(s.verdict.tone, 'bad');
  assert.match(s.verdict.headline, /The last scan of its own image failed/);
  assert.match(s.verdict.detail, /skip-db-update cannot be specified/);
  assert.match(s.verdict.detail, new RegExp(`from the scan of ${good.slice(0, 10)}`));
  assert.equal(s.scan!.from, good);
  assert.equal(s.scan!.counts.CRITICAL, 1, 'the earlier findings stay visible');
});

test('stale when older than two days; an old database is said too', async () => {
  ctx.scanner.self = { dbUpdatedAt: new Date(ctx.clock.now().getTime() - 10 * 86400_000).toISOString(), vulnerabilities: [] };
  await scanSelf(ctx, null);
  let s = await selfState(ctx);
  assert.match(s.verdict.headline, /^Trivy's database is 10 days old$/);
  assert.match(s.verdict.detail, /never downloads it/);
  ctx.clock.advance(3 * 86400_000);
  s = await selfState(ctx);
  assert.match(s.verdict.headline, /^The last scan of its own image is 3 days old$/);
  assert.equal(await selfScanDue(ctx), true);
  ctx.scanner.self = { dbUpdatedAt: ctx.clock.now().toISOString(), vulnerabilities: [v('CVE-2026-0009', 'perl-base', 'LOW', 'debian')] };
  await scanSelf(ctx, null);
  s = await selfState(ctx);
  assert.equal(s.verdict.tone, 'ok');
  assert.match(s.verdict.headline, /No critical or high findings/);
});

test('the API: read behind the sign-in; Scan now is audited', async () => {
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/self' })).statusCode, 401);
  // The clock moved days ahead above: sign in again.
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-liminal': '1' }, payload: { username: 'owner', password: 'correct horse battery' } });
  cookie = String(login.headers['set-cookie']).split(';')[0];
  const r = await app.inject({ method: 'GET', url: '/api/v1/self', headers: { cookie } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().version.length > 0, true);
  const before = ctx.scanner.selfScans;
  const p = await app.inject({ method: 'POST', url: '/api/v1/self/scan', headers: { cookie, 'x-liminal': '1' }, payload: {} });
  assert.equal(p.statusCode, 200);
  for (let i = 0; i < 50 && ctx.scanner.selfScans === before; i++) await new Promise((res) => setTimeout(res, 20));
  await new Promise((res) => setTimeout(res, 100));
  const [owner] = await ctx.db.select().from(users).where(eq(users.username, 'owner'));
  const rows = await ctx.db.select().from(auditLog).where(eq(auditLog.action, 'self.scan'));
  assert.ok(rows.some((x) => x.userId === owner.id));
});

test('a database error during a scan is logged, never an unhandled rejection (found in review)', async () => {
  const select = ctx.db.select.bind(ctx.db);
  (ctx.db as { select: unknown }).select = () => { throw new Error('the database is gone'); };
  try {
    await assert.doesNotReject(scanSelf(ctx, null));
  } finally {
    (ctx.db as { select: unknown }).select = select;
  }
  assert.ok(ctx.log.lines.some((l) => /own image scan could not be recorded/.test(l)));
});

test('Trivy\'s rootfs report: each finding with its result\'s type', () => {
  const out = parseSelfReport(JSON.stringify({
    Results: [
      { Target: 'debian 13.2', Class: 'os-pkgs', Type: 'debian', Vulnerabilities: [{ VulnerabilityID: 'CVE-1', PkgName: 'libc6', InstalledVersion: '2.41-12', FixedVersion: '2.41-12+deb13u1', Severity: 'HIGH' }] },
      { Target: 'Node.js', Class: 'lang-pkgs', Type: 'node-pkg', Vulnerabilities: [{ VulnerabilityID: 'GHSA-x', PkgName: 'tar', InstalledVersion: '7.4.3', FixedVersion: '', Severity: 'MODERATE' }] },
      { Target: 'usr/local/bin/trivy', Class: 'lang-pkgs', Type: 'gobinary' },
    ],
  }));
  assert.deepEqual(out.map((x) => [x.vulnId, x.type, x.severity, x.fixedVersion]), [['CVE-1', 'debian', 'HIGH', '2.41-12+deb13u1'], ['GHSA-x', 'node-pkg', 'MEDIUM', null]]);
});
