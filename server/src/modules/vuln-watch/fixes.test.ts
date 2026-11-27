// Item 47 end to end: which CVEs each pending update fixes, from a fake Debian tracker, Ubuntu notices
// and Microsoft update guide on 127.0.0.1 that answer with excerpts of their real answers of
// 27 November 2026 (fixtures/), CISA's catalogue marking the known exploited ones; nothing fetched
// before the owner confirms each source; caching; and what the core makes of it (the machine's
// updates, the overview, the Status page, the ring's fast track).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../../test/helpers';
import { addFakeTarget } from '../../test/fixtures';
import { moduleRecords, pendingUpdates, settings, updateFixes, users } from '../../db/schema';
import { buildApp } from '../../http/app';
import { ensureSetupToken } from '../../auth/sessions';
import { collectAllStates } from '../../services/state';
import { computeStatus } from '../../services/status';
import { machineStatus } from '../../services/machine-status';
import { createRing, evaluateAll, setTargetRing, updateRing } from '../../services/rings';
import { timing, vulnWatch } from './index';
import { compareDebian } from './dpkg-version';
import { debianFixed, fixesFor, parseUbuntuNotices, type DebianCache, type UbuntuCache } from './fixes';
import type { ModuleMachineUpdates } from '../api';
import type { TargetRow } from '../../services/targets';

const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');
const LAST_MODIFIED = 'Fri, 27 Nov 2026 00:32:33 GMT';
const KEV = JSON.stringify({
  catalogVersion: '2026.11.25',
  vulnerabilities: [
    { cveID: 'CVE-2026-9076', dateAdded: '2026-11-20', vulnerabilityName: 'OpenSSL test entry' },
    { cveID: 'CVE-2026-102869', dateAdded: '2026-11-21', vulnerabilityName: '.NET test entry' },
  ],
});
let calls: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
let server: http.Server;
let base = '';
let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId = '';
let deb01: TargetRow;
let ubu01: TargetRow;
let win01: TargetRow;

function answer(url: URL, headers: http.IncomingHttpHeaders): { status: number; body: string; headers?: Record<string, string> } {
  if (url.pathname === '/sites/default/files/feeds/known_exploited_vulnerabilities.json') return { status: 200, body: KEV };
  if (url.pathname === '/tracker/data/json') {
    if (headers['if-modified-since'] === LAST_MODIFIED) return { status: 304, body: '' };
    return { status: 200, body: fixture('debian-tracker-excerpt.json'), headers: { 'last-modified': LAST_MODIFIED } };
  }
  if (url.pathname === '/security/notices.json') {
    if (url.searchParams.get('release') !== 'noble' || url.searchParams.get('offset') !== '0') return { status: 200, body: '{"notices":[],"offset":20,"limit":20}' };
    return { status: 200, body: fixture('ubuntu-notices-noble-excerpt.json') };
  }
  if (url.pathname === '/cvrf/v3.0/updates') return { status: 200, body: fixture('msrc-updates-excerpt.json') };
  if (url.pathname === '/cvrf/v3.0/cvrf/2026-Nov') return { status: 200, body: fixture('msrc-2026-Nov-excerpt.json') };
  if (url.pathname === '/cvrf/v3.0/cvrf/2026-Oct') return { status: 200, body: fixture('msrc-2026-Oct-excerpt.json') };
  if (url.pathname === '/cvrf/v3.0/cvrf/2026-Sep') return { status: 200, body: '{"Vulnerability":[]}' };
  return { status: 404, body: '' };
}

