// Item 33: the app's one language model. Secrets are redacted from everything sent, for every
// module; the key is sealed and only put into the request; a log module's own endpoint from before
// item 33 becomes the app's model once; without one, the call says where to set it up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { llmCalls, settings } from '../db/schema';
import { clearLlmConfig, getLlmConfig, isLocalAddress, llmChat, LlmError, LlmUnavailable, llmUsage, migrateLlmFromLogModule, saveLlmConfig, testLlm, usageOf } from './llm';

let ctx: TestContext;
let server: http.Server;
let base = '';
const bodies: Array<{ url: string; headers: http.IncomingHttpHeaders; body: any }> = [];

before(async () => {
  server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      bodies.push({ url: req.url ?? '', headers: req.headers, body: JSON.parse(data) });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/messages') res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"ok":true}' }], usage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 } }));
      else if (req.url === '/chat/completions') res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"ok":true}' } }], usage: { prompt_tokens: 21, completion_tokens: 5, total_tokens: 26 } }));
      else res.end(JSON.stringify({ message: { role: 'assistant', content: '{"ok":true}' }, prompt_eval_count: 31, eval_count: 9, total_duration: 123456 }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ctx = await createTestContext();
});
after(async () => {
  server.close();
  await ctx.close();
});

test('without a model set up, a call says where to set one up', async () => {
  assert.equal(await getLlmConfig(ctx), null);
  await assert.rejects(llmChat(ctx, { system: 's', messages: [{ role: 'user', content: 'x' }] }), (e: Error) => e instanceof LlmError && /Settings, Language model/.test(e.message));
});

test('secrets are redacted from everything sent, whichever module asks', async () => {
  await saveLlmConfig(ctx, null, { kind: 'ollama', url: base, model: 'qwen2.5:14b', contextSize: 8192, maxTokens: 4096 });
  const r = await llmChat(ctx, {
    system: 'Context: password=hunter2hunter2 and Authorization: Bearer abcdefgh12345678',
    messages: [{ role: 'user', content: 'a log line with api_key=sk-ant-api03-test-key-0123456789 in it' }],
  });
  assert.deepEqual(r, { text: '{"ok":true}', model: 'qwen2.5:14b', kind: 'ollama' });
  const sent = JSON.stringify(bodies.at(-1)!.body);
  assert.doesNotMatch(sent, /hunter2hunter2|abcdefgh12345678|sk-ant-api03-test-key/);
  assert.match(sent, /password=\[redacted\]/);
  assert.equal(bodies.at(-1)!.body.options.num_ctx, 8192);
});

test('the key is sealed, never returned, and only put into the request', async () => {
  const view = await saveLlmConfig(ctx, null, { kind: 'anthropic', url: base, model: 'claude-sonnet-5-5', contextSize: 8192, maxTokens: 4096, key: 'sk-ant-api03-real-looking-key-000111' });
  assert.equal(view.hasKey, true);
  assert.doesNotMatch(JSON.stringify(view), /real-looking/);
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, 'llm.key'));
  assert.doesNotMatch(JSON.stringify(row.value), /real-looking/, 'sealed at rest');
  await llmChat(ctx, { system: 's', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(bodies.at(-1)!.url, '/v1/messages');
  assert.equal(bodies.at(-1)!.headers['x-api-key'], 'sk-ant-api03-real-looking-key-000111');
  assert.equal(bodies.at(-1)!.body.max_tokens, 4096);
});

test('a model that cannot be reached is "unavailable" (try later), not an error', async () => {
  await saveLlmConfig(ctx, null, { kind: 'ollama', url: 'http://127.0.0.1:1', model: 'qwen2.5:14b', contextSize: 8192, maxTokens: 4096, key: null });
  await assert.rejects(llmChat(ctx, { system: 's', messages: [{ role: 'user', content: 'x' }], timeoutMs: 5000 }), (e: Error) => e instanceof LlmUnavailable);
});

