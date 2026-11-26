// Item 33: the app's one language model. Secrets are redacted from everything sent, for every
// module; the key is sealed and only put into the request; a log module's own endpoint from before
// item 33 becomes the app's model once; without one, the call says where to set it up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createTestContext, type TestContext } from '../test/helpers';
import { settings } from '../db/schema';
import { getLlmConfig, llmChat, LlmError, LlmUnavailable, migrateLlmFromLogModule, saveLlmConfig } from './llm';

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
      if (req.url === '/v1/messages') res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"ok":true}' }] }));
      else if (req.url === '/chat/completions') res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"ok":true}' } }] }));
      else res.end(JSON.stringify({ message: { role: 'assistant', content: '{"ok":true}' } }));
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
  } finally {
    await fresh.close();
  }
});
