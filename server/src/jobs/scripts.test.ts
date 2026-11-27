// Script jobs (item 16.2) on the fake homelab: the library (immutable versions,
// parameters, secret defaults), the job chain (dry run with the exact plan, success,
// a wrong exit code, a timeout, a script that breaks the machine, no safety net),
// Windows through the helper interface, and a secret parameter that must not appear
// in the log, the summary, the plan, the job API, the text export, events or mail.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, jobLogs, jobs, jobSteps, schedules, scriptVersions, users } from '../db/schema';
import { discoverAll } from '../services/inventory';
import { getTargetRow, type TargetRow } from '../services/targets';
import { JobRunner } from './engine';
import { addScriptVersion, createScript, scriptViews } from '../services/scripts';
import { createSchedule, previewSchedule, runScheduleNow, type ScheduleInput } from '../services/schedules';
import { sendPendingMail } from '../services/notify';
import { saveMailConfig } from '../services/mail';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { jobOutcome } from './story';

const SECRET = 'hunter2-VERY-secret-value';
let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId: string;
let runner: JobRunner;
let docker01: TargetRow;
let app01: TargetRow;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  [{ id: userId }] = await ctx.db.select({ id: users.id }).from(users);
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  app01 = await addFakeTarget(ctx, userId, 'windows', 'app01');
  await discoverAll(ctx);
  docker01 = await getTargetRow(ctx, docker01.id);
  app01 = await getTargetRow(ctx, app01.id);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => {
  await app.close();
  await ctx.close();
});

beforeEach(async () => {
  await ctx.db.delete(schedules);
  await ctx.db.delete(jobs);
  await ctx.db.delete(events);
  for (const h of ctx.world.hosts.values()) {
    h.scripts = {};
    h.broken = false;
    h.reachable = true;
  }
  ctx.world.host('app01').helperVersion = ctx.world.host('dc01').helperVersion;
});

const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

let n = 0;
async function script(over: Partial<Parameters<typeof createScript>[2]> = {}) {
  n++;
  return createScript(ctx, userId, {
    name: `clean-tmp-${n}`, language: 'sh', description: 'Removes old files',
    body: 'find /tmp -mtime +"$days" -delete\necho "done"',
    params: [
      { name: 'days', description: 'Age in days', default: '7' },
      { name: 'token', description: 'An API token', secret: true, required: true },
    ],
    expectedExitCodes: [0], timeoutSeconds: 120,
    ...over,
  });
}

async function schedule(scriptId: string, target: TargetRow, over: Partial<ScheduleInput> = {}) {
  const i: ScheduleInput = {
    name: `run-${Math.random().toString(36).slice(2, 8)}`, what: { kind: 'script', itemId: scriptId, version: 1, op: 'run' },
    targeting: { kind: 'targets', ids: [target.id] }, timing: { kind: 'manual' }, confirmedTargetIds: [target.id], secrets: { token: SECRET }, ...over,
  };
  return createSchedule(ctx, userId, i);
}

const jobsOf = async (scheduleId: string) => ctx.db.select().from(jobs).where(eq(jobs.scheduleId, scheduleId));
const logsOf = async (jobId: string) => (await ctx.db.select().from(jobLogs).where(eq(jobLogs.jobId, jobId))).map((l) => l.message).join('\n');

/** Saves, runs the dry run, then a real run; returns the real job. */
async function realRun(scriptId: string, target: TargetRow, over: Partial<ScheduleInput> = {}) {
  const s = await schedule(scriptId, target, over);
  await runner.drain();
  const [dry] = await jobsOf(s.id);
  assert.equal(dry.status, 'succeeded', `dry run: ${dry.summary}`);
  const r = await runScheduleNow(ctx, userId, s.id);
  assert.equal(r.jobs[0].dryRun, false);
  return { s, dry, job: await finish(r.jobs[0].id) };
}

