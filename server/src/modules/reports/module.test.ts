// Item 33 end to end: reports written by a language model, on the fake homelab, with a fake model
// server on 127.0.0.1 behind the app's one language model (Settings, Language model). The facts come
// from real jobs of the fake homelab; the model's answers are scripted: one that keeps the rule, one
// that breaks it and is corrected, one that keeps breaking it and is dropped. Then the schedule and
// the mail, and what the vulnerability watch adds.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../../test/helpers';
import { addFakeTarget } from '../../test/fixtures';
import { seedDemoWorld } from '../../providers/fake/world';
import { findings, jobs, llmCalls, settings, users, vulnRatings } from '../../db/schema';
import { buildApp } from '../../http/app';
import { ensureSetupToken } from '../../auth/sessions';
import { discoverAll } from '../../services/inventory';
import { collectAllStates } from '../../services/state';
import { saveMailConfig } from '../../services/mail';
import { createJob, JobRunner } from '../../jobs/engine';
import { PATCH } from '../../jobs/patch';
import { reports } from './index';
import { vulnWatch } from '../vuln-watch';
import { getTargetRow, type TargetRow } from '../../services/targets';

interface Call { path: string; body: Record<string, any> }
let calls: Call[] = [];
/** What the fake model answers, given the facts it was sent; one entry per request, the last repeats. */
let script: Array<(facts: Array<{ id: string; section: string; text: string }>) => unknown> = [];
let server: http.Server;
let base = '';
let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId = '';
let docker01: TargetRow;


const MOD = '/api/v1/modules/reports';
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

/** The facts as the model reads them, from the user message of a request. */
function factsOf(body: Record<string, any>) {
  const user = (body.messages as Array<{ role: string; content: string }>).find((m) => m.role === 'user')!.content;
  let section = '';
  const out: Array<{ id: string; section: string; text: string }> = [];
  for (const line of user.split('\n')) {
    const s = /^Section (\w+) /.exec(line);
    if (s) section = s[1];
    const f = /^\[(F\d+)\] (.*)$/.exec(line);
    if (f) out.push({ id: f[1], section, text: f[2] });
  }
  return out;
}
/** A report that keeps the rule: each section cites its facts and states nothing else. */
const good = (facts: Array<{ id: string; section: string }>) => ({
  summary: `A calm period; the details are below [${facts[0].id}].`,
  sections: [...new Set(facts.map((f) => f.section))].map((key) => ({ key, text: `This is what the app recorded ${facts.filter((f) => f.section === key).map((f) => `[${f.id}]`).join('')}.` })),
});

before(async () => {
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      const body = data ? JSON.parse(data) : {};
      calls.push({ path: req.url ?? '', body });
      const next = script.length > 1 ? script.shift()! : script[0];
      const content = JSON.stringify(next(factsOf(body)));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ model: body.model, message: { role: 'assistant', content }, done: true }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  ctx = await createTestContext({}, [], [reports, vulnWatch]);
  seedDemoWorld(ctx.world);
  ctx.clock.set(new Date('2026-11-26T08:00:00Z'));
  await ctx.db.insert(settings).values({ key: 'modules.enabled', value: { reports: true, 'vuln-watch': true } });
  await ctx.modules.start();
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');

  await discoverAll(ctx);
  await collectAllStates(ctx);
  // Two real jobs of the fake homelab: one patched, one rolled back (web-lab's update breaks nginx).
  const runner = new JobRunner(ctx, { pollScale: 0 });
  const runJob = async (t: TargetRow) => {
    const j = await createJob(ctx, { type: PATCH, target: await getTargetRow(ctx, t.id), dryRun: false, trigger: 'manual', createdBy: userId, nodeKey: 'pve:pve' });
    for (let i = 0; i < 30; i++) {
      await runner.drain();
      const [row] = await ctx.db.select().from(jobs).where(eq(jobs.id, j.id));
      if (['succeeded', 'rolled_back', 'failed', 'stopped'].includes(row.status)) break;
      ctx.clock.advance(61_000);
    }
  };
  await runJob(docker01);
  // A second update on docker01 breaks its health check: rolled back, the version held.
  const h = ctx.world.host('docker01');
  h.updates = [{ name: 'libfoo', currentVersion: '1.0', newVersion: '2.0', security: false, severity: null }];
  await collectAllStates(ctx);
  h.healthFailsAfterApply = true;
  await runJob(docker01);
  h.healthFailsAfterApply = false;
  ctx.clock.advance(60_000);
  await saveMailConfig(ctx, userId, {
    enabled: true, host: 'mail.test', port: 587, security: 'starttls', username: '', password: null, verifyTls: true,
    from: 'homelab@mail.test', to: ['owner@mail.test'], baseUrl: 'https://homelab.lan',
  });
});
after(async () => {
  server.close();
  await app.close();
  await ctx.close();
});

