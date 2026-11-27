// Item 53: a machine's own page and the search, on the fake homelab through the HTTP API, as the UI asks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { healthChecks, installedPackages, jobs, rings, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { createJob, JobRunner } from '../jobs/engine';
import { PATCH } from '../jobs/patch';
import { discoverAll } from './inventory';
import { collectAllStates } from './state';
import { setTargetRing } from './rings';
import { likeAny } from './search';
import type { TargetRow } from './targets';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId: string;
let runner: JobRunner;
let docker01: TargetRow;
let host: TargetRow;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
  runner = new JobRunner(ctx, { pollScale: 0 });
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  await addFakeTarget(ctx, userId, 'windows', 'app01', 'app01');
  host = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);
  await collectAllStates(ctx);
});
after(async () => {
  await app.close();
  await ctx.close();
});

const get = async (url: string) => {
  const r = await app.inject({ method: 'GET', url, headers: { cookie } });
  return { status: r.statusCode, body: r.json() };
};

test('the machine page gathers what the app knows, each part from the service that knows it', async () => {
  const [ring] = await ctx.db.select().from(rings).where(eq(rings.name, 'Standard'));
  await setTargetRing(ctx, userId, docker01.id, ring.id);
  await ctx.db.insert(healthChecks).values({ targetId: docker01.id, kind: 'command', config: { command: 'true', expectExit: 0 }, subject: '' });
  const job = await createJob(ctx, { type: PATCH, target: docker01, dryRun: false, trigger: 'manual', createdBy: userId, params: {} });
  for (let i = 0; i < 30; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, job.id));
    if (['succeeded', 'failed', 'rolled_back', 'stopped'].includes(j.status)) break;
    ctx.clock.advance(61_000);
  }

  const { status, body: m } = await get(`/api/v1/machines/${docker01.id}`);
  assert.equal(status, 200);
  assert.equal(m.target.name, 'docker01');
  assert.equal(m.guest.vmid, 101, 'its Proxmox guest');
  // The Status page's own row, so the two never disagree.
  assert.equal(m.status.error, null);
  assert.ok(m.status.data.row.reasons.length > 0);
  assert.equal(m.status.data.row.link, `/machines/${docker01.id}`, 'the Status page links here');
  // The ring and window, as the planner sees them.
  assert.equal(m.policy.data.ring.name, 'Standard');
  assert.ok(['up_to_date', 'waiting', 'due', 'overdue', 'held'].includes(m.policy.data.status));
  // The safety net a job would take.
  assert.equal(m.safetyNet.data.kind, 'snapshot');
  assert.match(m.safetyNet.data.text, /Proxmox snapshot of VM 101/);
  assert.equal(m.checks.data.length, 1);
  assert.equal(m.backup.data.configured, false, 'no backup server is set');
  assert.ok(Array.isArray(m.certificates.data));
  assert.ok(Array.isArray(m.schedules.data));
  // The history: the job, newest first, linked.
  const entry = m.timeline.data.find((e: { jobId: string | null }) => e.jobId === job.id);
  assert.ok(entry, 'the patch job is in its history');
  assert.equal(entry.kind, 'job');
  const times = m.timeline.data.map((e: { at: string }) => e.at);
  assert.deepEqual(times, [...times].sort().reverse(), 'newest first');
});

test('a machine that is not linked has no safety net, and says how to get one', async () => {
  // A Linux machine that is no guest of the fake Proxmox node.
  const loner = await addFakeTarget(ctx, userId, 'linux', 'loner');
  const { body: m } = await get(`/api/v1/machines/${loner.id}`);
  assert.equal(m.guest, null);
  assert.equal(m.safetyNet.data.kind, 'none');
  assert.match(m.safetyNet.data.text, /not linked to a Proxmox guest/);
  assert.match(m.safetyNet.data.detail, /Edit/);
});

test('a Docker host lists its containers, which link to its page', async () => {
  const { body: m } = await get(`/api/v1/machines/${host.id}`);
  assert.equal(m.safetyNet.data.kind, 'container');
  assert.equal(m.policy.data, null, 'a Docker host takes no ring of its own');
  assert.ok(m.status.data.containers.length > 0);
  for (const c of m.status.data.containers) assert.equal(c.link, `/machines/${host.id}#containers`);
});

test('an unknown machine is a 404, and an id that is not one is refused', async () => {
  assert.equal((await get('/api/v1/machines/00000000-0000-4000-8000-00000000abcd')).status, 404);
  assert.equal((await get('/api/v1/machines/not-an-id')).status, 400);
});

test('the search finds machines, containers, packages, CVEs, jobs and rings by name', async () => {
  await ctx.db.insert(installedPackages).values({ targetId: docker01.id, name: 'openssl', arch: 'amd64', version: '3.5.1-1', firstSeenAt: new Date() }).onConflictDoNothing();
  const hits = async (q: string) => (await get(`/api/v1/search?q=${encodeURIComponent(q)}`)).body.hits as Array<{ group: string; title: string; link: string }>;

  const m = [...await hits('docker'), ...await hits('portainer')];
  assert.ok(m.some((h) => h.group === 'Machines' && h.title === 'docker01' && h.link === `/machines/${docker01.id}`), JSON.stringify(m));
  assert.ok(m.some((h) => h.group === 'Containers' && h.link === `/machines/${host.id}#containers`), JSON.stringify(m));
  const p = await hits('opens');
  assert.ok(p.some((h) => h.group === 'Packages' && h.title === 'openssl' && h.link === '/installed?name=openssl'), JSON.stringify(p));
  const j = await hits('docker01');
  assert.ok(j.some((h) => h.group === 'Jobs' && h.link.startsWith('/jobs/')), 'a job by its machine');
  const r = await hits('stand');
  assert.ok(r.some((h) => h.group === 'Rings' && h.title === 'Standard'), JSON.stringify(r));
  // A CVE only by the start of its id; a finding of the fakes is found.
  const anyCve = (await ctx.db.execute<{ vuln_id: string }>(`select vuln_id from findings where vuln_id like 'CVE-%' and resolved_at is null limit 1` as never));
  const id = (anyCve as unknown as { rows?: Array<{ vuln_id: string }> }).rows?.[0]?.vuln_id ?? (anyCve as unknown as Array<{ vuln_id: string }>)[0]?.vuln_id;
  if (id) {
    const c = await hits(id);
    assert.ok(c.some((h) => h.group === 'CVEs' && h.title === id), `the CVE ${id}`);
  }
  assert.deepEqual((await hits('cve')).filter((h) => h.group === 'CVEs'), [], 'too short to look among CVEs');
});

test('the search treats % and _ as text, and refuses an empty or long term', async () => {
  assert.equal(likeAny('50%_off\\'), '%50\\%\\_off\\\\%');
  const pct = await get('/api/v1/search?q=%25');
  assert.equal(pct.status, 200);
  assert.deepEqual(pct.body.hits, [], 'a % alone matches nothing, not everything');
  assert.equal((await get('/api/v1/search?q=')).status, 400);
  assert.equal((await get(`/api/v1/search?q=${'a'.repeat(101)}`)).status, 400);
});
