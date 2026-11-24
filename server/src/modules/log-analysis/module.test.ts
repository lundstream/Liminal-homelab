// Item 13 end to end on the fake homelab, with a fake model server on 127.0.0.1
// that answers like Ollama, an OpenAI-compatible endpoint or the Anthropic API.
// Checks the exact requests (context size, think: false, JSON formats, the key
// injected by the core), retry on invalid JSON, the queue while the backend is
// away, findings and their acknowledge lifecycle, immediate mail and the weekly mail.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../../test/helpers';
import { addFakeTarget } from '../../test/fixtures';
import { seedDemoWorld } from '../../providers/fake/world';
import { findings, settings, users, moduleRecords } from '../../db/schema';
import { buildApp } from '../../http/app';
import { ensureSetupToken } from '../../auth/sessions';
import { discoverAll } from '../../services/inventory';
import { collectAllStates } from '../../services/state';
import { saveMailConfig } from '../../services/mail';
import { buildWeeklyReport, sendPendingMail } from '../../services/notify';
import { logAnalysis } from './index';
import { SYSTEM_PROMPT } from './prompt';
import type { TargetRow } from '../../services/targets';

interface Call { url: string; headers: http.IncomingHttpHeaders; body: Record<string, any> }
let calls: Call[] = [];
let answer: (c: Call) => { status?: number; body: unknown } = () => ({ body: {} });
let server: http.Server;
let base = '';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let docker01: TargetRow;
let dc01: TargetRow;
let dockerHost: TargetRow;

const MOD = '/api/v1/modules/log-analysis';
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

/** The user message of a request, whichever backend shape. */
const userText = (c: Call): string => {
  const msgs = c.body.messages as Array<{ role: string; content: string }>;
  return msgs.find((m) => m.role === 'user')!.content;
};
/** Pattern ids of the digest in a request, by source. */
const idsBySource = (c: Call) => {
  const digest = userText(c).split('<<<DIGEST\n')[1].split('\nDIGEST>>>')[0];
  const out: Record<string, string> = {};
  for (const l of digest.split('\n')) {
    const p = JSON.parse(l) as { id: string; source: string };
    out[p.source] ??= p.id;
  }
  return out;
};
const findingsJson = (c: Call, extra: string[] = []) => JSON.stringify({
  findings: [{
    title: 'Disk sda is failing', severity: 'high', patterns: [idsBySource(c)['smartd.service'], ...extra],
    explanation: 'smartd reports unreadable sectors every 30 minutes, and the kernel reports I/O errors.', action: 'Back up the VM now and replace the disk.', confidence: 'high',
  }],
});
const ollamaReply = (content: string) => ({ body: { model: 'llama3.1:8b', message: { role: 'assistant', content }, done: true } });

before(async () => {
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      const c: Call = { url: req.url ?? '', headers: req.headers, body: data ? JSON.parse(data) : {} };
      calls.push(c);
      const r = answer(c);
      res.statusCode = r.status ?? 200;
      res.setHeader('content-type', 'application/json');
      res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  ctx = await createTestContext({}, [], [logAnalysis]);
  seedDemoWorld(ctx.world);
  ctx.clock.set(new Date(2026, 10, 20, 6, 0));
  await ctx.db.insert(settings).values({ key: 'modules.enabled', value: { 'log-analysis': true } });
  await ctx.modules.start();
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  const userId = (await ctx.db.select().from(users).where(eq(users.username, 'owner')))[0].id;
  await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  dockerHost = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  dc01 = await addFakeTarget(ctx, userId, 'windows', 'dc01');
  await discoverAll(ctx);
  await collectAllStates(ctx);
});
after(async () => {
  server.close();
  await app.close();
  await ctx.close();
});

const task = (name: string) => ctx.modules.tasks().find((t) => t.name === `module:log-analysis:${name}`)!;

/** Sessions expire with the fake clock; sign in again after moving it. */
async function relogin() {
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-liminal': '1' }, payload: { username: 'owner', password: 'correct horse battery' } });
  assert.equal(res.statusCode, 200, res.body);
  cookie = String(res.headers['set-cookie']).split(';')[0];
}

test('the module is on, adds its page, and starts with nothing enabled', async () => {
  const mods = (await call('GET', '/api/v1/modules')).json().modules;
  assert.deepEqual(mods.find((m: { manifest: { id: string } }) => m.manifest.id === 'log-analysis').pages, [{ path: '', title: 'Logs', nav: true }]);
  const o = (await call('GET', `${MOD}/overview`)).json();
  assert.equal(o.endpoint, null);
  assert.ok(o.targets.every((t: { enabled: boolean }) => !t.enabled), 'off by default for every target');
});