async function writeNow(days = 7) {
  calls = [];
  const r = await call('POST', `${MOD}/write`, { days });
  assert.equal(r.statusCode, 200, r.body);
  for (let i = 0; i < 200 && (await call('GET', `${MOD}/overview`)).json().writing; i++) await new Promise((x) => setTimeout(x, 20));
  const o = (await call('GET', `${MOD}/overview`)).json();
  return (await call('GET', `${MOD}/reports/${o.reports[0].id}`)).json();
}

test('without a language model set up, nothing is written', async () => {
  const o = (await call('GET', `${MOD}/overview`)).json();
  assert.equal(o.model, null);
  const r = await call('POST', `${MOD}/write`, { days: 7 });
  assert.equal(r.statusCode, 400);
  assert.match(r.json().error, /Settings, Language model/);
});

test('a report that keeps to the facts is kept, names its model, and cites where each fact is checked', async () => {
  assert.equal((await call('PUT', '/api/v1/settings/llm', { kind: 'ollama', url: base, model: 'qwen2.5:14b', contextSize: 8192, maxTokens: 16000 })).statusCode, 200);
  script = [good];
  const { report, mail } = await writeNow();
  assert.equal(report.state, 'done', JSON.stringify(report.problems));
  assert.equal(report.model, 'qwen2.5:14b');
  assert.equal(report.kind, 'ollama');
  assert.equal(report.attempts, 1);
  // The facts are the app's: the patch on docker01 and the rollback on web-lab, each with its job.
  const patched = report.facts.find((f: { section: string }) => f.section === 'patched');
  assert.match(patched.text, /^docker01: Installed \d+ updates?/);
  assert.match(patched.link, /^\/jobs\/[0-9a-f-]{36}$/);
  const rolled = report.facts.find((f: { section: string }) => f.section === 'rolled_back');
  assert.match(rolled.text, /^docker01: Rolled back after a failed health check; healthy again/);
  assert.ok(report.facts.some((f: { section: string; text: string }) => f.section === 'waiting' && /held back after a rollback/.test(f.text)), 'the held versions wait for the owner');
  // What went to the model: the app's one model through Ollama's native API, the schema, the facts.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/chat');
  assert.equal(calls[0].body.think, false);
  assert.deepEqual(calls[0].body.format.required, ['summary', 'sections']);
  assert.match(calls[0].body.messages[1].content, /\[F1\] docker01: Installed/);
  assert.match(calls[0].body.messages[0].content, /Every number, machine name and CVE id you write must appear in the facts/);
  // Marked as written by a language model, with links into the app.
  assert.match(mail, /^Written by a language model: qwen2\.5:14b \(ollama\)\./);
  assert.match(mail, /\[F1\] docker01: Installed .* \{\{app:\/jobs\/[0-9a-f-]{36}\}\}/);
});

test('a failure that a later job of the same kind fixed no longer waits for the owner (as the overview says)', async () => {
  // Found on the lab: eight old helper-install failures, each followed by a good install, were "waiting".
  const [ok] = await ctx.db.select().from(jobs).where(eq(jobs.status, 'succeeded'));
  const at = new Date(ok.finishedAt!.getTime() - 60_000);
  await ctx.db.insert(jobs).values({
    type: ok.type, status: 'stopped', targetId: ok.targetId, zoneId: ok.zoneId, executor: ok.executor, trigger: 'manual',
    summary: 'Preflight failed: Package manager free: In use', createdAt: at, startedAt: at, finishedAt: at,
  });
  script = [good];
  const { report } = await writeNow();
  assert.equal(report.facts.filter((f: { text: string }) => /Preflight failed: Package manager free/.test(f.text)).length, 0);
});

test('a report that brings in a number of its own is corrected once, or dropped', async () => {
  const bad = (facts: Array<{ id: string; section: string }>) => ({ ...good(facts), summary: `Twelve machines were patched [${facts[0].id}], 99 percent of them cleanly [${facts[0].id}].` });
  script = [bad, good];
  let { report } = await writeNow();
  assert.equal(report.state, 'done');
  assert.equal(report.attempts, 2);
  assert.equal(calls.length, 2);
  const retry = calls[1].body.messages.at(-1).content as string;
  assert.match(retry, /Your report broke the rules:\n- the summary: "Twelve machines were patched \[F1\], 99 percent of them cleanly \[F1\]\." has the number 99, which is not in the facts it cites/);
  assert.match(retry, /the number "twelve"/);

  script = [bad];
  ({ report } = await writeNow());
  assert.equal(report.state, 'dropped');
  assert.ok(report.problems.some((p: string) => /the number 99/.test(p)));
  assert.equal(report.summary, '', 'nothing of a dropped report is shown');
  const again = (await call('GET', `${MOD}/reports/${report.id}`)).json();
  assert.equal(again.mail, null, 'and nothing of it is mailed');
  // Item 35b: every attempt is counted, named after the module that made it.
  const purposes = (await ctx.db.select({ p: llmCalls.purpose }).from(llmCalls)).map((r) => r.p);
  assert.ok(purposes.includes('reports.report') && purposes.includes('reports.report-retry'), purposes.join());
  assert.ok(purposes.every((p) => p.startsWith('reports.')), purposes.join());
});

