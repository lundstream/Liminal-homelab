// Item 9: mail settings (sealed password), immediate mail for the brief's events
// (grouped, retried, never piling up while mail is off), unreachable targets and
// missed deadlines detected once per occurrence, and the weekly summary.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { events, findings, rings, settings, targetStates, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { emitEvent } from '../jobs/engine';
import { discoverAll } from './inventory';
import { collectAllStates } from './state';
import { setTargetRing } from './rings';
import { setSetting } from './settings';
import { getMailConfig, saveMailConfig, type MailConfigInput } from './mail';
import { buildWeeklyReport, detectEvents, eventText, heldLine, maybeSendWeekly, sendPendingMail, weeklySlot } from './notify';
import type { TargetRow } from './targets';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId: string;
let docker01: TargetRow;

const MAIL: MailConfigInput = {
  enabled: true, host: 'mail.test', port: 587, security: 'starttls', username: 'homelab@mail.test', password: 'smtp-pass-8f2a71',
  verifyTls: true, from: 'Homelab <homelab@mail.test>', to: ['owner@mail.test'], baseUrl: 'http://homelab.lan:3400/',
};

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  await discoverAll(ctx);
  await collectAllStates(ctx);
});
after(async () => {
  await app.close();
  await ctx.close();
});
beforeEach(() => ctx.mailer.clear());

const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

const event = (type: string, title: string, body = 'details') =>
  emitEvent(ctx, { type, severity: 'critical', title, body, targetId: docker01.id });

test('while mail is not set up, mail events are marked and never pile up for later', async () => {
  await event('rollback_performed', 'docker01: update rolled back');
  await event('job_failed', 'docker01: Patch failed');
  const s = await sendPendingMail(ctx);
  assert.equal(s.skipped, 1);
  assert.equal(ctx.mailer.sent.length, 0);
  const rows = await ctx.db.select().from(events);
  assert.deepEqual(rows.map((r) => r.mailStatus).sort(), ['mail_off', 'not_mailed']);
  assert.ok(rows.every((r) => r.notifiedAt));
});

test('the SMTP password is sealed and never returned', async () => {
  const res = await call('PUT', '/api/v1/settings/mail', MAIL);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.body.includes('smtp-pass-8f2a71'), false);
  assert.equal(res.json().mail.passwordSet, true);
  assert.equal(res.json().mail.baseUrl, 'http://homelab.lan:3400');
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, 'mail.smtp'));
  const stored = row.value as { password: string };
  assert.match(stored.password, /^v1\./);
  assert.equal(JSON.stringify(row.value).includes('smtp-pass-8f2a71'), false);

  // Saving without a password keeps it; an empty password removes it.
  const { password: _p, ...withoutPassword } = MAIL;
  await saveMailConfig(ctx, userId, withoutPassword);
  assert.equal((await getMailConfig(ctx)).passwordSet, true);
  const get = await call('GET', '/api/v1/settings/mail');
  assert.equal(get.body.includes('smtp-pass'), false);
  assert.equal(get.body.includes('v1.'), false);

  const bad = await call('PUT', '/api/v1/settings/mail', { ...MAIL, to: ['not an address'] });
  assert.equal(bad.statusCode, 400);
  const none = await call('PUT', '/api/v1/settings/mail', { ...MAIL, to: [] });
  assert.equal(none.statusCode, 400);
});

test('the test mail goes out with the unsealed password; an SMTP error comes back readable', async () => {
  const ok = await call('POST', '/api/v1/settings/mail/test');
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ctx.mailer.sent.length, 1);
  const m = ctx.mailer.sent[0];
  assert.equal(m.smtp.password, 'smtp-pass-8f2a71');
  assert.equal(m.smtp.security, 'starttls');
  assert.deepEqual(m.to, ['owner@mail.test']);
  assert.match(m.subject, /^\[\S+\] Test mail$/);
  assert.match(m.text, /http:\/\/homelab\.lan:3400\//);

  ctx.mailer.failNext = 1;
  const fail = await call('POST', '/api/v1/settings/mail/test');
  assert.equal(fail.statusCode, 400);
  assert.match(fail.json().error, /rejected the user name or password/);

  // The weekly preview shows the mail without sending it.
  const preview = await call('GET', '/api/v1/notify/weekly-preview');
  assert.equal(preview.statusCode, 200);
  assert.match(preview.json().report.subject, /^Weekly/);
  assert.equal(ctx.mailer.sent.length, 1);
});