test('settings, targets and the endpoint are set by the owner', async () => {
  assert.equal((await call('PUT', `/api/v1/modules/log-analysis/endpoints/llm`, { url: base })).statusCode, 200);
  const s = await call('PUT', `${MOD}/settings`, { backend: { kind: 'ollama', model: 'llama3.1:8b', contextSize: 8192, maxTokens: 16000 }, mailHighSeverity: true });
  assert.equal(s.statusCode, 200, s.body);
  assert.equal((await call('PUT', `${MOD}/settings`, { collectAt: '25:00' })).statusCode, 400);
  for (const t of [docker01, dc01, dockerHost]) assert.equal((await call('PUT', `${MOD}/targets/${t.id}`, { enabled: true })).statusCode, 200);
  const o = (await call('GET', `${MOD}/overview`)).json();
  assert.deepEqual(o.endpoint, { url: base, hasSecret: false, local: true });
  assert.equal(o.redactionActive, false, 'a backend on the local network gets no redaction');
  assert.equal(o.targets.filter((t: { enabled: boolean }) => t.enabled).length, 3);
  // Item 22: the overview card before any analysis.
  const [card] = (await call('GET', '/api/v1/overview/cards')).json().cards;
  assert.equal(card.module, 'log-analysis');
  assert.equal(card.headline, 'No analysis yet');
  assert.equal(card.link.to, '/m/log-analysis');
});

test('Ollama: native /api/chat with num_ctx and think: false; instructions and digest apart; findings cite real patterns', async () => {
  calls = [];
  answer = (c) => ollamaReply(findingsJson(c, ['ffffffffffff']));
  const res = await call('POST', `${MOD}/run/${docker01.id}`);
  assert.equal(res.statusCode, 200, res.body);
  const r = res.json();
  assert.equal(r.analysis.state, 'done', r.analysis.error);
  assert.equal(r.analysis.findings.length, 1);
  assert.equal(r.analysis.dropped, 0, 'the made-up id is removed from the finding, which still cites a real one');
  assert.deepEqual(r.analysis.findings[0].patterns.length, 1);

  const c = calls[0];
  assert.equal(c.url, '/api/chat');
  assert.equal(c.body.think, false);
  assert.equal(c.body.stream, false);
  assert.equal(c.body.options.num_ctx, 8192);
  assert.equal(c.body.format.type, 'object');
  assert.equal(c.body.messages[0].role, 'system');
  assert.equal(c.body.messages[0].content, SYSTEM_PROMPT);
  assert.equal(c.body.messages[0].content.includes('<<<DIGEST'), false);
  assert.match(c.body.messages[1].content, /<<<DIGEST\n/);
  assert.equal(c.body.messages[1].content.includes('container/'), false, 'the Linux target sees no container lines');

  const [row] = await ctx.db.select().from(findings).where(and(eq(findings.source, 'log-analysis'), eq(findings.targetId, docker01.id)));
  assert.equal(row.title, 'Disk sda is failing');
  assert.equal(row.severity, 'HIGH');
  assert.match(String(row.data.action), /Back up the VM/);

  // Item 22: the overview card shows the latest open finding and its suggested action.
  const [card] = (await call('GET', '/api/v1/overview/cards')).json().cards;
  assert.equal(card.tone, 'warning');
  assert.equal(card.headline, 'docker01: Disk sda is failing');
  assert.match(card.action, /Back up the VM/);
  assert.deepEqual(card.link, { label: 'Open the log analysis', to: '/m/log-analysis' });

  const d = (await call('GET', `${MOD}/digest/${docker01.id}/${r.day}`)).json();
  const smart = d.digest.patterns.find((p: { source: string }) => p.source === 'smartd.service');
  assert.equal(smart.interval, 'every 30 minutes');
  assert.equal(smart.trend, 'new');
  assert.equal(d.digest.patterns.some((p: { source: string }) => p.source === 'kernel'), true);
});

