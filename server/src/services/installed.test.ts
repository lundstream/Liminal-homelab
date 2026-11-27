// Item 49: what is installed where. The diff and the rules that tell the app's changes from changes
// made outside it (pure), then the storage with history on the fake homelab: the baseline, a change
// outside the app, a patch job's changes, a rollback, a failed read, and the search, differ and
// detail queries with the links to pending updates and the CVEs they fix.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget, seedUser } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { installedChanges, installedPackages, installedScans, jobSteps, jobs, pendingUpdates, updateFixes } from '../db/schema';
import { discoverAll } from './inventory';
import { collectAllStates, collectTargetState } from './state';
import { getTargetRow, type TargetRow } from './targets';
import { createJob, JobRunner } from '../jobs/engine';
import { PATCH } from '../jobs/patch';
import {
  diffInstalled, explainChange, inWindow, installedChangeList, installedDiffering, installedOverview, installedPackageDetail, machineInstalled,
  namedLike, searchInstalled, syncInstalled, wingetKey, zipKey, type AppJob, type InstalledChange,
} from './installed';

const t0 = new Date('2026-11-20T10:00:00Z');
const at = (min: number) => new Date(t0.getTime() + min * 60_000);
const job = (over: Partial<AppJob>): AppJob => ({ id: 'j1', kind: 'patch', rolledBack: false, planned: [], touch: null, label: null, start: at(10), end: at(20), ...over });
const ch = (name: string, change: InstalledChange['change'], publisher: string | null = null): InstalledChange => ({ name, arch: 'amd64', change, fromVersion: change === 'added' ? null : '1', toVersion: change === 'removed' ? null : '2', publisher });

test('diff: added, removed and changed by name and architecture; several kernels; an incomplete list removes nothing', () => {
  const e = (name: string, version: string, arch = 'amd64') => ({ name, version, arch });
  const prev = [e('bash', '5.2.37-2+b5'), e('tzdata', '2025b-4', 'all'), e('libc6', '2.41-12'), e('libc6', '2.41-12', 'i386'), e('kernel-core', '503', 'x86_64'), e('kernel-core', '570', 'x86_64')];
  const next = [e('bash', '5.2.37-2+b10'), e('libc6', '2.41-12'), e('libc6', '2.41-12+deb13u1', 'i386'), e('htop', '3.4.1-5'), e('kernel-core', '570', 'x86_64'), e('kernel-core', '570.22', 'x86_64'), e('kernel-core', '600', 'x86_64')];
  const d = diffInstalled(prev, next);
  const show = (c: InstalledChange) => `${c.change} ${c.name}:${c.arch} ${c.fromVersion ?? ''}>${c.toVersion ?? ''}`;
  assert.deepEqual(d.map(show), [
    'changed bash:amd64 5.2.37-2+b5>5.2.37-2+b10',
    'added htop:amd64 >3.4.1-5',
    'added kernel-core:x86_64 >570.22',
    'added kernel-core:x86_64 >600',
    'removed kernel-core:x86_64 503>',
    'changed libc6:i386 2.41-12>2.41-12+deb13u1',
    'removed tzdata:all 2025b-4>',
  ]);
  // Cut off: tzdata may only be missing from the output.
  assert.deepEqual(diffInstalled(prev, next, { truncated: true }).map(show).filter((s) => s.includes('tzdata')), []);
  assert.deepEqual(diffInstalled(prev, prev), []);
});

test('names: a winget id, a zip file and a display name are compared without case, spaces or signs', () => {
  assert.equal(wingetKey('Mozilla.Firefox'), 'firefox');
  assert.equal(wingetKey('Python.Python.3.12'), 'python');
  assert.equal(wingetKey('7zip.7zip'), '7zip');
  assert.equal(zipKey('DemoApp-1.2.zip'), 'demoapp');
  assert.equal(namedLike('Mozilla Firefox (x64 en-US)', [wingetKey('Mozilla.Firefox')]), true);
  assert.equal(namedLike('7-Zip 25.01 (x64)', [wingetKey('7zip.7zip')]), true);
  assert.equal(namedLike('Notepad++ (64-bit x64)', [wingetKey('Notepad++.Notepad++')]), true);
  assert.equal(namedLike('VLC media player', [wingetKey('Mozilla.Firefox'), 'ab']), false, 'keys shorter than three letters never match');
});