const pkg = (name: string, from: string, to: string, src?: [string, string, string]) => ({
  name, currentVersion: from, newVersion: to, security: true, severity: null,
  ...(src ? { source: { name: src[0], version: src[1], currentVersion: src[2] } } : {}),
});

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    calls.push({ url: `${url.pathname}${url.search}`, headers: req.headers });
    const r = answer(url, req.headers);
    res.statusCode = r.status;
    res.setHeader('content-type', 'application/json');
    for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
    res.end(r.body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  ctx = await createTestContext({}, [], [vulnWatch]);
  ctx.clock.set(new Date('2026-11-27T08:00:00Z'));
  timing.sleep = async (ms: number) => { ctx.clock.advance(ms); };
  await ctx.db.insert(settings).values({ key: 'modules.enabled', value: { 'vuln-watch': true } });
  await ctx.modules.start();
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;

  ctx.world.host('deb01', 'linux').updates = [
    pkg('libssl3t64', '3.5.1-1', '3.5.7-1~deb13u3', ['openssl', '3.5.7-1~deb13u3', '3.5.1-1']),
    pkg('bsdutils', '1:2.41-5', '1:2.41.5-0+deb13u1', ['util-linux', '2.41.5-0+deb13u1', '2.41-5']),
    pkg('zlib1g', '1:1.3.dfsg+really1.3.1-1+deb13u1', '1:1.3.dfsg+really1.3.1-1+deb13u2', ['zlib', '1:1.3.dfsg+really1.3.1-1+deb13u2', '1:1.3.dfsg+really1.3.1-1+deb13u1']),
    pkg('base-files', '13.8', '13.8+deb13u8', ['base-files', '13.8+deb13u8', '13.8']),
  ];
  const ubu = ctx.world.host('ubu01', 'linux');
  ubu.os = { id: 'ubuntu', version: '24.04', name: 'Ubuntu 24.04.3 LTS', codename: 'noble' };
  ubu.updates = [pkg('libxi6', '2:1.8.1-1', '2:1.8.1-1ubuntu0.1'), pkg('bash', '5.2.21-2ubuntu4', '5.2.21-2ubuntu4.1')];
  ctx.world.host('win01', 'windows').updates = ['KB5131080', 'KB5127690', 'KB890830'].map((kb) => ({ name: kb, currentVersion: null, newVersion: kb, security: true, severity: null, advisories: [kb], cves: [] }));
  deb01 = await addFakeTarget(ctx, userId, 'linux', 'deb01');
  ubu01 = await addFakeTarget(ctx, userId, 'linux', 'ubu01');
  win01 = await addFakeTarget(ctx, userId, 'windows', 'win01');
  await collectAllStates(ctx);
});
after(async () => {
  server.close();
  await app.close();
  await ctx.close();
});

const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });
const fetchTask = () => ctx.modules.tasks().find((t) => t.name === 'module:vuln-watch:fetch')!;
const fixOf = async (targetId: string, name: string) => {
  const [u] = await ctx.db.select().from(pendingUpdates).where(eq(pendingUpdates.targetId, targetId));
  const all = await ctx.db.select().from(pendingUpdates).where(eq(pendingUpdates.targetId, targetId));
  const row = all.find((x) => x.name === name) ?? u;
  return (await ctx.db.select().from(updateFixes).where(eq(updateFixes.pendingUpdateId, row.id)))[0] ?? null;
};

test('Debian\'s version order, as dpkg has it', () => {
  const lt = (a: string, b: string) => assert.ok(compareDebian(a, b) < 0, `${a} < ${b}`);
  lt('3.5.1-1', '3.5.4-1~deb13u1');
  lt('3.5.4-1~deb13u1', '3.5.4-1');
  lt('1.0~rc1', '1.0');
  lt('6.12.41-1', '6.12.57-1');
  lt('1:9.20.11-4', '1:9.20.30-1~deb13u1');
  lt('5.2.37-2', '5.2.37-2+b5');
  lt('2.42-4ubuntu2.9', '2.42-4ubuntu2.11');
  lt('2.41.5-0+deb13u1', '1:2.41-5');
  lt('1.0', '1.0a');
  assert.equal(compareDebian('0:1.0-1', '1.0-1'), 0);
});

test('the parsers keep only what a source says: resolved fixes in a release, binary packages of a notice', () => {
  const deb = JSON.parse(fixture('debian-tracker-excerpt.json'));
  assert.deepEqual(debianFixed(deb['util-linux'], 'trixie').map(([c]) => c).sort(), ['CVE-2026-53613', 'CVE-2026-53614', 'CVE-2026-53615']);
  assert.deepEqual(debianFixed(deb.openssl, 'no-such-release'), []);
  const n = parseUbuntuNotices(fixture('ubuntu-notices-noble-excerpt.json'), 'noble');
  assert.deepEqual(n.map((x) => x.id), ['USN-9214-1', 'USN-9213-1']);
  assert.equal(n[1].packages.libxi6, '2:1.8.1-1ubuntu0.1');
  assert.equal(n[0].packages.binutils, '2.42-4ubuntu2.11', 'a binary package with the version that fixes it');
  assert.equal(n[0].cves.length, 19);
});