test('an invalid answer is retried once; a second invalid answer fails the analysis', async () => {
  calls = [];
  let n = 0;
  answer = (c) => ollamaReply(n++ === 0 ? 'Here is my analysis: the disk is bad.' : findingsJson(c));
  let r = (await call('POST', `${MOD}/run/${docker01.id}`)).json();
  assert.equal(r.analysis.state, 'done');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body.messages.map((m: { role: string }) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.match(calls[1].body.messages[3].content, /not a valid JSON object/);

  answer = () => ollamaReply('still not json');
  r = (await call('POST', `${MOD}/run/${docker01.id}`)).json();
  assert.equal(r.analysis.state, 'failed');
  assert.match(r.analysis.error, /not JSON/);
});

test('while the backend is away the analysis waits in the queue, runs when it is back, and expires after the set days', async () => {
  await call('PUT', '/api/v1/modules/log-analysis/endpoints/llm', { url: 'http://127.0.0.1:1' });
  const first = await call('POST', `${MOD}/run/${dc01.id}`);
  assert.equal(first.statusCode, 200, first.body);
  let r = first.json();
  assert.equal(r.analysis.state, 'queued');
  assert.match(r.analysis.error, /Waiting for the model backend/);

  await call('PUT', '/api/v1/modules/log-analysis/endpoints/llm', { url: base });
  answer = () => ollamaReply('{"findings": []}');
  await task('analyze').run(ctx);
  r = (await call('GET', `${MOD}/digest/${dc01.id}/${r.day}`)).json();
  assert.equal(r.analysis.state, 'done');

  await call('PUT', '/api/v1/modules/log-analysis/endpoints/llm', { url: 'http://127.0.0.1:1' });
  const queued = (await call('POST', `${MOD}/run/${dockerHost.id}`)).json();
  assert.equal(queued.analysis.state, 'queued');
  ctx.clock.advance(4 * 86400_000);
  await task('analyze').run(ctx);
  ctx.clock.advance(-4 * 86400_000);
  const expired = (await call('GET', `${MOD}/digest/${dockerHost.id}/${queued.day}`)).json();
  assert.equal(expired.analysis.state, 'expired');
  await call('PUT', '/api/v1/modules/log-analysis/endpoints/llm', { url: base });
});

test('Anthropic: Messages API with the key injected by the core, a separate system prompt, a JSON schema output and refusal handling', async () => {
  await call('PUT', '/api/v1/modules/log-analysis/endpoints/llm', { url: base, secret: 'sk-ant-api03-test-key-0123456789' });
  await call('PUT', `${MOD}/settings`, { backend: { kind: 'anthropic', model: 'claude-opus-5-5', contextSize: 8192, maxTokens: 16000 } });
  calls = [];
  answer = (c) => ({ body: { id: 'msg_1', type: 'message', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: findingsJson(c) }] } });
  const r = (await call('POST', `${MOD}/run/${docker01.id}`)).json();
  assert.equal(r.analysis.state, 'done', r.analysis.error);
  const c = calls[0];
  assert.equal(c.url, '/v1/messages');
  assert.equal(c.headers['x-api-key'], 'sk-ant-api03-test-key-0123456789');
  assert.equal(c.headers['anthropic-version'], '2026-10-21');
  assert.equal(c.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.equal(c.body.model, 'claude-opus-5-5');
  assert.equal(c.body.system, SYSTEM_PROMPT);
  assert.deepEqual(c.body.messages.map((m: { role: string }) => m.role), ['user']);
  assert.equal(c.body.output_config.format.type, 'json_schema');
  assert.equal(c.body.output_config.effort, 'medium');
  assert.equal(c.body.fallbacks, 'default');
  assert.equal(c.body.max_tokens, 16000);
  assert.equal('temperature' in c.body, false);
  assert.equal('tools' in c.body, false, 'the model gets no tools');

  answer = () => ({ body: { type: 'message', stop_reason: 'refusal', content: [] } });
  const refused = (await call('POST', `${MOD}/run/${docker01.id}`)).json();
  assert.equal(refused.analysis.state, 'failed');
  assert.match(refused.analysis.error, /declined/);
  // The key never comes back.
  const o = await call('GET', `${MOD}/overview`);
  assert.equal(o.body.includes('sk-ant-api03'), false);
});

test('OpenAI-compatible: /chat/completions with a bearer key and a JSON response format', async () => {
  await call('PUT', '/api/v1/modules/log-analysis/endpoints/llm', { url: `${base}/v1`, secret: 'local-vllm-key-123456' });
  await call('PUT', `${MOD}/settings`, { backend: { kind: 'openai', model: 'qwen2.5-14b', contextSize: 8192, maxTokens: 16000 } });
  calls = [];
  answer = (c) => ({ body: { choices: [{ message: { role: 'assistant', content: findingsJson(c) } }] } });
  const r = (await call('POST', `${MOD}/run/${docker01.id}`)).json();
  assert.equal(r.analysis.state, 'done', r.analysis.error);
  assert.equal(calls[0].url, '/v1/chat/completions');
  assert.equal(calls[0].headers.authorization, 'Bearer local-vllm-key-123456');
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
  assert.equal(calls[0].body.messages[0].role, 'system');
  // Back to Ollama for the rest.
  await call('PUT', '/api/v1/modules/log-analysis/endpoints/llm', { url: base, secret: null });
  await call('PUT', `${MOD}/settings`, { backend: { kind: 'ollama', model: 'llama3.1:8b', contextSize: 8192, maxTokens: 16000 } });
});