test('a machine the facts do not name is not let through', async () => {
  const stranger = (facts: Array<{ id: string; section: string }>) => ({ ...good(facts), summary: `pve was also looked at [${facts[0].id}].` });
  script = [stranger];
  const { report } = await writeNow();
  assert.equal(report.state, 'dropped');
  assert.ok(report.problems.some((p: string) => /has the machine pve, which is not in the facts it cites/.test(p)), JSON.stringify(report.problems));
});

test('with the vulnerability watch on, what is unpatched is in the facts', async () => {
  script = [good];
  assert.equal((await writeNow()).report.facts.filter((f: { section: string }) => f.section === 'unpatched').length, 0, 'no CVE known yet');
  const now = ctx.clock.now();
  await ctx.db.insert(findings).values({ targetId: docker01.id, subject: '', source: 'dnf', vulnId: 'CVE-2024-3094', pkg: 'xz-libs', installedVersion: '5.6.0', fixedVersion: '5.4.6', severity: 'CRITICAL', fixAvailable: true, title: 'xz', firstSeenAt: now, lastSeenAt: now });
  script = [good];
  const { report } = await writeNow();
  const unpatched = report.facts.filter((f: { section: string }) => f.section === 'unpatched');
  assert.equal(unpatched.length, 1);
  assert.match(unpatched[0].text, /^CVE-2024-3094 \(critical, the scanner\) is open on docker01; a fixed version exists\.$/);
  assert.equal(unpatched[0].link, '/m/vuln-watch');
});

test('a CVE the scanner calls medium and the NVD critical is reported as the vulnerability watch shows it (found on the lab)', async () => {
  const now = ctx.clock.now();
  await ctx.db.insert(findings).values({ targetId: docker01.id, subject: '', source: 'dnf', vulnId: 'CVE-2026-4738', pkg: 'zlib', installedVersion: '1.3.2', fixedVersion: '1.4', severity: 'MEDIUM', fixAvailable: true, title: 'zlib', firstSeenAt: now, lastSeenAt: now });
  script = [good];
  let unpatched = (await writeNow()).report.facts.filter((f: { section: string }) => f.section === 'unpatched');
  assert.ok(unpatched.some((f: { text: string }) => f.text === '1 more CVE is open besides the 1 above.'), 'without a rating: the scanner\'s medium');
  // What the vulnerability watch does after fetching it (findings.rate).
  await ctx.db.insert(vulnRatings).values({ vulnId: 'CVE-2026-4738', severity: 'CRITICAL', score: 9.4, source: 'NVD', summary: 'Improper restriction of operations within a memory buffer in zlib.', moduleId: 'vuln-watch', updatedAt: now });
  script = [good];
  unpatched = (await writeNow()).report.facts.filter((f: { section: string }) => f.section === 'unpatched');
  assert.equal(unpatched.find((f: { cves: string[] }) => f.cves.includes('CVE-2026-4738'))?.text, 'CVE-2026-4738 (critical 9.4, NVD) is open on docker01; a fixed version exists. What it is: Improper restriction of operations within a memory buffer in zlib.');
  assert.ok(!unpatched.some((f: { text: string }) => /none rated high or critical/.test(f.text)));
  await ctx.db.delete(vulnRatings);
  await ctx.db.delete(findings).where(eq(findings.vulnId, 'CVE-2026-4738'));
});

test('on a schedule: written and mailed once per slot, never for a slot that passed before', async () => {
  const sched = ctx.modules.tasks().find((t) => t.name === 'module:reports:schedule')!;
  const today = ctx.clock.now();
  const r = await call('PUT', `${MOD}/settings`, { schedule: 'weekly', day: today.getDay(), hour: 7 });
  assert.equal(r.statusCode, 200, r.body);
  ctx.mailer.clear();
  script = [good];
  await sched.run(ctx);
  assert.equal(ctx.mailer.sent.length, 0, 'switched on after today\'s slot: the next one, not this one');
  ctx.clock.advance(7 * 86_400_000);
  await sched.run(ctx);
  await sched.run(ctx);
  assert.equal(ctx.mailer.sent.length, 1, 'once per slot');
  const m = ctx.mailer.sent[0];
  assert.match(m.subject, /Weekly report, written by a language model/);
  assert.match(m.text, /^Written by a language model: qwen2\.5:14b \(ollama\)/);
  assert.match(m.text, /https:\/\/homelab\.lan\/jobs\/[0-9a-f-]{36}/, 'links into the app');
  assert.doesNotMatch(m.text, /\{\{app:/);
});
