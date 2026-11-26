// The language model, configured once for the whole app (item 33, D-189): Settings, Language
// model. Modules that use it (permission llm.use) call `api.llm.chat`; the core sends the request
// to the configured endpoint with the sealed key and returns the text, so no module configures a
// model or holds a key. The three backends moved here from the log module (item 13d):
// - Ollama: native /api/chat with options.num_ctx and think: false set explicitly (its
//   OpenAI-compatible endpoint ignores the context size).
// - An OpenAI-compatible endpoint: /chat/completions with a JSON response format.
// - Anthropic: the Messages API, /v1/messages, with a JSON schema output format.
// Secrets the core knows how to recognise are redacted from everything sent, for every module.
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { settings } from '../db/schema';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { redactSecrets } from '../lib/redact';

export type LlmKind = 'ollama' | 'openai' | 'anthropic';
export interface LlmConfig {
  kind: LlmKind;
  url: string;
  model: string;
  /** Ollama's context window (num_ctx). */
  contextSize: number;
  /** The longest answer, in tokens (Anthropic needs it; the others are told nothing). */
  maxTokens: number;
}
export interface LlmConfigView extends LlmConfig { hasKey: boolean; local: boolean }
export interface ChatMessage { role: 'user' | 'assistant'; content: string }
export interface ChatRequest {
  system: string;
  messages: ChatMessage[];
  /** A JSON schema the answer must follow (Ollama's format, Anthropic's output format); OpenAI-compatible endpoints get JSON mode. */
  schema?: Record<string, unknown>;
  timeoutMs?: number;
}

/** The model cannot be reached now: try again later. */
export class LlmUnavailable extends Error {}
/** The model answered with an error a retry will not fix, or none is configured. */
export class LlmError extends Error {}

const CONFIG_KEY = 'llm.config';
const KEY_KEY = 'llm.key';
const SEAL_CONTEXT = 'llm:key';
export const ANTHROPIC_VERSION = '2026-10-21';
/** Models that accept server-side refusal fallbacks; others are sent without them. */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
export const DEFAULT_MODELS: Record<LlmKind, string> = { ollama: 'llama3.1:8b', openai: 'gpt-4o-mini', anthropic: 'claude-sonnet-5-5' };

/** True for an address inside the owner's network (data sent there does not leave it). */
export function isLocalAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home') || host.endsWith('.internal') || !host.includes('.')) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return host === '::1' || host.startsWith('fd') || host.startsWith('fe80');
}

async function readRow<T>(ctx: Pick<AppContext, 'db'>, key: string): Promise<T | null> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, key));
  return (row?.value as T | undefined) ?? null;
}
async function writeRow(ctx: Pick<AppContext, 'db' | 'clock'>, key: string, value: unknown, userId: string | null) {
  await ctx.db.insert(settings).values({ key, value: value as object, updatedBy: userId, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value: value as object, updatedBy: userId, updatedAt: ctx.clock.now() } });
}

export async function getLlmConfig(ctx: Pick<AppContext, 'db'>): Promise<LlmConfigView | null> {
  const c = await readRow<LlmConfig>(ctx, CONFIG_KEY);
  if (!c) return null;
  const key = await readRow<{ sealed: string }>(ctx, KEY_KEY);
  return { ...c, hasKey: !!key?.sealed, local: isLocalAddress(c.url) };
}

export interface LlmConfigInput extends LlmConfig {
  /** undefined: keep the key; null or "": remove it; a string: the new key. */
  key?: string | null;
}

