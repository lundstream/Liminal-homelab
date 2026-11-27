// Item 32 end to end: the vulnerability watch on the fake homelab, with a fake NVD and a fake
// CISA on 127.0.0.1 that answer with responses recorded from the real ones (fixtures/). Nothing is
// fetched before the owner confirms a source; the NVD's rate limit is kept; the key stays sealed
// and is put into the header by the core; a source that is down leaves the cache in use.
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
import { seedDemoWorld } from '../../providers/fake/world';
import { findings, pendingUpdates, settings, users, vulnRatings } from '../../db/schema';
import { buildApp } from '../../http/app';
import { ensureSetupToken } from '../../auth/sessions';
import { discoverAll } from '../../services/inventory';
import { timing, vulnWatch } from './index';
import { SPACING_MS } from './service';
import type { TargetRow } from '../../services/targets';

const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');
interface Call { url: string; headers: http.IncomingHttpHeaders; at: number }
let calls: Call[] = [];
let down = new Set<string>();
let server: http.Server;
let base = '';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let host: TargetRow;
let docker01: TargetRow;
const sleeps: number[] = [];

const MOD = '/api/v1/modules/vuln-watch';
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

/** Answers like the NVD's CVE API 2.0 and CISA's feed, from recorded responses. */
function answer(url: URL): { status: number; body: string } {
  if (url.pathname === '/sites/default/files/feeds/known_exploited_vulnerabilities.json') {
    return down.has('kev') ? { status: 503, body: 'down for maintenance' } : { status: 200, body: fixture('kev-excerpt.json') };
  }
  if (url.pathname !== '/rest/json/cves/2.0') return { status: 404, body: '' };
  if (down.has('nvd')) return { status: 503, body: '' };
  const id = url.searchParams.get('cveId');
  if (id === 'CVE-2024-3094') return { status: 200, body: fixture('nvd-cve-2024-3094.json') };
  if (id === 'CVE-2023-44487') return { status: 200, body: fixture('nvd-cve-2023-44487.json') };
  if (id === 'CVE-2026-0002') {
    return { status: 200, body: JSON.stringify({ vulnerabilities: [{ cve: { id, vulnStatus: 'Rejected', descriptions: [{ lang: 'en', value: '** REJECT ** Duplicate.' }] } }] }) };
  }
  if (id) return { status: 200, body: '{"resultsPerPage":0,"startIndex":0,"totalResults":0,"vulnerabilities":[]}' };
  const sev = url.searchParams.get('cvssV3Severity');
  if (!sev) return { status: 200, body: fixture('nvd-count-week.json') };
  if (sev === 'CRITICAL') return { status: 200, body: fixture('nvd-count-week-critical.json') };
  return { status: 200, body: JSON.stringify({ resultsPerPage: 1, startIndex: 0, totalResults: { HIGH: 94, MEDIUM: 120, LOW: 7 }[sev] ?? 0, vulnerabilities: [] }) };
}

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    calls.push({ url: `${url.pathname}${url.search}`, headers: req.headers, at: ctx.clock.now().getTime() });
    const r = answer(url);
    res.statusCode = r.status;
    res.setHeader('content-type', 'application/json');
    res.end(r.body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  ctx = await createTestContext({}, [], [vulnWatch]);
  seedDemoWorld(ctx.world);
  ctx.clock.set(new Date('2026-11-26T08:00:00Z'));
  // The NVD's spacing, on the fake clock: waiting moves it, and every wait is recorded.
  timing.sleep = async (ms: number) => { sleeps.push(ms); ctx.clock.advance(ms); };
  await ctx.db.insert(settings).values({ key: 'modules.enabled', value: { 'vuln-watch': true } });
  await ctx.modules.start();
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  const userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  host = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);

  // What the core already knows, as its scanner and state collection write it.
  const now = ctx.clock.now();
  const seen = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const f = (targetId: string, subject: string, source: string, vulnId: string, pkg: string, severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW', fixedVersion: string | null, days: number, title: string | null = null) => ({
    targetId, subject, source, vulnId, pkg, installedVersion: '1.0', fixedVersion, severity, fixAvailable: !!fixedVersion, title, firstSeenAt: seen(days), lastSeenAt: now,
  });
  await ctx.db.insert(findings).values([
    f(host.id, 'web', 'trivy', 'CVE-2023-44487', 'nghttp2', 'HIGH', '1.57.0', 3, 'nghttp2: HTTP/2 Rapid Reset'),
    f(host.id, 'api', 'trivy', 'CVE-2023-44487', 'nghttp2', 'HIGH', '1.57.0', 10, 'nghttp2: HTTP/2 Rapid Reset'),
    f(host.id, 'db', 'trivy', 'CVE-2024-3094', 'xz-utils', 'CRITICAL', '5.6.1+really5.4.5', 1, 'xz: backdoor'),
    f(host.id, 'db', 'trivy', 'CVE-2026-0001', 'busybox', 'MEDIUM', null, 20, 'busybox: something'),
    f(host.id, 'db', 'trivy', 'CVE-2026-0002', 'busybox', 'LOW', null, 20),
    f(docker01.id, '', 'apt', 'security-update:openssl', 'openssl', 'HIGH', '3.5.4-1~deb13u2', 2, 'Security update for openssl'),
  ]);
  await ctx.db.insert(pendingUpdates).values([
    { targetId: host.id, subject: 'web', name: 'web', newVersion: 'sha256:1111', firstSeenAt: now, lastSeenAt: now },
    { targetId: docker01.id, subject: '', name: 'openssl', newVersion: '3.5.4-1~deb13u2', currentVersion: '3.5.1-1', security: true, firstSeenAt: now, lastSeenAt: now },
  ]);
});
after(async () => {
  server.close();
  await app.close();
  await ctx.close();
});