test('an acknowledged finding stays quiet until its pattern grows; then it reopens and a high one is mailed at once', async () => {
  await saveMailConfig(ctx, (await ctx.db.select().from(users))[0].id, {
    enabled: true, host: 'mail.test', port: 587, security: 'starttls', username: '', password: null, verifyTls: true,
    from: 'homelab@mail.test', to: ['owner@mail.test'], baseUrl: '',
  });
  await sendPendingMail(ctx);
  ctx.mailer.clear();
  const [row] = await ctx.db.select().from(findings).where(and(eq(findings.source, 'log-analysis'), eq(findings.targetId, docker01.id)));
  assert.equal((await call('POST', `/api/v1/findings/${row.id}/acknowledge`, { reason: 'Disk replacement ordered' })).statusCode, 200);

  answer = (c) => ollamaReply(findingsJson(c));
  ctx.clock.advance(86400_000);
  await relogin();
  await call('POST', `${MOD}/run/${docker01.id}`);
  let [again] = await ctx.db.select().from(findings).where(eq(findings.id, row.id));
  assert.ok(again.ackAt, 'unchanged: still acknowledged');
  await sendPendingMail(ctx);
  assert.equal(ctx.mailer.sent.length, 0, 'and not mailed');

  // The disk gets worse: the pattern comes every 2 minutes instead of every 30.
  ctx.world.host('docker01').logs[0].everyMinutes = 2;
  ctx.clock.advance(86400_000);
  await relogin();
  const r = (await call('POST', `${MOD}/run/${docker01.id}`)).json();
  const d = (await call('GET', `${MOD}/digest/${docker01.id}/${r.day}`)).json();
  assert.equal(d.digest.patterns.find((p: { source: string }) => p.source === 'smartd.service').trend, 'increased');
  [again] = await ctx.db.select().from(findings).where(eq(findings.id, row.id));
  assert.equal(again.ackAt, null, 'a material change reopens it');
  await sendPendingMail(ctx);
  assert.equal(ctx.mailer.sent.length, 1);
  assert.match(ctx.mailer.sent[0].subject, /docker01: Disk sda is failing/);
  assert.match(ctx.mailer.sent[0].text, /Suggested action: Back up the VM now/);

  const now = ctx.clock.now();
  const weekly = await buildWeeklyReport(ctx, new Date(now.getTime() - 7 * 86400_000), new Date(now.getTime() + 60_000));
  assert.match(weekly.text, /NEW AND INCREASED LOG FINDINGS \(Log analysis\)\n- docker01: Disk sda is failing \(high, increased/);
});

test('the daily collection runs at the set time for enabled targets only, and raw lines are kept only when asked', async () => {
  ctx.clock.set(new Date(2026, 10, 25, 4, 0));
  await relogin();
  await task('collect').run(ctx);
  const day = '2026-11-25';
  const digestFor = (id: string) => ctx.db.select().from(moduleRecords).where(and(eq(moduleRecords.collection, 'digests'), eq(moduleRecords.key, `${id}:${day}`)));
  assert.equal((await digestFor(docker01.id)).length, 0, 'not before 05:00');
  await call('PUT', `${MOD}/settings`, { retainRawDays: 2 });
  ctx.clock.set(new Date(2026, 10, 25, 5, 5));
  await task('collect').run(ctx);
  assert.equal((await digestFor(docker01.id)).length, 1);
  assert.equal((await digestFor(dc01.id)).length, 1);
  const [host] = await digestFor(dockerHost.id);
  const sources = (host.data as { patterns: Array<{ source: string }> }).patterns.map((p) => p.source);
  assert.ok(sources.length && sources.every((s) => s.startsWith('container/')), 'the Docker host sees container lines only');
  const raw = await ctx.db.select().from(moduleRecords).where(eq(moduleRecords.collection, 'raw'));
  assert.equal(raw.length, 3);
  ctx.clock.advance(3 * 86400_000);
  await task('prune').run(ctx);
  assert.equal((await ctx.db.select().from(moduleRecords).where(eq(moduleRecords.collection, 'raw'))).length, 0, 'raw lines go after their retention');
});
