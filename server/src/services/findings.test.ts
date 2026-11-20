import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { findings } from '../db/schema';
import { collectAllStates, collectTargetState } from './state';
import { acknowledgeFinding, findingCounts, listFindings, scanImages } from './findings';
import { parseTrivyReport } from '../scanner/trivy';
import type { TargetRow } from './targets';

let ctx: TestContext;
let userId: string;
let containers: TargetRow;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'linux', 'docker01');
  containers = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await addFakeTarget(ctx, userId, 'windows', 'dc01');
  ctx.scanner.byRepo.set('docker.io/library/nginx', [
    { vulnId: 'CVE-2026-1111', pkg: 'libxml2', installedVersion: '2.9.14', fixedVersion: '2.9.14+dfsg-1.3', severity: 'HIGH', title: 'libxml2: overflow', status: 'fixed' },
    { vulnId: 'CVE-2026-2222', pkg: 'zlib', installedVersion: '1.3', fixedVersion: null, severity: 'CRITICAL', title: 'zlib: no fix yet', status: 'affected' },
  ]);
  await collectAllStates(ctx);
});
after(async () => ctx.close());

test('Trivy JSON output is parsed into findings input', () => {
  const r = parseTrivyReport(JSON.stringify({
    Results: [{ Target: 'nginx (debian 12.8)', Vulnerabilities: [
      { VulnerabilityID: 'CVE-2025-0001', PkgName: 'openssl', InstalledVersion: '3.0.15', FixedVersion: '3.0.16', Severity: 'HIGH', Title: 't', Status: 'fixed' },
      { VulnerabilityID: 'CVE-2025-0002', PkgName: 'perl', InstalledVersion: '5.36', Severity: 'LOW', Status: 'will_not_fix' },
    ] }, { Target: 'node-pkg' }],
  }));
  assert.equal(r.vulnerabilities.length, 2);
  assert.equal(r.vulnerabilities[1].fixedVersion, null);
  assert.equal(r.vulnerabilities[1].severity, 'LOW');
});

test('host findings follow pending security updates', async () => {
  const all = await listFindings(ctx, 'open');
  const win = all.filter((f) => f.source === 'wua');
  assert.deepEqual(win.map((f) => f.vulnId).sort(), ['CVE-2026-20151', 'CVE-2026-20177']);
  assert.ok(win.every((f) => f.pkg === 'KB5068861' && f.severity === 'CRITICAL' && f.fixAvailable));
  const apt = all.filter((f) => f.source === 'apt');
  assert.deepEqual(apt.map((f) => f.vulnId).sort(), ['security-update:libc6', 'security-update:openssh-server']);
});

test('images are scanned once per digest and mapped to containers', async () => {
  const s = await scanImages(ctx);
  assert.equal(s.failed, 0);
  assert.equal(s.scanned, 4, 'four running images');
  const nginx = (await listFindings(ctx, 'open')).filter((f) => f.subject === 'nginx-proxy');
  assert.deepEqual(nginx.map((f) => f.vulnId), ['CVE-2026-2222', 'CVE-2026-1111'], 'sorted by severity');
  assert.equal(nginx[0].fixAvailable, false);
  // A second run within 24 hours uses the cached scan.
  const before = ctx.scanner.scanned.length;
  await scanImages(ctx);
  assert.equal(ctx.scanner.scanned.length, before);
});

test('a scanner version other than the pinned one is refused', async () => {
  ctx.scanner.version = '0.70.0';
  const s = await scanImages(ctx, { maxAgeHours: 0 });
  assert.match(String(s.error), /0\.70\.0 is installed but 0\.76\.2 is pinned/);
  ctx.scanner.version = ctx.scanner.pinnedVersion;
});

test('acknowledging: only without a fix, reason required, leaves the default view until review', async () => {
  const [fixable] = await ctx.db.select().from(findings).where(eq(findings.vulnId, 'CVE-2026-1111'));
  await assert.rejects(acknowledgeFinding(ctx, userId, fixable.id, { reason: 'later' }), /has a fix/);
  const [noFix] = await ctx.db.select().from(findings).where(eq(findings.vulnId, 'CVE-2026-2222'));
  await assert.rejects(acknowledgeFinding(ctx, userId, noFix.id, { reason: '' }), /reason is required/);

  const review = new Date(ctx.clock.now().getTime() + 7 * 86400_000).toISOString();
  await acknowledgeFinding(ctx, userId, noFix.id, { reason: 'Not reachable: zlib is not used by the proxy config', reviewAt: review });
  assert.equal((await listFindings(ctx, 'open')).some((f) => f.id === noFix.id), false);
  assert.equal((await listFindings(ctx, 'acknowledged')).some((f) => f.id === noFix.id), true);
  const [row] = await ctx.db.select().from(findings).where(eq(findings.id, noFix.id));
  assert.equal(row.ackBy, userId);

  ctx.clock.advance(8 * 86400_000);
  const due = (await listFindings(ctx, 'open')).find((f) => f.id === noFix.id);
  assert.ok(due, 'back in the open view after the review date');
  assert.equal((await findingCounts(ctx)).dueForReview, 1);
});

test('findings resolve when the update is installed or the container is gone, and stay on record', async () => {
  ctx.world.host('dc01').updates = [];
  const dc01 = (await listFindings(ctx, 'all')).find((f) => f.source === 'wua')!;
  await collectTargetState(ctx, (await ctx.db.query.targets.findFirst({ where: (t, { eq: e }) => e(t.id, dc01.targetId) }))!);
  const resolved = await listFindings(ctx, 'resolved');
  assert.equal(resolved.filter((f) => f.source === 'wua').length, 2);

  ctx.world.host('docker01').containers = ctx.world.host('docker01').containers.filter((c) => c.name !== 'nginx-proxy');
  await collectTargetState(ctx, containers, { force: true });
  await scanImages(ctx);
  const gone = await ctx.db.select().from(findings).where(and(eq(findings.subject, 'nginx-proxy')));
  assert.ok(gone.length === 2 && gone.every((f) => f.resolvedAt), 'resolved, not deleted');
});