const fetchTask = () => ctx.modules.tasks().find((t) => t.name === 'module:vuln-watch:fetch')!;
const nvdCalls = () => calls.filter((c) => c.url.startsWith('/rest/json/cves/2.0'));

test('Settings, Modules shows the addresses it needs before it is switched on', async () => {
  const m = (await call('GET', '/api/v1/modules')).json().modules.find((x: { manifest: { id: string } }) => x.manifest.id === 'vuln-watch');
  assert.deepEqual(m.manifest.network.map((n: { name: string; url: string }) => `${n.name} ${n.url}`), ['nvd https://services.nvd.nist.gov', 'kev https://www.cisa.gov', 'debian https://security-tracker.debian.org', 'ubuntu https://ubuntu.com', 'msrc https://api.msrc.microsoft.com']);
  assert.ok(m.manifest.network.every((n: { purpose: string }) => n.purpose.length > 40), 'each says what it fetches');
  assert.deepEqual(m.manifest.permissions, ['findings.read', 'findings.rate', 'targets.read', 'net.endpoints', 'ui.overview', 'updates.read', 'updates.annotate']);
  assert.deepEqual(m.pages, [{ path: '', title: 'Vulnerability watch', nav: true, group: 'machines' }]);
});

test('nothing is fetched until the owner confirms a source', async () => {
  const s = (await call('GET', `${MOD}/sources`)).json();
  assert.deepEqual(s.sources.map((x: { name: string; confirmed: unknown }) => [x.name, x.confirmed]), [['nvd', null], ['kev', null], ['debian', null], ['ubuntu', null], ['msrc', null]]);
  assert.equal((await call('POST', `${MOD}/refresh`)).statusCode, 400);
  await fetchTask().run(ctx);
  assert.equal(calls.length, 0, 'not one request');
  const card = (await call('GET', '/api/v1/overview/cards')).json().cards.find((c: { module: string }) => c.module === 'vuln-watch');
  assert.equal(card.headline, 'No source confirmed yet');
});

