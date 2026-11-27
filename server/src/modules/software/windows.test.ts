// Windows installs (item 16.4) on the fake homelab, through the software module, the
// core's upload route and file store, schedules and the job chain: a zip package
// (upload, the size limit before storing, the checksum on every read, detection,
// install, nothing to do, removal, a failing installer rolled back) and winget (the
// executable found for SYSTEM, a missing winget and an old Windows refused before
// anything runs). These tests run against fakes (zip with a file rule and winget also ran for
// real on the lab, item 27); the helper's job files are checked too.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../../test/helpers';
import { addFakeTarget } from '../../test/fixtures';
import { seedDemoWorld } from '../../providers/fake/world';
import { jobs, storedFiles, users } from '../../db/schema';
import { discoverAll } from '../../services/inventory';
import { setSetting } from '../../services/settings';
import { setModuleEnabled } from '../host';
import { buildApp } from '../../http/app';
import { ensureSetupToken } from '../../auth/sessions';
import { JobRunner } from '../../jobs/engine';
import { filesDir, storedFilePath } from '../../lib/filestore';
import { helperJobFor } from '../../providers/windows-action';
import { software } from '.';
import type { TargetRow } from '../../services/targets';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId: string;
let runner: JobRunner;
let app01: TargetRow;

/** A small but valid zip (stored, not compressed). */
function makeZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const crc = zlib.crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18); local.writeUInt32LE(f.data.length, 22); local.writeUInt16LE(name.length, 26);
    parts.push(local, name, f.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(f.data.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + f.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

before(async () => {
  ctx = await createTestContext({}, [], [software]);
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  [{ id: userId }] = await ctx.db.select({ id: users.id }).from(users);
  await setModuleEnabled(ctx, userId, 'software', true);
  await ctx.modules.start();
  await app.close();
  app = await buildApp(ctx, { logger: false });
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  app01 = await addFakeTarget(ctx, userId, 'windows', 'app01');
  await discoverAll(ctx);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => {
  await app.close();
  await ctx.close();
});

const call = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });
const upload = (data: Buffer, name: string, headers: Record<string, string> = {}) => app.inject({
  method: 'POST', url: '/api/v1/modules/software/files', payload: data,
  headers: { cookie, 'x-liminal': '1', 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), ...headers },
});

async function finish(jobId: string) {
  for (let i = 0; i < 20; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
    if (j.status !== 'waiting') return j;
    ctx.clock.advance(2 * 60_000);
  }
  throw new Error('the job did not finish');
}

async function scheduleOn(itemId: string, target: TargetRow, op: 'install' | 'uninstall' = 'install') {
  const what = { kind: 'software.package', itemId, version: 1, op };
  const p = (await call('POST', '/api/v1/schedules/preview', { what, targeting: { kind: 'targets', ids: [target.id] }, timing: { kind: 'manual' } })).json();
  const res = await call('POST', '/api/v1/schedules', {
    name: `${op}-${Math.random().toString(36).slice(2, 8)}`, what, targeting: { kind: 'targets', ids: [target.id] }, timing: { kind: 'manual' },
    confirmedTargetIds: p.resolution.included.map((t: { id: string }) => t.id),
  });
  assert.equal(res.statusCode, 200, res.body);
  const s = res.json().schedule;
  const dry = await finish(s.lastRun.targets[0].jobId);
  return { s, dry, preview: p, run: async () => finish((await call('POST', `/api/v1/schedules/${s.id}/run`)).json().jobs[0].id) };
}

const zip = makeZip([{ name: 'setup.exe', data: Buffer.from('MZ fake installer') }, { name: 'docs/readme.txt', data: Buffer.from('hello') }]);

test('upload: stored with its SHA-256 and size; refused over the limit before anything is stored', async () => {
  const res = await upload(zip, 'Demo App 1.0.zip');
  assert.equal(res.statusCode, 200, res.body);
  const f = res.json().file;
  assert.equal(f.name, 'Demo_App_1.0.zip');
  assert.equal(f.size, zip.length);
  assert.equal(f.sha256, crypto.createHash('sha256').update(zip).digest('hex'));
  assert.equal(f.isZip, true);
  assert.deepEqual(fs.readFileSync(storedFilePath(ctx.cfg.dataDir, f.id)), zip);

  await setSetting(ctx, userId, 'files.maxUploadMb', 1);
  const before = fs.readdirSync(filesDir(ctx.cfg.dataDir)).length;
  const rows = (await ctx.db.select().from(storedFiles)).length;
  const big = await upload(Buffer.alloc(1024 * 1024 + 1, 1), 'big.zip');
  assert.equal(big.statusCode, 413);
  assert.match(big.json().error, /the limit is 1 MB \(Settings, General\)/);
  assert.equal(fs.readdirSync(filesDir(ctx.cfg.dataDir)).length, before, 'nothing written to disk');
  assert.equal((await ctx.db.select().from(storedFiles)).length, rows, 'nothing recorded');
  await setSetting(ctx, userId, 'files.maxUploadMb', 200);

  assert.equal((await upload(zip, 'x.zip', { 'content-type': 'text/plain' })).statusCode, 415);
  const text = await upload(Buffer.from('not a zip at all'), 'notes.zip');
  assert.equal(text.json().file.isZip, false);
  const refused = await call('POST', '/api/v1/modules/software/packages', { name: 'not-zip', source: 'zip', spec: { fileId: text.json().file.id, installCommand: 'setup.exe /S' } });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().error, /notes\.zip is not a zip archive/);
});