test('a log module endpoint from before item 33 becomes the app\'s model, once, key included', async () => {
  const fresh = await createTestContext();
  try {
    await fresh.db.insert(settings).values([
      { key: 'module:log-analysis:endpoint:llm', value: { url: `${base}/`, secret: fresh.box.seal('local-vllm-key-123456', 'module:log-analysis:endpoint:llm') } },
      { key: 'module:log-analysis:setting:config', value: { backend: { kind: 'openai', model: 'qwen2.5-14b', contextSize: 16384, maxTokens: 8000 }, redact: true } },
    ]);
    assert.equal(await migrateLlmFromLogModule(fresh), true);
    const c = await getLlmConfig(fresh);
    assert.deepEqual({ ...c }, { kind: 'openai', url: base, model: 'qwen2.5-14b', contextSize: 16384, maxTokens: 8000, hasKey: true, local: true });
    await llmChat(fresh, { system: 's', messages: [{ role: 'user', content: 'x' }], schema: { type: 'object' } });
    assert.equal(bodies.at(-1)!.url, '/chat/completions');
    assert.equal(bodies.at(-1)!.headers.authorization, 'Bearer local-vllm-key-123456');
    assert.equal(await migrateLlmFromLogModule(fresh), false, 'once');
    // Found in review: a model the owner removed came back at every start, key included.
    await clearLlmConfig(fresh, null);
    assert.equal(await migrateLlmFromLogModule(fresh), false, 'removed stays removed');
    assert.equal(await getLlmConfig(fresh), null);
    assert.equal((await fresh.db.select().from(settings).where(eq(settings.key, 'module:log-analysis:endpoint:llm'))).length, 0, 'the old row is gone');
  } finally {
    await fresh.close();
  }
});