test('the window: a job counts for the collection whose time overlaps its change, both ends included', () => {
  assert.equal(inWindow(job({}), at(0), at(30)), true);
  assert.equal(inWindow(job({}), at(20), at(80)), true, 'it ended exactly at the earlier collection');
  assert.equal(inWindow(job({}), at(21), at(80)), false, 'the next collection after it: closed');
  assert.equal(inWindow(job({ end: null }), at(60), at(120)), true, 'still running');
  assert.equal(inWindow(job({ start: at(31) }), at(0), at(30)), false, 'it started after the collection');
});

test('the rules: what a job of the app explains, and what counts as outside the app', () => {
  // No job: outside.
  assert.equal(explainChange(ch('htop', 'added'), [], 'linux'), null);
  // A rollback put the whole machine back.
  assert.deepEqual(explainChange(ch('anything', 'changed'), [job({ rolledBack: true, id: 'rb' })], 'linux'), { jobId: 'rb', why: 'rollback' });
  // A Linux patch: what its plan named, and what the upgrade needed besides.
  assert.deepEqual(explainChange(ch('libc6', 'changed'), [job({ planned: ['libc6', 'libc-bin'] })], 'linux'), { jobId: 'j1', why: 'patch' });
  assert.deepEqual(explainChange(ch('libc6', 'changed'), [job({ planned: ['libc6:i386'] })], 'linux'), { jobId: 'j1', why: 'patch' });
  assert.deepEqual(explainChange(ch('linux-image-6.12.57+deb13-amd64', 'added'), [job({ planned: ['libc6'] })], 'linux'), { jobId: 'j1', why: 'patch (needed by the upgrade)' });
  // A Windows patch installs KBs: only Microsoft's own programs count as its.
  assert.deepEqual(explainChange(ch('Microsoft .NET Runtime - 8.0.12 (x64)', 'added', 'Microsoft Corporation'), [job({})], 'windows'), { jobId: 'j1', why: 'patch (Windows Update)' });
  assert.equal(explainChange(ch('VLC media player', 'added', 'VideoLAN'), [job({})], 'windows'), null);
  // A package install: the package, and what it pulled in; a removal: the package, and what went with it.
  const apt = (op: 'install' | 'uninstall') => job({ kind: 'action', id: `apt-${op}`, label: 'htop', touch: { kind: 'package', op, name: 'htop', version: null } });
  assert.deepEqual(explainChange(ch('htop', 'added'), [apt('install')], 'linux'), { jobId: 'apt-install', why: 'install of htop' });
  assert.deepEqual(explainChange(ch('libnl-3-200', 'added'), [apt('install')], 'linux'), { jobId: 'apt-install', why: 'installed with htop' });
  assert.equal(explainChange(ch('nginx', 'removed'), [apt('install')], 'linux'), null, 'an install removes nothing');
  assert.deepEqual(explainChange(ch('htop', 'removed'), [apt('uninstall')], 'linux'), { jobId: 'apt-uninstall', why: 'removal of htop' });
  // winget: the entry named like the id or the package; anything else is outside.
  const wg = job({ kind: 'action', id: 'wg', label: 'Firefox', touch: { kind: 'winget', op: 'install', name: 'Mozilla.Firefox', version: null } });
  assert.deepEqual(explainChange(ch('Mozilla Firefox (x64 en-US)', 'added', 'Mozilla'), [wg], 'windows'), { jobId: 'wg', why: 'install of Firefox' });
  assert.deepEqual(explainChange(ch('Mozilla Maintenance Service', 'added', 'Mozilla'), [wg], 'windows'), null);
  // A zip: by its name first; an entry named otherwise is still taken as the install's (the weakest rule).
  const zip = job({ kind: 'action', id: 'zip', label: 'Demo tool', touch: { kind: 'zip', op: 'install', name: 'demotool-2.0.zip', version: null } });
  assert.deepEqual(explainChange(ch('Demo Tool 2.0', 'added'), [zip], 'windows'), { jobId: 'zip', why: 'install of Demo tool' });
  assert.deepEqual(explainChange(ch('Contoso Agent', 'added'), [zip], 'windows'), { jobId: 'zip', why: 'install of Demo tool (its entry is not named like it)' });
  assert.equal(explainChange(ch('Contoso Agent', 'removed'), [zip], 'windows'), null);
  // A plain script is the owner's code: what it does counts as outside.
  assert.equal(explainChange(ch('htop', 'added'), [job({ kind: 'action', touch: { kind: 'script', op: 'run', name: null, version: null } })], 'linux'), null);
});