async function zipPackage(name: string, extra: Record<string, unknown> = {}) {
  const f = (await upload(zip, `${name}.zip`)).json().file;
  const res = await call('POST', '/api/v1/modules/software/packages', {
    name, source: 'zip',
    spec: { fileId: f.id, installCommand: 'setup.exe /S', uninstallCommand: 'uninstall.exe /S', detection: { kind: 'file', path: `C:\\Program Files\\${name}\\app.exe` }, ...extra },
  });
  assert.equal(res.statusCode, 200, res.body);
  return { id: res.json().package.id as string, file: f };
}

test('a zip package: dry run plan, install, nothing to do the second time, removal', async () => {
  const { id, file } = await zipPackage('demo');
  const { dry, run, preview } = await scheduleOn(id, app01);
  // Zip installs with every rule ran for real on the lab (a file in item 27, a registry value and a command in item 48).
  assert.match(preview.work.notes.join(' '), /each detection rule \(a file, a registry value, a command\) and winget ran for real/);
  assert.equal(dry.status, 'succeeded', dry.summary ?? '');
  const plan = dry.plan as Record<string, any>;
  assert.equal(plan.action.what, `Install from demo.zip (${zip.length} bytes, SHA-256 ${file.sha256})`);
  assert.equal(plan.action.command, 'setup.exe /S');
  assert.match(plan.action.runsAs, /checksum is verified on the target before anything is extracted/);
  assert.equal(plan.state, 'C:\\Program Files\\demo\\app.exe does not exist');
  assert.equal(plan.checks.some((c: { name: string }) => c.name === 'Verified only against fakes'), false, 'a zip with a file rule ran for real');
  const first = await run();
  assert.equal(first.status, 'succeeded', first.summary ?? '');
  assert.equal(first.summary, 'Installed demo.zip; healthy');
  const log = (await call('GET', `/api/v1/jobs/${first.id}`)).json().logs.map((l: { message: string }) => l.message).join('\n');
  assert.match(log, /checksum verified by the runner; extracted to a temp folder; command run as SYSTEM; cleaned up afterwards/);
  assert.doesNotMatch(log, /only been verified against fakes/, 'a zip with a file rule ran for real (item 27)');
  const second = await run();
  assert.equal(second.summary, 'Already installed: C:\\Program Files\\demo\\app.exe exists; nothing to do');
  const rm = await scheduleOn(id, app01, 'uninstall');
  assert.equal((await rm.run()).summary, 'Removed demo.zip; healthy');
  assert.equal(ctx.world.host('app01').files.includes('C:\\Program Files\\demo\\app.exe'), false);
});

test('an installer that fails is rolled back, and what it installed is gone again', async () => {
  const { id } = await zipPackage('broken');
  const h = ctx.world.host('app01');
  h.zipExitCode = 1603;
  try {
    const { run } = await scheduleOn(id, app01);
    const job = await run();
    assert.equal(job.status, 'rolled_back');
    assert.match(job.summary ?? '', /install command exited 1603, expected 0 or 3010; healthy again$/);
  } finally {
    h.zipExitCode = 0;
  }
});

test('a stored zip that changed on disk is never sent: its SHA-256 no longer matches', async () => {
  const { id, file } = await zipPackage('tampered');
  const { run } = await scheduleOn(id, app01);
  // One byte of the installer inside the zip changes; the size stays the same.
  const changed = Buffer.from(zip);
  changed[40] ^= 0xff;
  fs.writeFileSync(storedFilePath(ctx.cfg.dataDir, file.id), changed);
  const job = await run();
  const log = (await call('GET', `/api/v1/jobs/${job.id}`)).json().logs.map((l: { message: string }) => l.message).join('\n');
  assert.equal(job.status, 'rolled_back', `${job.summary}\n${log}`);
  assert.match(job.summary ?? '', /no longer matches its SHA-256 .*: it changed on disk/);
});