test('names like constructor or __proto__ from a machine or a source find nothing and stop nothing (review, item 51)', () => {
  const machine = (os: { id: string; codename: string }, updates: Array<Record<string, unknown>>) => ({
    targetId: 't', targetName: 'x', kind: 'linux', os: { ...os, version: '13' }, packageManager: 'apt', collectedAt: null, updates,
  }) as unknown as ModuleMachineUpdates;
  const update = (name: string, source?: string) => ({
    id: name, name, currentVersion: '1.0-1', newVersion: '1.0-2', cves: [], ...(source ? { source: { name: source, version: '1.0-2', currentVersion: '1.0-1' } } : {}),
  });
  const debian: DebianCache = JSON.parse('{"fetchedAt":"2026-11-27T00:00:00Z","lastModified":null,"releases":{"trixie":{"openssl":[["CVE-2026-0001","1.0-2"]]}}}');
  const ubuntu: Record<string, UbuntuCache> = JSON.parse('{"noble":{"fetchedAt":"2026-11-27T00:00:00Z","notices":[{"id":"USN-1-1","published":"2026-11-01T00:00:00Z","packages":{"libxi6":"1.0-2"},"cves":["CVE-2026-0002"]}]}}');
  const data = { debian, ubuntu, msrc: [] };
  const deb = machine({ id: 'debian', codename: 'trixie' }, []);
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(fixesFor(deb, update('x', name) as never, data), null, `a source package named ${name}`);
    assert.equal(fixesFor(machine({ id: 'debian', codename: name }, []), update('libssl3t64', 'openssl') as never, data), null, `a release named ${name}`);
    assert.equal(fixesFor(machine({ id: 'ubuntu', codename: name }, []), update('libxi6') as never, data), null, `an Ubuntu release named ${name}`);
    assert.deepEqual(fixesFor(machine({ id: 'ubuntu', codename: 'noble' }, []), update(name) as never, data)?.cves, [], `an Ubuntu package named ${name}`);
  }
  // The real names still work beside them.
  assert.deepEqual(fixesFor(deb, update('libssl3t64', 'openssl') as never, data)?.cves, ['CVE-2026-0001']);
  assert.deepEqual(fixesFor(machine({ id: 'ubuntu', codename: 'noble' }, []), update('libxi6') as never, data)?.cves, ['CVE-2026-0002']);
  // A notice that names a package "__proto__" keeps it as a name and changes no prototype.
  const notices = parseUbuntuNotices(JSON.stringify({ notices: [{ id: 'USN-2-1', published: '2026-11-02T00:00:00', cves_ids: ['CVE-2026-0003'], release_packages: { noble: [{ name: '__proto__', version: '1.0-2' }, { name: 'libxi6', version: '1.0-2' }] } }] }), 'noble');
  assert.deepEqual(Object.keys(notices[0].packages).sort(), ['__proto__', 'libxi6']);
  assert.equal(Object.getPrototypeOf(notices[0].packages), null);
  assert.equal(({} as Record<string, unknown>).version, undefined, 'no prototype was touched');
  // The tracker's entries for a release named like an Object method are not found either.
  assert.deepEqual(debianFixed({ 'CVE-2026-0004': { releases: { trixie: { status: 'resolved', fixed_version: '1.0-2' } } } }, 'constructor'), []);
});

test('nothing is fetched for the fixes until each source is confirmed', async () => {
  await fetchTask().run(ctx);
  assert.equal(calls.length, 0);
  assert.equal((await ctx.db.select().from(updateFixes)).length, 0);
});

test('with the sources confirmed: what each pending update fixes, and which of it is known exploited', async () => {
  for (const name of ['kev', 'debian', 'ubuntu', 'msrc']) {
    assert.equal((await call('PUT', `/api/v1/modules/vuln-watch/endpoints/${name}`, { url: base })).statusCode, 200, name);
  }
  await fetchTask().run(ctx);
  const ssl = await fixOf(deb01.id, 'libssl3t64');
  assert.deepEqual(ssl.cves, ['CVE-2026-77696', 'CVE-2026-84782', 'CVE-2026-84784', 'CVE-2026-9076']);
  assert.deepEqual(ssl.kev, ['CVE-2026-9076']);
  assert.equal(ssl.source, 'Debian security tracker');
  assert.deepEqual((await fixOf(deb01.id, 'bsdutils')).cves, ['CVE-2026-53613', 'CVE-2026-53614', 'CVE-2026-53615'], 'by its source package util-linux, not by its own name');
  assert.equal(await fixOf(deb01.id, 'zlib1g'), null, 'the installed version already has the fix');
  assert.equal(await fixOf(deb01.id, 'base-files'), null, 'nothing known: nothing said');
  const xi = await fixOf(ubu01.id, 'libxi6');
  assert.equal(xi.source, 'Ubuntu security notices');
  assert.equal(xi.cves.length, 4);
  assert.equal(await fixOf(ubu01.id, 'bash'), null);
  const cu = await fixOf(win01.id, 'KB5131080');
  assert.deepEqual(cu.cves, ['CVE-2026-100223', 'CVE-2026-102200', 'CVE-2026-102219']);
  assert.equal(cu.source, 'Microsoft Security Update Guide');
  assert.deepEqual((await fixOf(win01.id, 'KB5127690')).kev, ['CVE-2026-102869']);
  assert.equal(await fixOf(win01.id, 'KB890830'), null);
  // One request each; the tracker's 90 MB file is asked for once.
  assert.equal(calls.filter((c) => c.url === '/tracker/data/json').length, 1);
  assert.deepEqual(calls.filter((c) => c.url.startsWith('/cvrf')).map((c) => c.url), ['/cvrf/v3.0/updates', '/cvrf/v3.0/cvrf/2026-Nov', '/cvrf/v3.0/cvrf/2026-Oct', '/cvrf/v3.0/cvrf/2026-Sep']);
});