export function validateLlmConfig(c: Partial<LlmConfig>): string | null {
  if (!c.kind || !['ollama', 'openai', 'anthropic'].includes(c.kind)) return 'The kind must be Ollama, OpenAI-compatible or Anthropic';
  let url: URL;
  try { url = new URL(String(c.url)); } catch { return 'The address is not a URL (http://server:11434)'; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'The address must start with http:// or https://';
  if (typeof c.model !== 'string' || !c.model.trim() || c.model.length > 200 || /\s/.test(c.model)) return 'Name the model, without spaces';
  if (!Number.isInteger(c.contextSize) || c.contextSize! < 2048 || c.contextSize! > 1_048_576) return 'The context size is between 2048 and 1048576 tokens';
  if (!Number.isInteger(c.maxTokens) || c.maxTokens! < 1024 || c.maxTokens! > 64000) return 'The answer limit is between 1024 and 64000 tokens';
  return null;
}

export async function saveLlmConfig(ctx: AppContext, userId: string | null, input: LlmConfigInput): Promise<LlmConfigView> {
  const problem = validateLlmConfig(input);
  if (problem) throw new LlmError(problem);
  const c: LlmConfig = { kind: input.kind, url: input.url.trim().replace(/\/+$/, ''), model: input.model.trim(), contextSize: input.contextSize, maxTokens: input.maxTokens };
  await writeRow(ctx, CONFIG_KEY, c, userId);
  if (input.key !== undefined) {
    if (input.key) await writeRow(ctx, KEY_KEY, { sealed: ctx.box.seal(input.key, SEAL_CONTEXT) }, userId);
    else await ctx.db.delete(settings).where(eq(settings.key, KEY_KEY));
  }
  await audit(ctx, { userId, action: 'llm.config', subjectType: 'settings', subjectId: null, details: { kind: c.kind, url: c.url, model: c.model, keyChanged: input.key !== undefined } });
  return (await getLlmConfig(ctx))!;
}

export async function clearLlmConfig(ctx: AppContext, userId: string | null) {
  await ctx.db.delete(settings).where(eq(settings.key, CONFIG_KEY));
  await ctx.db.delete(settings).where(eq(settings.key, KEY_KEY));
  await audit(ctx, { userId, action: 'llm.config_delete', subjectType: 'settings', subjectId: null, details: {} });
}

const tail = (s: string, n = 400) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** Sends one conversation to the configured model and returns its text. */
export async function llmChat(ctx: AppContext, req: ChatRequest): Promise<{ text: string; model: string; kind: LlmKind }> {
  const c = await getLlmConfig(ctx);
  if (!c) throw new LlmError('No language model is set up (Settings, Language model)');
  const keyRow = await readRow<{ sealed: string }>(ctx, KEY_KEY);
  const key = keyRow?.sealed ? ctx.box.open(keyRow.sealed, SEAL_CONTEXT) : null;
  const system = redactSecrets(req.system);
  const messages = req.messages.map((m) => ({ role: m.role, content: redactSecrets(m.content) }));
  const timeoutMs = req.timeoutMs ?? 10 * 60_000;
  const post = async (path: string, headers: Record<string, string>, body: unknown) => {
    try {
      return await fetch(`${c.url}${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
        redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // Connection refused, DNS, timeout: the model is not there right now. No key in the message.
      throw new LlmUnavailable(redactSecrets(`POST ${new URL(c.url).origin}${path} failed: ${errorMessage(err)}${(err as { cause?: Error }).cause ? ` (${(err as { cause: Error }).cause.message})` : ''}`));
    }
  };

  let res: Response;
  if (c.kind === 'ollama') {
    res = await post('/api/chat', {}, {
      model: c.model, messages: [{ role: 'system', content: system }, ...messages], stream: false, think: false,
      ...(req.schema ? { format: req.schema } : {}), options: { num_ctx: c.contextSize, temperature: 0 },
    });
  } else if (c.kind === 'openai') {
    res = await post('/chat/completions', key ? { authorization: `Bearer ${key}` } : {}, {
      model: c.model, messages: [{ role: 'system', content: system }, ...messages], temperature: 0,
      ...(req.schema ? { response_format: { type: 'json_object' } } : {}),
    });
  } else {
    if (!key) throw new LlmError('Anthropic needs an API key (Settings, Language model)');
    const fallbacks = FALLBACK_MODELS.has(c.model);
    res = await post('/v1/messages', {
      'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION, ...(fallbacks ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
    }, {
      model: c.model, max_tokens: c.maxTokens, system, messages,
      ...(req.schema ? { output_config: { format: { type: 'json_schema', schema: req.schema }, effort: 'medium' } } : {}),
      ...(fallbacks ? { fallbacks: 'default' } : {}),
    });
  }
  const text = await res.text();
  if (res.status === 429 || res.status >= 500) throw new LlmUnavailable(`HTTP ${res.status}: ${tail(text)}`);
  if (res.status >= 300) throw new LlmError(`The model's endpoint answered HTTP ${res.status}: ${tail(text)}`);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new LlmError(`The model's endpoint answered something that is not JSON: ${tail(text, 200)}`);
  }
  const out = (t: string) => ({ text: t, model: c.model, kind: c.kind });
  if (c.kind === 'ollama') {
    const content = (body.message as { content?: unknown } | undefined)?.content;
    if (typeof content !== 'string') throw new LlmError(`Unexpected answer from Ollama: ${tail(text, 200)}`);
    return out(content);
  }
  if (c.kind === 'openai') {
    const content = (body.choices as Array<{ message?: { content?: unknown } }> | undefined)?.[0]?.message?.content;
    if (typeof content !== 'string') throw new LlmError(`Unexpected answer from the endpoint: ${tail(text, 200)}`);
    return out(content);
  }
  const stop = body.stop_reason;
  if (stop === 'refusal') throw new LlmError('The model declined this request');
  if (stop === 'max_tokens') throw new LlmError(`The answer was cut off at ${c.maxTokens} tokens; raise the limit in Settings, Language model`);
  const blocks = (body.content as Array<{ type?: string; text?: string }> | undefined) ?? [];
  const joined = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
  if (!joined) throw new LlmError('The answer had no text');
  return out(joined);
}

/** A tiny request to check that the model answers. */
export async function testLlm(ctx: AppContext): Promise<{ ok: true; ms: number; answer: string; model: string }> {
  const started = Date.now();
  const r = await llmChat(ctx, {
    system: 'Answer with the JSON object {"ok": true} and nothing else.', messages: [{ role: 'user', content: 'Test.' }],
    schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false }, timeoutMs: 120_000,
  });
  return { ok: true, ms: Date.now() - started, answer: r.text.slice(0, 200), model: r.model };
}

/**
 * Once, at start: an installation whose log module had its own model endpoint (before item 33)
 * gets that endpoint as the app's language model, key included, unless one is set already.
 */
export async function migrateLlmFromLogModule(ctx: AppContext): Promise<boolean> {
  if (await readRow(ctx, CONFIG_KEY)) return false;
  const ep = await readRow<{ url: string; secret: string | null }>(ctx, 'module:log-analysis:endpoint:llm');
  if (!ep?.url) return false;
  const s = await readRow<{ backend?: Partial<LlmConfig> }>(ctx, 'module:log-analysis:setting:config');
  const b = s?.backend ?? {};
  const c: LlmConfig = {
    kind: (b.kind as LlmKind) ?? 'ollama', url: ep.url.replace(/\/+$/, ''), model: b.model ?? DEFAULT_MODELS.ollama,
    contextSize: b.contextSize ?? 16384, maxTokens: b.maxTokens ?? 16000,
  };
  if (validateLlmConfig(c)) return false;
  await writeRow(ctx, CONFIG_KEY, c, null);
  if (ep.secret) {
    try {
      await writeRow(ctx, KEY_KEY, { sealed: ctx.box.seal(ctx.box.open(ep.secret, 'module:log-analysis:endpoint:llm'), SEAL_CONTEXT) }, null);
    } catch { /* an unreadable key is left behind; the owner sets it again */ }
  }
  await audit(ctx, { userId: null, action: 'llm.config', subjectType: 'settings', subjectId: null, details: { kind: c.kind, url: c.url, model: c.model, from: 'log-analysis' } });
  return true;
}