test('an immediate mail per event, grouped by kind, with a link to the job and secrets redacted', async () => {
  await event('rollback_performed', 'docker01: update rolled back', 'The health check failed. Authorization: Bearer abcdefghijklmnop1234');
  await event('approval_needed', 'pbs: updates wait for your approval');
  await event('approval_needed', 'dc01: updates wait for your approval');
  await event('job_failed', 'docker01: Patch failed');
  const s = await sendPendingMail(ctx);
  assert.equal(s.sent, 3);
  assert.equal(ctx.mailer.sent.length, 2);
  const rollback = ctx.mailer.sent.find((m) => /rolled back/.test(m.subject))!;
  assert.match(rollback.subject, /^\[\S+\] docker01: update rolled back$/);
  assert.match(rollback.text, /The health check failed/);
  assert.equal(rollback.text.includes('abcdefghijklmnop1234'), false);
  const approvals = ctx.mailer.sent.find((m) => /approval/.test(m.subject))!;
  assert.match(approvals.subject, /2 jobs wait for your approval/);
  assert.match(approvals.text, /pbs: updates wait/);
  assert.match(approvals.text, /dc01: updates wait/);
  // A failed job is not in the brief's immediate list: weekly mail only, unless turned on.
  const failed = (await ctx.db.select().from(events).where(eq(events.type, 'job_failed'))).at(-1)!;
  assert.equal(failed.mailStatus, 'not_mailed');

  await setSetting(ctx, userId, 'notify.immediateJobFailures', true);
  await event('job_failed', 'app01: Patch failed');
  await sendPendingMail(ctx);
  assert.ok(ctx.mailer.sent.some((m) => /app01: Patch failed/.test(m.subject)));
  await setSetting(ctx, userId, 'notify.immediateJobFailures', false);
});

test('a failed send is retried with growing delays, then given up and logged', async () => {
  await event('safety_net_failed', 'web-lab: job stopped');
  ctx.mailer.failNext = 1;
  let s = await sendPendingMail(ctx);
  assert.equal(s.failed, 1);
  let [row] = await ctx.db.select().from(events).where(eq(events.title, 'web-lab: job stopped'));
  assert.equal(row.notifiedAt, null);
  assert.equal(row.mailAttempts, 1);
  assert.match(row.mailError ?? '', /rejected the user name or password/);
  // Too soon for a retry.
  s = await sendPendingMail(ctx);
  assert.equal(s.sent + s.failed, 0);
  ctx.clock.advance(61_000);
  s = await sendPendingMail(ctx);
  assert.equal(s.sent, 1);

  await event('safety_net_failed', 'web-lab: job stopped again');
  ctx.mailer.failNext = 100;
  for (let i = 0; i < 8; i++) {
    await sendPendingMail(ctx);
    ctx.clock.advance(20 * 60_000);
  }
  [row] = await ctx.db.select().from(events).where(eq(events.title, 'web-lab: job stopped again'));
  assert.equal(row.mailStatus, 'failed');
  assert.equal(row.mailAttempts, 6);
  assert.ok(row.notifiedAt);
  assert.ok(ctx.log.lines.some((l) => /giving up on a notification mail/.test(l)));
  ctx.mailer.failNext = 0;
});

test('an unreachable target is mailed once per outage, after the configured time', async () => {
  await setSetting(ctx, userId, 'notify.unreachableHours', 4);
  // The outage starts after the last successful collection.
  await collectAllStates(ctx);
  ctx.world.host('docker01').reachable = false;
  await collectAllStates(ctx);
  ctx.clock.advance(3 * 3600_000);
  await collectAllStates(ctx);
  await detectEvents(ctx);
  const count = async () => (await ctx.db.select().from(events).where(eq(events.type, 'target_unreachable'))).length;
  assert.equal(await count(), 0);
  ctx.clock.advance(2 * 3600_000);
  await collectAllStates(ctx);
  await detectEvents(ctx);
  await detectEvents(ctx);
  assert.equal(await count(), 1);
  await sendPendingMail(ctx);
  assert.ok(ctx.mailer.sent.some((m) => /docker01: unreachable for more than 4 hours/.test(m.subject)));
  ctx.world.host('docker01').reachable = true;
  await collectAllStates(ctx);
});