// ---------------------------------------------------------------------------
// On the fake homelab, through the state collection.
// ---------------------------------------------------------------------------
let ctx: TestContext;
let userId: string;
let docker01: TargetRow;
let pbs: TargetRow;
let dc01: TargetRow;
let runner: JobRunner;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  ctx.world.host('docker01').installed = { bash: '5.2.37-2+b10', tzdata: '2025b-4', 'docker-compose-plugin': '2.40.3-1~debian.13~trixie' };
  ctx.world.host('docker01').installedInfo = { tzdata: { arch: 'all' } };
  ctx.world.host('pbs').installed = { bash: '5.2.37-2+b5', 'proxmox-backup-client': '4.0.14-1' };
  ctx.world.host('dc01', 'windows').installed = { 'Microsoft Edge': '142.0.3595.94', '7zip.7zip': '25.01' };
  ctx.world.host('dc01', 'windows').installedInfo = { 'Microsoft Edge': { publisher: 'Microsoft Corporation', arch: 'x86', installedOn: '2025-11-20' } };
  userId = await seedUser(ctx);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  pbs = await addFakeTarget(ctx, userId, 'linux', 'pbs');
  dc01 = await addFakeTarget(ctx, userId, 'windows', 'dc01');
  await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);
  docker01 = await getTargetRow(ctx, docker01.id);
  pbs = await getTargetRow(ctx, pbs.id);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => ctx.close());

const changesOf = async (t: TargetRow) => (await ctx.db.select().from(installedChanges).where(eq(installedChanges.targetId, t.id))).sort((a, b) => a.id - b.id);
const scanOf = async (t: TargetRow) => (await ctx.db.select().from(installedScans).where(eq(installedScans.targetId, t.id)))[0];
const collect = async (t: TargetRow) => {
  ctx.clock.advance(60 * 60_000);
  const r = await collectTargetState(ctx, await getTargetRow(ctx, t.id));
  assert.equal(r.ok, true, r.error);
};

async function runToEnd(id: string, between?: () => Promise<void>) {
  for (let i = 0; i < 40; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
    if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.status)) return j;
    ctx.clock.advance(61_000);
    await between?.();
  }
  throw new Error('the job did not finish');
}

test('the first collection is the baseline: everything is listed, nothing counts as a change; target_states stays small', async () => {
  await collectAllStates(ctx);
  const scan = await scanOf(docker01);
  assert.equal(scan.source, 'dpkg');
  // bash, tzdata, the compose plugin, and the current version of each of its three pending updates.
  assert.equal(scan.count, 6);
  assert.equal(scan.previousAt, null);
  assert.equal((await changesOf(docker01)).length, 0);
  assert.equal((await scanOf(dc01)).source, 'registry');
  const rows = await ctx.db.select().from(installedPackages).where(eq(installedPackages.targetId, dc01.id));
  assert.deepEqual(rows.map((r) => [r.name, r.version, r.arch, r.publisher]).sort(), [['7-Zip 25.01 (x64)', '25.01', 'x64', 'Igor Pavlov'], ['Microsoft Edge', '142.0.3595.94', 'x86', 'Microsoft Corporation']]);
  // The list is not in the stored state.
  const ov = await installedOverview(ctx);
  assert.equal(ov.machines.find((m) => m.name === 'docker01 containers')?.none?.startsWith('A Docker host'), true);
  assert.equal(ov.totals.machines, 4);
  const st = (await ctx.db.execute(`select state from target_states where target_id = '${docker01.id}'`)).rows[0] as { state: Record<string, unknown> };
  assert.equal('installed' in st.state, false);
});