/** Runs a job to its end, moving the fake clock past its waits (health checks retry a minute apart). */
async function finish(jobId: string) {
  for (let i = 0; i < 20; i++) {
    await runner.drain();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
    if (j.status !== 'waiting') return j;
    ctx.clock.advance(2 * 60_000);
  }
  throw new Error('the job did not finish');
}

test('the dry run plans exactly what would run: the script, its parameters (secret hidden), the safety net', async () => {
  const { script: sc } = await script();
  const s = await schedule(sc.id, docker01);
  const [dry] = await jobsOf(s.id);
  assert.equal(dry.dryRun, true);
  const steps = await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, dry.id));
  assert.equal(steps.find((x) => x.key === 'apply')!.title, `Run ${sc.name} v1`);
  await runner.drain();
  const [done] = await ctx.db.select().from(jobs).where(eq(jobs.id, dry.id));
  assert.equal(done.status, 'succeeded');
  assert.equal(done.summary, 'Dry run: preflight passed; the plan is ready');
  const plan = done.plan as Record<string, any>;
  assert.equal(plan.action.script, 'find /tmp -mtime +"$days" -delete\necho "done"');
  assert.deepEqual(plan.action.parameters, ['days = "7"', 'token = (secret, hidden)']);
  assert.match(plan.safetyNet, /Proxmox snapshot of qemu 101 on pve/);
  assert.match(plan.action.runsAs, /root/);
  assert.equal(JSON.stringify(plan).includes(SECRET), false);
  // Nothing ran on the machine in the dry run.
  assert.equal(ctx.world.calls.some((c) => c.startsWith(`linux:runAction:docker01`)), false);
});

test('a real run: snapshot, the script, health check; output in the job log; the secret never shown', async () => {
  const { script: sc } = await script();
  const { job } = await realRun(sc.id, docker01, { what: { kind: 'script', itemId: sc.id, version: 1, op: 'run', params: { days: '3' } } });
  assert.equal(job.status, 'succeeded', job.summary ?? '');
  assert.match(job.summary ?? '', /exited 0 after .*; healthy$/);
  const log = await logsOf(job.id);
  assert.match(log, /days=3/);
  assert.match(log, /token=\[secret\]/);
  assert.equal(log.includes(SECRET), false);
  assert.ok(ctx.world.calls.some((c) => c.startsWith('hv:createSnapshot:101:')));
  assert.ok(ctx.world.calls.includes(`linux:runAction:docker01:script:run:${sc.name}`));
  // The job API shows the names of secret parameters, never their sealed or plain value.
  const api = await call('GET', `/api/v1/jobs/${job.id}`);
  assert.equal(api.statusCode, 200);
  assert.equal(api.body.includes(SECRET), false);
  assert.deepEqual(api.json().job.params.secretNames, ['token']);
  assert.equal(api.json().job.params.secrets, undefined);
  const text = await call('GET', `/api/v1/jobs/${job.id}/log.txt`);
  assert.equal(text.body.includes(SECRET), false);
  assert.match(text.body, /token=\[secret\]/);
  // Schedules and scripts never return it either.
  const sch = await call('GET', '/api/v1/schedules');
  assert.equal(sch.body.includes(SECRET), false);
  assert.match(sch.body, /"secretsSet":\["token"\]/);
});