test('time the app itself was down does not count as the target being unreachable', async () => {
  // Item 19: after four days without the app, the first failed collection mailed
  // "unreachable for more than 4 hours" although the failure was minutes old.
  await setSetting(ctx, userId, 'notify.unreachableHours', 4);
  await collectAllStates(ctx);
  ctx.clock.advance(3 * 86400_000);
  // The real error text ends with a full stop; the mail must not end up with two.
  ctx.world.host('docker01').stateError = 'Host key changed: if the machine was reinstalled, confirm the new key; otherwise treat this as an attack.';
  await collectAllStates(ctx);
  await detectEvents(ctx);
  const count = async () => (await ctx.db.select().from(events).where(eq(events.type, 'target_unreachable'))).length;
  const before = await count();
  ctx.clock.advance(3 * 3600_000);
  await collectAllStates(ctx);
  await detectEvents(ctx);
  assert.equal(await count(), before, 'three hours of failing is not yet four');
  ctx.clock.advance(90 * 60_000);
  await collectAllStates(ctx);
  await detectEvents(ctx);
  assert.equal(await count(), before + 1);
  const [ev] = await ctx.db.select().from(events).where(eq(events.type, 'target_unreachable')).orderBy(desc(events.createdAt)).limit(1);
  assert.match(ev.body, /treat this as an attack\. Updates, rollbacks/);
  assert.doesNotMatch(ev.body, /\.\./);
  ctx.world.host('docker01').stateError = null;
  await collectAllStates(ctx);
});

test('a Proxmox node added for inventory only is never "unreachable" while its API answers (item 29)', async () => {
  // On the lab the guide's node (token, no SSH key) failed its hourly state collection by
  // design, and after four hours the app mailed "pve-p1: unreachable for more than 4 hours".
  await setSetting(ctx, userId, 'notify.unreachableHours', 4);
  const node = await addFakeTarget(ctx, userId, 'proxmox', 'pve-inv', 'pve-inv', { inventoryOnly: true });
  await discoverAll(ctx);
  const count = async () => (await ctx.db.select().from(events).where(eq(events.type, 'target_unreachable'))).length;
  const before = await count();
  for (let i = 0; i < 6; i++) {
    await collectAllStates(ctx);
    ctx.clock.advance(3600_000);
  }
  await discoverAll(ctx);
  await detectEvents(ctx);
  assert.equal(await count(), before, 'no outage: nothing is collected over SSH, and discovery works');
  const [st] = await ctx.db.select().from(targetStates).where(eq(targetStates.targetId, node.id));
  assert.equal(st, undefined, 'no failed collection is recorded for an inventory-only node');

  // Its discovery through the API is what tells whether it answers.
  ctx.world.host('pve-inv').reachable = false;
  await discoverAll(ctx);
  ctx.clock.advance(5 * 3600_000);
  await discoverAll(ctx);
  await detectEvents(ctx);
  assert.equal(await count(), before + 1);
  const [ev] = await ctx.db.select().from(events).where(eq(events.type, 'target_unreachable')).orderBy(desc(events.createdAt)).limit(1);
  assert.match(ev.title, /^pve-inv: unreachable for more than 4 hours/);
  ctx.world.host('pve-inv').reachable = true;
  await discoverAll(ctx);

  // A failure stored before that fix stayed on the node for good: "state failed" in the
  // inventory beside a node set up as the guide says (found on the lab). The hourly collection
  // clears it, and "Collect now" says why there is nothing to collect instead of recording one.
  const now = ctx.clock.now();
  await ctx.db.insert(targetStates).values({ targetId: node.id, attemptedAt: now, ok: false, error: 'No SSH key set for this Proxmox node: package and kernel state need SSH', failingSince: now });
  await collectAllStates(ctx);
  assert.equal((await ctx.db.select().from(targetStates).where(eq(targetStates.targetId, node.id))).length, 0);
  // The fake clock moved eleven hours: the session has expired, so sign in again.
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-liminal': '1' }, payload: { username: 'owner', password: 'correct horse battery' } });
  cookie = String(login.headers['set-cookie']).split(';')[0];
  const res = await call('POST', `/api/v1/targets/${node.id}/collect`);
  assert.equal(res.statusCode, 409);
  assert.match(res.json().error, /^pve-inv is inventory only: without an SSH key/);
  assert.equal((await ctx.db.select().from(targetStates).where(eq(targetStates.targetId, node.id))).length, 0, 'nothing recorded');
});

test('a held-back version reads as a package version or a short image digest', () => {
  assert.equal(heldLine({ name: 'libc6', version: '2.41-12+deb13u5', subject: '', targetName: 'web01' }), 'libc6 2.41-12+deb13u5 on web01');
  assert.equal(heldLine({ name: 'demo-broken', version: 'sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec', subject: 'demo-broken', targetName: 'dind' }),
    'demo-broken on dind: image a7dbc319b143');
});