test('the catalogue of known exploited vulnerabilities, once a day', async () => {
  assert.equal((await call('PUT', '/api/v1/modules/vuln-watch/endpoints/kev', { url: base })).statusCode, 200);
  await fetchTask().run(ctx);
  assert.deepEqual(calls.map((c) => c.url), ['/sites/default/files/feeds/known_exploited_vulnerabilities.json']);
  await fetchTask().run(ctx);
  assert.equal(calls.length, 1, 'fresh: not fetched again the same day');
  const w = (await call('GET', `${MOD}/world`)).json();
  assert.equal(w.kev.total, 8);
  assert.equal(w.kev.version, '2026.11.25');
  assert.equal(w.weeks.at(-1).kev, 6, 'six added on 25 November, in this week');
  assert.equal(w.weeks.at(-1).total, null, 'no NVD counts yet');
});

test('weekly counts from the NVD, spaced for its rate limit, newest weeks first, then the CVEs here', async () => {
  calls = [];
  assert.equal((await call('PUT', '/api/v1/modules/vuln-watch/endpoints/nvd', { url: base })).statusCode, 200);
  await fetchTask().run(ctx);
  // 36 requests a run without a key: the 3 newest weeks (15), the 4 CVEs here, then 3 more weeks.
  assert.equal(nvdCalls().length, 15 + 4 + 15);
  assert.match(nvdCalls()[15].url, /cveId=CVE-/, 'the CVEs here come before the older weeks');
  const gaps = nvdCalls().slice(1).map((c, i) => c.at - nvdCalls()[i].at);
  assert.ok(gaps.every((g) => g >= SPACING_MS.withoutKey), `at least ${SPACING_MS.withoutKey} ms between NVD requests (got ${Math.min(...gaps)})`);
  assert.match(nvdCalls()[0].url, /pubStartDate=2026-11-23T00:00:00.000&pubEndDate=2026-11-29T23:59:59.999&resultsPerPage=1/);
  assert.equal(nvdCalls()[0].headers.apikey, undefined, 'no key set, none sent');
  let w = (await call('GET', `${MOD}/world`)).json();
  assert.equal(w.weeks.filter((x: { total: number | null }) => x.total !== null).length, 6);
  assert.deepEqual(w.weeks.at(-1).counts, { CRITICAL: 5, HIGH: 94, MEDIUM: 120, LOW: 7 });
  assert.equal(w.weeks.at(-1).unscored, 4601 - 226, 'no v3 rating at the NVD');
  // The page states the rated share from the data, not a guess about later (D-192).
  assert.deepEqual(w.rated, { rated: 6 * 226, total: 6 * 4601, weeks: 6 });

  calls = [];
  await fetchTask().run(ctx);
  assert.equal(nvdCalls().length, 6 * 5, 'the 6 older weeks; the CVEs are cached');
  w = (await call('GET', `${MOD}/world`)).json();
  assert.ok(w.weeks.every((x: { total: number | null }) => x.total === 4601));
  calls = [];
  await fetchTask().run(ctx);
  assert.equal(nvdCalls().length, 0, 'everything fresh: nothing asked');
});