test('a saved key never follows a new address or kind (found in review)', async () => {
  const key = 'sk-ant-api03-must-stay-home-000222';
  await saveLlmConfig(ctx, null, { kind: 'anthropic', url: base, model: 'claude-sonnet-5-5', contextSize: 8192, maxTokens: 4096, key });
  // Same kind and address, key left out: kept.
  assert.equal((await saveLlmConfig(ctx, null, { kind: 'anthropic', url: `${base}/`, model: 'claude-opus-5-5', contextSize: 8192, maxTokens: 4096 })).hasKey, true);
  // Another kind at another address, key left out (the form's "type to replace"): dropped, never sent there.
  const moved = await saveLlmConfig(ctx, null, { kind: 'openai', url: base.replace('127.0.0.1', 'localhost'), model: 'qwen', contextSize: 8192, maxTokens: 4096 });
  assert.equal(moved.hasKey, false);
  await llmChat(ctx, { system: 's', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(bodies.at(-1)!.headers.authorization, undefined);
  assert.ok(!bodies.some((b) => b.url === '/chat/completions' && JSON.stringify(b.headers).includes('must-stay-home')));
  // A key goes only over https or to the owner's own network.
  await assert.rejects(saveLlmConfig(ctx, null, { kind: 'openai', url: 'http://llm.example.com', model: 'm', contextSize: 8192, maxTokens: 4096, key: 'k-123456789' }), /only over https/);
  await assert.rejects(saveLlmConfig(ctx, null, { kind: 'openai', url: 'https://user:pw@llm.example.com', model: 'm', contextSize: 8192, maxTokens: 4096 }), /no user name or password/);
});

test('what counts as the owner\'s own network (found in review)', () => {
  for (const u of ['http://192.168.1.50:11434', 'http://10.0.0.5', 'http://172.18.0.1:11434', 'http://ollama:11434', 'http://gpu.lan', 'http://[::1]:11434', 'http://[fd12:3456::1]', 'http://[fe80::1]', 'http://box.home.arpa']) {
    assert.equal(isLocalAddress(u), true, u);
  }
  for (const u of ['http://[2606:4700:4700::1111]:11434', 'https://fdn-llm.example.com', 'https://fe80cloud.example.net', 'https://api.anthropic.com', 'http://8.8.8.8', 'http://172.32.0.1']) {
    assert.equal(isLocalAddress(u), false, u);
  }
});

test('every call is recorded with the provider\'s own token counts, never with what was sent or answered (item 35b)', async () => {
  await ctx.db.delete(llmCalls);
  const said = 'the words of the prompt 7f3a';
  await saveLlmConfig(ctx, null, { kind: 'ollama', url: base, model: 'qwen2.5:14b', contextSize: 8192, maxTokens: 4096 });
  await llmChat(ctx, { system: said, messages: [{ role: 'user', content: said }], purpose: 'reports.report' });
  await saveLlmConfig(ctx, null, { kind: 'openai', url: base, model: 'local-vllm', contextSize: 8192, maxTokens: 4096 });
  await llmChat(ctx, { system: said, messages: [{ role: 'user', content: said }], purpose: 'log-analysis.analysis' });
  await saveLlmConfig(ctx, null, { kind: 'anthropic', url: base, model: 'claude-sonnet-5-5', contextSize: 8192, maxTokens: 4096, key: 'sk-ant-test-0000000000' });
  await testLlm(ctx);
  // No answer at all: recorded as a call, with no counts.
  await saveLlmConfig(ctx, null, { kind: 'ollama', url: 'http://127.0.0.1:9', model: 'qwen2.5:14b', contextSize: 8192, maxTokens: 4096 });
  await assert.rejects(llmChat(ctx, { system: 's', messages: [{ role: 'user', content: 'x' }], timeoutMs: 5000, purpose: 'reports.report' }), LlmUnavailable);

  const rows = await ctx.db.select().from(llmCalls).orderBy(llmCalls.id);
  assert.deepEqual(rows.map((r) => [r.kind, r.model, r.purpose, r.outcome, r.promptTokens, r.completionTokens]), [
    ['ollama', 'qwen2.5:14b', 'reports.report', 'ok', 31, 9],
    ['openai', 'local-vllm', 'log-analysis.analysis', 'ok', 21, 5],
    ['anthropic', 'claude-sonnet-5-5', 'settings.test', 'ok', 11 + 3, 7], // its input plus the cache read it counts apart
    ['ollama', 'qwen2.5:14b', 'reports.report', 'unavailable', null, null],
  ]);
  assert.deepEqual(rows[0].usage, { prompt_eval_count: 31, eval_count: 9 });
  assert.deepEqual(rows[2].usage, { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 });
  assert.ok(rows.every((r) => r.local), 'all on 127.0.0.1');
  assert.ok(!JSON.stringify(rows).includes('7f3a') && !JSON.stringify(rows).includes('"ok":true'), 'neither the prompt nor the answer is kept');

  const u = await llmUsage(ctx);
  assert.deepEqual(u.local, { calls: 4, promptTokens: 31 + 21 + 14, completionTokens: 9 + 5 + 7 });
  assert.deepEqual(u.cloud, { calls: 0, promptTokens: 0, completionTokens: 0 });
  const report = u.rows.find((r) => r.kind === 'ollama' && r.purpose === 'reports.report')!;
  assert.equal(report.calls, 2);
  assert.equal(report.counted, 1, 'the call with no answer has no counts');
  assert.equal(u.recent[0].outcome, 'unavailable');
});

test('usageOf reads each provider\'s fields and nothing else', () => {
  assert.deepEqual(usageOf('ollama', { prompt_eval_count: 5, eval_count: 2, eval_duration: 99 }), { prompt: 5, completion: 2, raw: { prompt_eval_count: 5, eval_count: 2 } });
  // Ollama leaves prompt_eval_count out when the whole prompt came from its cache: said as "not reported".
  assert.deepEqual(usageOf('ollama', { eval_count: 2 }), { prompt: null, completion: 2, raw: { eval_count: 2 } });
  assert.deepEqual(usageOf('openai', { usage: { prompt_tokens: 3, completion_tokens: '4' } }), { prompt: 3, completion: null, raw: { prompt_tokens: 3 } });
  assert.deepEqual(usageOf('anthropic', null), { prompt: null, completion: null, raw: {} });
});