test('a change made outside the app: seen at the next collection, with when it happened between', async () => {
  const before = await scanOf(docker01);
  ctx.world.host('docker01').installed.tmux = '3.5a-3';
  ctx.world.host('docker01').installed.tzdata = '2025b-4+deb13u1';
  await collect(docker01);
  const c = await changesOf(docker01);
  assert.deepEqual(c.map((x) => [x.change, x.name, x.fromVersion, x.toVersion, x.byApp, x.why]), [
    ['added', 'tmux', null, '3.5a-3', false, null],
    ['changed', 'tzdata', '2025b-4', '2025b-4+deb13u1', false, null],
  ]);
  assert.equal(c[0].sinceAt.getTime(), before.collectedAt.getTime());
  const ov = await installedOverview(ctx);
  const m = ov.machines.find((x) => x.targetId === docker01.id)!;
  assert.deepEqual([m.lastChanges, m.lastOutside, m.outsideWeek], [2, 2, 2]);
  assert.equal(ov.totals.lastOutsideMachines, 1);
  const last = await installedChangeList(ctx, { outside: true, last: true });
  assert.deepEqual(last.changes.map((x) => x.name), ['tmux', 'tzdata']);
  // The next collection with nothing new: "since the last collection" is empty again, the week keeps them.
  await collect(docker01);
  const again = (await installedOverview(ctx)).machines.find((x) => x.targetId === docker01.id)!;
  assert.deepEqual([again.lastChanges, again.lastOutside, again.outsideWeek], [0, 0, 2]);
  assert.equal((await installedChangeList(ctx, { outside: true, last: true })).total, 0);
});

test('a patch job: its changes are the app\'s, with the job; the next change outside it is outside again', async () => {
  const j = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  const done = await runToEnd(j.id);
  assert.equal(done.status, 'succeeded', done.summary ?? '');
  const mine = (await changesOf(docker01)).filter((c) => c.jobId === j.id);
  assert.deepEqual(mine.map((c) => [c.name, c.fromVersion, c.toVersion, c.byApp, c.why]), [
    ['docker-ce', '5:29.9.1-1~debian.13~trixie', '5:29.9.2-1~debian.13~trixie', true, 'patch'],
    ['libc6', '2.41-12', '2.41-12+deb13u1', true, 'patch'],
    ['openssh-server', '1:10.0p1-7', '1:10.0p1-7+deb13u1', true, 'patch'],
  ]);
  // The hour after the job: a change by hand is outside the app, although the job touched the machine.
  ctx.world.host('docker01').installed.libc6 = '2.41-12+deb13u2';
  await collect(docker01);
  const [after] = (await changesOf(docker01)).slice(-1);
  assert.deepEqual([after.name, after.byApp, after.jobId], ['libc6', false, null]);
});