test('a wrong exit code fails the run and rolls back to the snapshot; the secret stays out of the event and the mail', async () => {
  const { script: sc } = await script({ body: 'echo "using $token"; exit 3' });
  ctx.world.host('docker01').scripts[sc.name] = { exitCode: 3, output: [`using ${SECRET}`] };
  await saveMailConfig(ctx, userId, { enabled: true, host: 'mail.test', port: 587, security: 'starttls', username: 'homelab@mail.test', password: 'smtp-pass-8f2a71', verifyTls: true, from: 'Homelab <homelab@mail.test>', to: ['owner@mail.test'], baseUrl: 'http://homelab.lan:3400/' });
  const { job } = await realRun(sc.id, docker01);
  assert.equal(job.status, 'rolled_back', job.summary ?? '');
  assert.match(job.summary ?? '', /^Rolled back after .*exited with 3, expected 0; healthy again$/);
  assert.equal(jobOutcome(job).kind, 'rolled_back');
  assert.equal(jobOutcome(job).cause, 'apply');
  const log = await logsOf(job.id);
  assert.match(log, /using \[secret\]/);
  assert.equal(log.includes(SECRET), false);
  assert.ok(ctx.world.calls.some((c) => c.startsWith('hv:rollbackSnapshot:101:')));
  const evs = await ctx.db.select().from(events).where(eq(events.jobId, job.id));
  const rb = evs.find((e) => e.type === 'rollback_performed')!;
  assert.match(rb.title, /docker01: script .* rolled back/);
  // D-164 (the lab): the script's last line ended the cause and ran into "The guest was rolled back".
  assert.match(rb.body ?? '', /expected 0\. The guest was rolled back/);
  assert.equal(JSON.stringify(evs).includes(SECRET), false);
  await sendPendingMail(ctx);
  const sent = ctx.mailer.sent.map((m) => `${m.subject}\n${m.text}`).join('\n');
  assert.match(sent, /rolled back/);
  assert.equal(sent.includes(SECRET), false);
});

test('a timeout stops the script and rolls back', async () => {
  const { script: sc } = await script({ timeoutSeconds: 30 });
  ctx.world.host('docker01').scripts[sc.name] = { hangs: true };
  const { job } = await realRun(sc.id, docker01);
  assert.equal(job.status, 'rolled_back');
  assert.match(job.summary ?? '', /did not finish within 30 s and was stopped/);
});

test('a script that breaks the machine fails the health check and is rolled back', async () => {
  const { script: sc } = await script();
  ctx.world.host('docker01').scripts[sc.name] = { breaks: true };
  const { job } = await realRun(sc.id, docker01);
  assert.equal(job.status, 'rolled_back');
  assert.match(job.summary ?? '', /after a failed health check; healthy again/);
  assert.equal(jobOutcome(job).cause, 'health');
});

test('with the safety net switched off: no snapshot, nothing rolled back, the failure is reported', async () => {
  const { script: sc } = await script();
  ctx.world.host('docker01').scripts[sc.name] = { exitCode: 1 };
  const before = ctx.world.calls.filter((c) => c.startsWith('hv:createSnapshot')).length;
  const { dry, job } = await realRun(sc.id, docker01, { safetyNet: false });
  assert.match(String((dry.plan as Record<string, unknown>).safetyNet), /Switched off for this job/);
  assert.equal(job.status, 'failed');
  assert.match(job.summary ?? '', /exited with 1, expected 0; there was no safety net, so nothing was rolled back/);
  assert.equal(ctx.world.calls.filter((c) => c.startsWith('hv:createSnapshot')).length, before);
  const [ev] = await ctx.db.select().from(events).where(eq(events.type, 'job_failed'));
  assert.match(ev.body, /There was no safety net, so nothing was rolled back/);
});

test('Windows: PowerShell scripts go through the helper interface, no longer labelled as fakes only (item 48)', async () => {
  const { script: sc } = await script({ language: 'powershell', body: 'param($days, $token)\nWrite-Output "days $days"\nexit 0' });
  const { dry, job } = await realRun(sc.id, app01);
  const checks = (dry.plan as Record<string, any>).checks as Array<{ name: string; warning?: boolean }>;
  assert.equal(checks.some((c) => c.name === 'Verified only against fakes'), false, 'ran for real on the lab in item 48');
  assert.match((dry.plan as Record<string, any>).action.runsAs, /SYSTEM, through the Windows helper/);
  assert.equal(job.status, 'succeeded', job.summary ?? '');
  const log = await logsOf(job.id);
  assert.doesNotMatch(log, /only been verified against fakes/);
  assert.equal(log.includes(SECRET), false);
  const views = await scriptViews(ctx);
  const work = await previewSchedule(ctx, { what: { kind: 'script', itemId: sc.id, version: 1 }, targeting: { kind: 'targets', ids: [app01.id] }, timing: { kind: 'manual' } });
  assert.match(work.work.notes[0], /ran for real on Windows Server 2025/);
  assert.ok(views.length);
});