test("a module's event links to the module's page, a job's to the job, others to Targets", () => {
  const base = 'https://homelab.lan';
  const ev = (type: string, jobId: string | null) => ({
    id: 'e', type, severity: 'critical', jobId, targetId: 't', title: 'T', body: 'B', createdAt: new Date(), notifiedAt: null,
    dedupeKey: null, mailStatus: null, mailError: null, mailAttempts: 0, lastMailAttemptAt: null, mailNow: true,
  }) as Parameters<typeof eventText>[0];
  assert.match(eventText(ev('log-analysis.high_finding', null), base), /\nDetails: https:\/\/homelab\.lan\/m\/log-analysis\n/);
  assert.match(eventText(ev('rollback_performed', 'j1'), base), /\nJob: https:\/\/homelab\.lan\/jobs\/j1\n/);
  assert.match(eventText(ev('target_unreachable', null), base), /\nTargets: https:\/\/homelab\.lan\/targets\n/);
});

test('a missed deadline is mailed once per deadline', async () => {
  const [testRing] = await ctx.db.select().from(rings).where(eq(rings.name, 'Test'));
  await setTargetRing(ctx, userId, docker01.id, testRing.id);
  ctx.clock.advance((testRing.deadlineDays + 1) * 86400_000);
  await collectAllStates(ctx);
  await detectEvents(ctx);
  await detectEvents(ctx);
  const rows = await ctx.db.select().from(events).where(eq(events.type, 'deadline_missed'));
  assert.equal(rows.filter((r) => r.targetId === docker01.id).length, 1);
  assert.match(rows[0].body, /passed their deadline/);
  await setTargetRing(ctx, userId, docker01.id, null);
});

test('the weekly slot is the latest configured day and hour', () => {
  // 2026-11-18 is a Wednesday.
  const wed = new Date(2026, 10, 18, 12, 0, 0);
  assert.equal(weeklySlot(wed, 1, 8).getTime(), new Date(2026, 10, 16, 8, 0, 0).getTime());
  assert.equal(weeklySlot(new Date(2026, 10, 16, 7, 59), 1, 8).getTime(), new Date(2026, 10, 9, 8, 0, 0).getTime());
  assert.equal(weeklySlot(new Date(2026, 10, 16, 8, 0), 1, 8).getTime(), new Date(2026, 10, 16, 8, 0, 0).getTime());
});

test('the weekly mail lists what needs attention, and is short when everything is fine', async () => {
  const now = ctx.clock.now();
  const week = { from: new Date(now.getTime() - 7 * 86400_000), to: now };
  let r = await buildWeeklyReport(ctx, week.from, week.to);
  // There are open findings with a fix from the demo state, so this week is not fine.
  assert.equal(r.fine, false);
  assert.match(r.subject, /^Weekly: .*open findings with a fix/);
  assert.match(r.text, /OPEN FINDINGS WITH A FIX \(\d+: /);

  // Acknowledge every open finding with a review date in the past: now they are reviews due.
  await ctx.db.update(findings).set({ ackAt: now, ackBy: userId, ackReason: 'not exposed', reviewAt: new Date(now.getTime() - 86400_000) });
  r = await buildWeeklyReport(ctx, week.from, week.to);
  assert.match(r.text, /ACKNOWLEDGED FINDINGS DUE FOR REVIEW/);
  assert.match(r.text, /acknowledged because "not exposed"/);

  // Reviews moved to the future and nothing else open: all fine, and short.
  await ctx.db.update(findings).set({ reviewAt: new Date(now.getTime() + 30 * 86400_000) });
  await ctx.db.update(events).set({ notifiedAt: now });
  r = await buildWeeklyReport(ctx, new Date(now.getTime() + 86400_000), new Date(now.getTime() + 2 * 86400_000));
  assert.equal(r.fine, true, r.text);
  assert.equal(r.subject, 'Weekly: all fine');
  assert.ok(r.text.split('\n').length <= 10, r.text);
  assert.match(r.text, /^All fine this week/);
});

test('the weekly mail is sent once per slot, never for the slot before install', async () => {
  await setSetting(ctx, userId, 'notify.weeklyDay', 1);
  await setSetting(ctx, userId, 'notify.weeklyHour', 8);
  // A Monday shortly after 08:00 server time.
  const monday = weeklySlot(ctx.clock.now(), 1, 8);
  ctx.clock.set(new Date(monday.getTime() + 7 * 86400_000 + 5 * 60_000));
  assert.equal(await maybeSendWeekly(ctx), null);
  assert.equal(ctx.mailer.sent.length, 0);
  ctx.clock.advance(7 * 86400_000);
  const r = await maybeSendWeekly(ctx);
  assert.ok(r);
  assert.equal(ctx.mailer.sent.length, 1);
  assert.match(ctx.mailer.sent[0].subject, /Weekly/);
  assert.equal(await maybeSendWeekly(ctx), null);
  assert.equal(ctx.mailer.sent.length, 1);
});