test('from the cache the same day; the next day only what changed, the tracker with If-Modified-Since', async () => {
  const before = calls.length;
  await fetchTask().run(ctx);
  assert.equal(calls.filter((c) => !c.url.includes('known_exploited')).length - calls.slice(0, before).filter((c) => !c.url.includes('known_exploited')).length, 0, 'nothing asked again the same day');
  ctx.clock.advance(21 * 3_600_000);
  const from = calls.length;
  await fetchTask().run(ctx);
  const next = calls.slice(from).map((c) => c.url);
  assert.ok(next.includes('/tracker/data/json'));
  assert.equal(calls.slice(from).find((c) => c.url === '/tracker/data/json')!.headers['if-modified-since'], LAST_MODIFIED);
  assert.ok(next.includes('/cvrf/v3.0/updates'));
  assert.ok(!next.some((u) => u.startsWith('/cvrf/v3.0/cvrf/')), 'an unchanged monthly document is not fetched again');
  assert.deepEqual((await fixOf(deb01.id, 'libssl3t64')).kev, ['CVE-2026-9076'], 'still known');
});

test('the core: the machine\'s updates, the overview, the Status page', async () => {
  const ups = (await call('GET', `/api/v1/targets/${deb01.id}/updates`)).json().updates as Array<{ name: string; fixes: { cves: string[]; kev: string[]; source: string; fetchedAt: string } | null }>;
  const ssl = ups.find((u) => u.name === 'libssl3t64')!;
  assert.deepEqual(ssl.fixes?.kev, ['CVE-2026-9076']);
  assert.match(String(ssl.fixes?.fetchedAt), /^2026-11-2/);
  assert.equal(ups.find((u) => u.name === 'base-files')!.fixes, null);
  const status = await computeStatus(ctx);
  const line = status.items.find((i) => i.key === 'kev_waiting')!;
  assert.equal(line.title, '2 machines have a known exploited vulnerability waiting');
  assert.match(line.detail, /deb01 \(CVE-2026-9076\)/);
  assert.match(line.detail, /win01 \(CVE-2026-102869\)/);
  assert.match(line.detail, /Debian security tracker/);
  const rows = (await machineStatus(ctx)).rows;
  const row = rows.find((r) => r.name === 'deb01')!;
  assert.ok(row.reasons.some((r) => r.label === 'Exploited CVE waiting' && /CVE-2026-9076/.test(r.text) && r.when === 'fetched'));
  assert.ok(!rows.find((r) => r.name === 'ubu01')!.reasons.some((r) => r.label === 'Exploited CVE waiting'), 'CVEs without one known exploited are not a problem by themselves');
  const list = (await call('GET', '/api/v1/update-fixes')).json().machines as Array<{ targetName: string; kev: string[] }>;
  assert.deepEqual(list.map((m) => m.targetName), ['deb01', 'win01', 'ubu01'], 'known exploited first');
});

test('a ring may let known exploited fixes skip its waiting days; off by default', async () => {
  const ring = await createRing(ctx, userId, { name: 'Slow', delayDays: 7, deadlineDays: 30, mode: 'automatic', window: { days: [], start: '02:00', durationMinutes: 120 } });
  assert.equal(ring.fastKev, false);
  await setTargetRing(ctx, userId, deb01.id, ring.id);
  await setTargetRing(ctx, userId, ubu01.id, ring.id);
  const ev = async (id: string) => (await evaluateAll(ctx)).find((s) => s.id === id)!.evaluation;
  assert.equal((await ev(deb01.id)).status, 'waiting', 'the delay holds while the setting is off');
  await updateRing(ctx, userId, ring.id, { fastKev: true });
  const e = await ev(deb01.id);
  assert.equal(e.status, 'due');
  assert.deepEqual(e.due.map((u) => u.name), ['libssl3t64'], 'only the known exploited fix comes early');
  assert.equal(e.deadline?.getTime(), e.waiting.concat(e.due).reduce((m, u) => Math.min(m, u.firstSeenAt.getTime() + 30 * 86_400_000), Infinity), 'the deadline is unchanged');
  assert.equal((await ev(ubu01.id)).status, 'waiting', 'CVEs that are not known exploited wait as before');
  const res = await call('PUT', `/api/v1/rings/${ring.id}`, { fastKev: 'yes' });
  assert.ok(res.statusCode >= 400);
});