test('Windows: an older helper stops the job in preflight and says which version is needed', async () => {
  const { script: sc } = await script({ language: 'powershell', body: 'exit 0' });
  ctx.world.host('app01').helperVersion = '1.0.0';
  const s = await schedule(sc.id, app01);
  await runner.drain();
  const [dry] = await jobsOf(s.id);
  assert.equal(dry.status, 'stopped');
  assert.match(dry.summary ?? '', /Windows helper for this job: Version 1\.0\.0 is older than 1\.1\.0/);
});

test('a script version never changes: a new version is added beside it', async () => {
  const { script: sc, version: v1 } = await script();
  const v2 = await addScriptVersion(ctx, userId, sc.id, { body: 'echo v2', params: [{ name: 'token', secret: true, keepDefault: true }], note: 'shorter' });
  assert.equal(v2.version, 2);
  const [still] = await ctx.db.select().from(scriptVersions).where(eq(scriptVersions.id, v1.id));
  assert.equal(still.body, v1.body);
  const view = (await scriptViews(ctx)).find((s) => s.id === sc.id)!;
  assert.deepEqual(view.versions.map((v) => v.version), [2, 1]);
  // There is no way to edit a version through the API.
  const put = await call('PUT', `/api/v1/scripts/${sc.id}/versions`, { body: 'x' });
  assert.equal(put.statusCode, 404);
});

test('a secret default is sealed and never returned; validation says what is wrong', async () => {
  const { script: sc, version } = await script({ params: [{ name: 'apikey', secret: true, default: 'default-secret-123' }] });
  assert.ok(version.params[0].defaultSealed?.startsWith('v1.'));
  const res = await call('GET', '/api/v1/scripts');
  assert.equal(res.body.includes('default-secret-123'), false);
  const p = res.json().scripts.find((s: { id: string }) => s.id === sc.id).versions[0].params[0];
  assert.deepEqual(p, { name: 'apikey', description: '', default: null, secret: true, required: false, hasDefault: true });
  const bad = async (over: Partial<Parameters<typeof createScript>[2]>, re: RegExp) => assert.rejects(script(over), re);
  await bad({ params: [{ name: 'PATH' }] }, /replace a variable the shell itself uses/);
  await bad({ params: [{ name: '1x' }] }, /not a parameter name/);
  await bad({ params: [{ name: 'a' }, { name: 'A' }] }, /appears twice/);
  await bad({ expectedExitCodes: [] }, /Expected exit codes/);
  await bad({ timeoutSeconds: 5 }, /10 seconds to 24 hours/);
  await bad({ body: '   ' }, /empty/);
  await bad({ params: [{ name: 's', secret: true, default: 'ab' }] }, /too short/);
});

test('a required secret without a value stops the schedule from being saved', async () => {
  const { script: sc } = await script();
  const p = await previewSchedule(ctx, { what: { kind: 'script', itemId: sc.id, version: 1 }, targeting: { kind: 'targets', ids: [docker01.id] }, timing: { kind: 'manual' } });
  await assert.rejects(createSchedule(ctx, userId, {
    name: 'no-secret', what: { kind: 'script', itemId: sc.id, version: 1 }, targeting: { kind: 'targets', ids: [docker01.id] },
    timing: { kind: 'manual' }, confirmedTargetIds: p.resolution.included.map((t) => t.id),
  }), /"token" needs a value/);
});