test('a rollback: what the job installed and what the snapshot put back are both the app\'s', async () => {
  const host = ctx.world.host('pbs');
  host.healthFailsAfterApply = true;
  const j = await createJob(ctx, { type: PATCH, target: pbs, dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
  let seenDuring = false;
  // An hourly collection while the job waits to check the health again: it sees the new versions.
  const done = await runToEnd(j.id, async () => {
    const [row] = await ctx.db.select().from(jobs).where(eq(jobs.id, j.id));
    if (!seenDuring && row.status === 'waiting' && host.installed['proxmox-backup-server']) {
      seenDuring = true;
      await collectTargetState(ctx, await getTargetRow(ctx, pbs.id));
    }
  });
  host.healthFailsAfterApply = false;
  assert.equal(done.status, 'rolled_back', done.summary ?? '');
  assert.equal(seenDuring, true);
  const c = (await changesOf(pbs)).map((x) => [x.name, x.fromVersion, x.toVersion, x.byApp, x.why]);
  assert.deepEqual(c, [
    ['libssl3t64', '3.5.1-1', '3.5.4-1~deb13u1', true, 'patch'],
    ['proxmox-backup-server', '4.0.14-1', '4.0.18-1', true, 'patch'],
    ['libssl3t64', '3.5.4-1~deb13u1', '3.5.1-1', true, 'rollback'],
    ['proxmox-backup-server', '4.0.18-1', '4.0.14-1', true, 'rollback'],
  ]);
});

test('a list that cannot be read, or comes back empty, keeps the last one and says why', async () => {
  const before = await scanOf(dc01);
  const host = ctx.world.host('dc01');
  host.installedError = 'Requested registry access is not allowed.';
  await collect(dc01);
  let scan = await scanOf(dc01);
  assert.equal(scan.error, 'Requested registry access is not allowed.');
  assert.equal(scan.count, 2);
  assert.equal(scan.collectedAt.getTime(), before.collectedAt.getTime());
  host.installedError = null;
  const saved = host.installed;
  host.installed = {};
  await collect(dc01);
  scan = await scanOf(dc01);
  assert.match(String(scan.error), /listed nothing/);
  assert.equal((await changesOf(dc01)).length, 0, 'nothing was taken as removed');
  // Read again: the error goes, and a change outside the app is a change again.
  host.installed = { ...saved, 'Microsoft Edge': '142.0.3595.110' };
  await collect(dc01);
  scan = await scanOf(dc01);
  assert.equal(scan.error, null);
  assert.deepEqual((await changesOf(dc01)).map((x) => [x.name, x.change, x.byApp]), [['Microsoft Edge', 'changed', false]]);
});

test('search, differ and detail: where it is, in which version, the pending update and what it fixes', async () => {
  // pbs still waits for libssl3t64 (rolled back and held); a source says what that fixes.
  const [pending] = await ctx.db.select().from(pendingUpdates).where(eq(pendingUpdates.name, 'libssl3t64'));
  await ctx.db.insert(updateFixes).values({ pendingUpdateId: pending.id, cves: ['CVE-0000-0001', 'CVE-0000-0002'], kev: ['CVE-0000-0002'], source: 'Debian security tracker', fetchedAt: ctx.clock.now(), moduleId: 'vuln-watch', updatedAt: ctx.clock.now() });

  const s = await searchInstalled(ctx, 'BASH');
  assert.deepEqual(s.groups.map((g) => [g.name, g.machines, g.differs]), [['bash', 2, true]]);
  assert.deepEqual(s.groups[0].versions, [{ version: '5.2.37-2+b10', machines: ['docker01'] }, { version: '5.2.37-2+b5', machines: ['pbs'] }]);
  // Best matches first; a search for "%" finds a literal percent sign only.
  assert.equal((await searchInstalled(ctx, 'lib')).groups[0].name.startsWith('lib'), true);
  assert.equal((await searchInstalled(ctx, '%')).groups.length, 0);

  const ssl = await installedPackageDetail(ctx, 'libssl3t64');
  const e = ssl.group!.entries.find((x) => x.targetName === 'pbs')!;
  assert.equal(e.version, '3.5.1-1');
  assert.equal(e.pending?.newVersion, '3.5.4-1~deb13u1');
  assert.equal(e.pending?.held, true);
  assert.deepEqual(e.pending?.fixes?.kev, ['CVE-0000-0002']);
  assert.equal(e.pending?.fixes?.source, 'Debian security tracker');
  assert.deepEqual(ssl.missing.map((m) => m.targetName), ['docker01', 'pve'], 'the Linux machines without it (the node too); Windows is not compared with Linux');
  assert.ok(ssl.changes.some((c) => c.why === 'rollback'));

  const d = await installedDiffering(ctx);
  assert.ok(d.groups.some((g) => g.name === 'bash'));
  assert.ok(d.groups.every((g) => g.differs && g.machines > 1));
  assert.equal((await installedDiffering(ctx, { q: 'nothing-like-this' })).total, 0);

  const m = await machineInstalled(ctx, pbs.id, 'ssl');
  assert.deepEqual(m.packages.map((p) => [p.name, p.pending?.newVersion]), [['libssl3t64', '3.5.4-1~deb13u1']]);
  // Windows programs have no pending update of their own (updates are KB numbers).
  const w = await machineInstalled(ctx, dc01.id);
  assert.ok(w.packages.every((p) => p.pending === null));
});

test('two collections of one machine at once store a change once; a reading older than the one stored changes nothing', async () => {
  const before = (await changesOf(dc01)).length;
  const rows = await ctx.db.select().from(installedPackages).where(eq(installedPackages.targetId, dc01.id));
  const list = { source: 'registry' as const, truncated: false, error: null, packages: [...rows.map((r) => ({ name: r.name, version: r.version, arch: r.arch, publisher: r.publisher })), { name: 'Contoso Agent', version: '1.0', arch: 'x64', publisher: 'Contoso' }] };
  ctx.clock.advance(60 * 60_000);
  const t1 = ctx.clock.now();
  const t2 = new Date(t1.getTime() + 1000);
  await Promise.all([syncInstalled(ctx, dc01, list, t1), syncInstalled(ctx, dc01, list, t2)]);
  const added = (await changesOf(dc01)).slice(before);
  assert.deepEqual(added.map((c) => [c.name, c.change]), [['Contoso Agent', 'added']]);
  // A reading from before the stored one, finishing late: ignored.
  const r = await syncInstalled(ctx, dc01, { ...list, packages: list.packages.filter((p) => p.name !== 'Contoso Agent') }, new Date(t1.getTime() - 5 * 60_000));
  assert.deepEqual(r, { baseline: false, changes: 0, outside: 0, error: null });
  assert.equal((await changesOf(dc01)).length, before + 1);
});

test('an install that starts while a collection runs, before the list is read, is the app\'s (review, item 51)', async () => {
  await collect(pbs);
  ctx.clock.advance(60 * 60_000);
  const start = ctx.clock.now();
  const at = (s: number) => new Date(start.getTime() + s * 1000);
  // The hourly collection begins at `start`; an install's apply step runs from 10 s to 25 s; the list,
  // read after it, has the new package; the collection's answer comes back at 40 s.
  const [j] = await ctx.db.insert(jobs).values({
    type: 'software.package', status: 'succeeded', targetId: pbs.id, zoneId: pbs.zoneId, executor: 'core', trigger: 'manual',
    startedAt: at(5), finishedAt: at(30), params: { name: 'htop' }, memo: { touches: { kind: 'package', op: 'install', name: 'htop', version: null } },
  }).returning();
  await ctx.db.insert(jobSteps).values({ jobId: j.id, seq: 1, key: 'apply', title: 'Install htop', status: 'succeeded', startedAt: at(10), finishedAt: at(25) });
  const rows = await ctx.db.select().from(installedPackages).where(eq(installedPackages.targetId, pbs.id));
  const list = { source: 'dpkg' as const, truncated: false, error: null, packages: [...rows.map((r) => ({ name: r.name, version: r.version, arch: r.arch })), { name: 'htop', version: '3.4.1-5', arch: 'amd64' }] };
  await syncInstalled(ctx, pbs, list, start, at(40));
  const [c] = (await changesOf(pbs)).slice(-1);
  assert.deepEqual([c.name, c.byApp, c.jobId, c.why], ['htop', true, j.id, 'install of htop']);
  // Its change ended after the collection began, so it is not settled: the next reading may still credit it.
  assert.ok(!((await scanOf(pbs)).settledJobIds ?? []).includes(j.id));
});

test('more collections at once than the database pool has connections: none waits for a connection it holds (found here)', async () => {
  // The test pool has 4 connections and collectAllStates runs 4 at a time; twice at once is 8. Each store
  // holds a transaction; looking up the jobs outside it needed a fifth connection, and everything waited.
  for (const [h, pkg] of [['docker01', 'jq'], ['pbs', 'jq'], ['pve', 'jq'], ['dc01', 'Contoso Viewer']] as const) ctx.world.host(h).installed[pkg] = '1.7.1';
  ctx.clock.advance(60 * 60_000);
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('the collections did not finish: a deadlock')), 30_000).unref());
  await Promise.race([Promise.all([collectAllStates(ctx), collectAllStates(ctx)]), timeout]);
  const jq = await ctx.db.select().from(installedChanges).where(eq(installedChanges.name, 'jq'));
  assert.equal(jq.length, 3, 'one change per machine, never two');
});