test('winget: found for SYSTEM, installed once, nothing to do the second time', async () => {
  const res = await call('POST', '/api/v1/modules/software/packages', { name: '7-Zip', source: 'winget', spec: { wingetId: '7zip.7zip' } });
  const { dry, run } = await scheduleOn(res.json().package.id, app01);
  const plan = dry.plan as Record<string, any>;
  assert.equal(plan.action.command, 'winget install --id "7zip.7zip" --exact --silent --scope machine --accept-package-agreements --accept-source-agreements --disable-interactivity');
  const w = plan.checks.find((c: { name: string }) => c.name === 'winget');
  assert.match(w.detail, /winget is not on the path for SYSTEM/);
  assert.equal((await run()).summary, 'Installed 7zip.7zip; healthy');
  assert.equal((await run()).summary, 'Nothing to do: 7zip.7zip is installed; healthy');
});

test('winget missing, or a Windows too old for it: the job does not start, and says so', async () => {
  const res = await call('POST', '/api/v1/modules/software/packages', { name: 'Firefox', source: 'winget', spec: { wingetId: 'Mozilla.Firefox' } });
  const id = res.json().package.id;
  const h = ctx.world.host('app01');
  const keep = h.winget;
  h.winget = null;
  try {
    const { dry } = await scheduleOn(id, app01);
    assert.equal(dry.status, 'stopped');
    assert.match(dry.summary ?? '', /winget: winget is not installed/);
    // The owner's preflight names it too, as a warning (only winget installs need it).
    const pre = (await call('POST', `/api/v1/targets/${app01.id}/preflight`)).json().result;
    const line = pre.checks.find((c: { name: string }) => c.name === 'winget (software installs)');
    assert.equal(line.warning, true);
    assert.match(line.detail, /winget is not installed .*winget installs will not start here; zip packages work/);
    assert.match(line.fix, /App Installer/);
  } finally {
    h.winget = keep;
  }
  const build = h.os.build;
  h.os.build = '14393.7426';
  try {
    const { dry } = await scheduleOn(id, app01);
    assert.equal(dry.status, 'stopped');
    assert.match(dry.summary ?? '', /build 14393\) does not support winget/);
  } finally {
    h.os.build = build;
  }
  assert.equal(h.installed['Mozilla.Firefox'], undefined);
});

test('an older helper refuses installs, with the version they need', async () => {
  const { id } = await zipPackage('needs-new-helper');
  const h = ctx.world.host('app01');
  h.helperVersion = '1.0.0';
  try {
    const { dry } = await scheduleOn(id, app01);
    assert.equal(dry.status, 'stopped');
    assert.match(dry.summary ?? '', /Version 1\.0\.0 is older than 1\.1\.0/);
  } finally {
    h.helperVersion = ctx.world.host('dc01').helperVersion;
  }
});

test('the helper job files: the zip names its checksum, parameters travel only inside the file', () => {
  const zipJob = helperJobFor('job1', {
    kind: 'zip', op: 'install', file: { id: 'f', name: 'demo.zip', sha256: 'ab'.repeat(32), size: 10 }, installCommand: 'setup.exe /S', uninstallCommand: null,
    detection: { kind: 'file', path: 'C:\\x' }, expectedExitCodes: [0, 3010], timeoutSeconds: 600,
  }, 'job1-demo.zip');
  assert.deepEqual(zipJob.attachment, { name: 'job1-demo.zip', sha256: 'ab'.repeat(32) });
  assert.equal(zipJob.type, 'install-zip');
  assert.deepEqual(zipJob.expectedExitCodes, [0, 3010]);
  const script = helperJobFor('job2', { kind: 'script', language: 'powershell', name: 's', version: 1, body: 'param($T)', params: [{ name: 'T', value: 'v4lue', secret: true }], expectedExitCodes: [0], timeoutSeconds: 60 }, null);
  assert.deepEqual(script.payload.parameters, { T: 'v4lue' });
  assert.deepEqual(script.payload.secretNames, ['T']);
  const winget = helperJobFor('job3', { kind: 'winget', op: 'uninstall', id: '7zip.7zip', version: null, timeoutSeconds: 600 }, null);
  assert.deepEqual(winget.payload, { id: '7zip.7zip', version: null, op: 'uninstall' });
  assert.throws(() => helperJobFor('j', { kind: 'winget', op: 'install', id: '7zip; calc', version: null, timeoutSeconds: 60 }, null), /not a winget package id/);
});