test('here: the CVEs on these machines, what matters most first, and what fixes them', async () => {
  const h = (await call('GET', `${MOD}/here`)).json();
  assert.deepEqual(h.rows.map((r: { cve: string }) => r.cve), ['CVE-2023-44487', 'CVE-2024-3094', 'CVE-2026-0001'], 'exploited first, then severity; the rejected one is left out');
  assert.deepEqual(h.counts, { cves: 3, exploited: 1, enriched: 2, rejected: 1, machines: 4 });
  const reset = h.rows[0];
  assert.equal(reset.exploited.dateAdded, '2023-10-10');
  assert.equal(reset.severity, 'HIGH');
  assert.equal(reset.severitySource, 'nvd');
  assert.equal(reset.published, '2023-10-10T14:15:10Z');
  assert.match(reset.summary, /HTTP\/2 protocol allows a denial of service/);
  assert.equal(reset.openDays, 10, 'open since the first machine had it');
  const web = reset.machines.find((m: { subject: string }) => m.subject === 'web');
  assert.match(web.fix, /^a newer image is waiting; whether it fixes this shows after it is scanned/);
  const api = reset.machines.find((m: { subject: string }) => m.subject === 'api');
  assert.equal(api.fix, 'fixed in nghttp2 1.57.0, not yet in a newer image of this tag');
  const unknown = h.rows[2];
  assert.equal(unknown.severitySource, 'scanner', 'unknown to the NVD: the scanner\'s rating, said so');
  assert.equal(unknown.summary, 'busybox: something');
  assert.deepEqual(h.others, [{ targetName: 'docker01', subject: '', openSince: h.others[0].openSince, items: [{ id: 'security-update:openssl', pkg: 'openssl', fix: 'the pending update openssl 3.5.4-1~deb13u2 fixes it' }] }]);

  const card = (await call('GET', '/api/v1/overview/cards')).json().cards.find((c: { module: string }) => c.module === 'vuln-watch');
  assert.equal(card.tone, 'critical');
  assert.equal(card.headline, '3 CVEs on your machines, 1 known to be exploited');
  assert.match(card.detail, /^CVE-2023-44487 \(high, exploited\) on /);

  // The NVD's ratings went to the core for the other modules (findings.rate, D-191); the CVE the
  // NVD does not know gets none (the finding keeps its own severity: modules.test.ts).
  const ratings = (await ctx.db.select().from(vulnRatings)).sort((a, b) => a.vulnId.localeCompare(b.vulnId));
  assert.deepEqual(ratings.map((r) => [r.vulnId, r.severity, r.source, r.moduleId]), [['CVE-2023-44487', 'HIGH', 'NVD', 'vuln-watch'], ['CVE-2024-3094', 'CRITICAL', 'NVD', 'vuln-watch']]);
  assert.match(ratings[0].summary, /HTTP\/2 protocol allows a denial of service/);
});

test('with an NVD key: sealed, put into the header by the core, requests closer together', async () => {
  assert.equal((await call('PUT', '/api/v1/modules/vuln-watch/endpoints/nvd', { url: base, secret: 'nvd-key-7d1f00a2' })).statusCode, 200);
  const s = (await call('GET', `${MOD}/sources`)).json().sources.find((x: { name: string }) => x.name === 'nvd');
  assert.deepEqual(s.confirmed, { url: base, hasKey: true });
  assert.doesNotMatch(JSON.stringify(s), /nvd-key-7d1f00a2/, 'the key never comes back');
  calls = [];
  sleeps.length = 0;
  ctx.clock.advance(13 * 3_600_000); // the recent weeks are due again
  await fetchTask().run(ctx);
  assert.ok(nvdCalls().length > 0);
  assert.ok(nvdCalls().every((c) => c.headers.apikey === 'nvd-key-7d1f00a2'));
  assert.ok(sleeps.every((ms) => ms <= SPACING_MS.withKey), 'spaced for 50 requests in 30 s');
});

test('a source that is down: its state says so, and the views keep working from the cache', async () => {
  down = new Set(['kev', 'nvd']);
  ctx.clock.advance(25 * 3_600_000);
  const again = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-liminal': '1' }, payload: { username: 'owner', password: 'correct horse battery' } });
  cookie = String(again.headers['set-cookie']).split(';')[0];
  calls = [];
  await fetchTask().run(ctx);
  assert.equal(calls.filter((c) => c.url.includes('known_exploited')).length, 1);
  assert.equal(nvdCalls().length, 1, 'the first refusal stops asking the NVD in this run');
  const s = (await call('GET', `${MOD}/sources`)).json().sources;
  assert.match(s.find((x: { name: string }) => x.name === 'kev').state.lastError, /CISA answered 503/);
  assert.match(s.find((x: { name: string }) => x.name === 'nvd').state.lastError, /The NVD answered 503/);
  const h = (await call('GET', `${MOD}/here`)).json();
  assert.equal(h.rows[0].exploited.dateAdded, '2023-10-10', 'the cached catalogue is still used');
  assert.equal((await call('GET', `${MOD}/world`)).json().weeks.filter((x: { total: number | null }) => x.total !== null).length, 12);
  down = new Set();
});
