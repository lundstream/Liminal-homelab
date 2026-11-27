// The language model, configured once for the whole app (item 33, D-189): Settings, Language
// model. Modules that use it (permission llm.use) call `api.llm.chat`; the core sends the request
// to the configured endpoint with the sealed key and returns the text, so no module configures a
// model or holds a key. The three backends moved here from the log module (item 13d):
// - Ollama: native /api/chat with options.num_ctx and think: false set explicitly (its
//   OpenAI-compatible endpoint ignores the context size).
// - An OpenAI-compatible endpoint: /chat/completions with a JSON response format.
// - Anthropic: the Messages API, /v1/messages, with a JSON schema output format.
// Secrets the core knows how to recognise are redacted from everything sent, for every module.
import { desc, eq, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { llmCalls, settings } from '../db/schema';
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
  /** What the call is for, recorded with its token counts (item 35b): "reports.report", "settings.test". */
  purpose?: string;
}

/** The model cannot be reached now: try again later. */
export class LlmUnavailable extends Error {}
/** The model answered with an error a retry will not fix, or none is configured. */
export class LlmError extends Error {}

const CONFIG_KEY = 'llm.config';
const KEY_KEY = 'llm.key';
const SEAL_CONTEXT = 'llm:key';
const MIGRATED_KEY = 'llm.migrated';
/** Where the log module kept its own endpoint before item 33. */
const OLD_ENDPOINT_KEY = 'module:log-analysis:endpoint:llm';
export const ANTHROPIC_VERSION = '2026-10-21';
/** Models that accept server-side refusal fallbacks; others are sent without them. */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
export const DEFAULT_MODELS: Record<LlmKind, string> = { ollama: 'llama3.1:8b', openai: 'gpt-4o-mini', anthropic: 'claude-sonnet-5-5' };

/**
 * True for an address inside the owner's network (data sent there does not leave it): a private,
 * loopback or link-local IPv4 or IPv6 address, a name without a dot (a LAN host name), or a name in
 * a local-only domain. Anything else counts as outside, so the log module's extra redaction and
 * the UI's "outside your network" apply (D-191 review: IPv6 literals and names that merely start
 * with "fd" were counted as local).
 */
export function isLocalAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host.startsWith('[')) {
    const ip = host.slice(1, -1);
    if (ip === '::1') return true;
    const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
    if (v4) return privateV4(v4[1]);
    const first = parseInt(ip.split(':')[0] || '0', 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80; // fc00::/7 unique local, fe80::/10 link-local
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return privateV4(host);
  if (host === 'localhost' || !host.includes('.')) return true;
  return ['.local', '.lan', '.home', '.internal', '.home.arpa', '.localhost'].some((d) => host.endsWith(d));
}
function privateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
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
  // A password in the address would be stored and shown in the clear: the key field is sealed.
  if (url.username || url.password) return 'Put no user name or password in the address; a key goes in the key field, where it is stored sealed';
  if (typeof c.model !== 'string' || !c.model.trim() || c.model.length > 200 || /\s/.test(c.model)) return 'Name the model, without spaces';
  if (!Number.isInteger(c.contextSize) || c.contextSize! < 2048 || c.contextSize! > 1_048_576) return 'The context size is between 2048 and 1048576 tokens';
  if (!Number.isInteger(c.maxTokens) || c.maxTokens! < 1024 || c.maxTokens! > 64000) return 'The answer limit is between 1024 and 64000 tokens';
  return null;
}

export async function saveLlmConfig(ctx: AppContext, userId: string | null, input: LlmConfigInput): Promise<LlmConfigView> {
  const problem = validateLlmConfig(input);
  if (problem) throw new LlmError(problem);
  const c: LlmConfig = { kind: input.kind, url: input.url.trim().replace(/\/+$/, ''), model: input.model.trim(), contextSize: input.contextSize, maxTokens: input.maxTokens };
  // A saved key belongs to the endpoint it was given for. When the kind or the address changes
  // and no key comes with it, the old key is removed rather than sent somewhere new (found in
  // review: an Anthropic key would otherwise go as a bearer token to any address typed next).
  const prev = await readRow<LlmConfig>(ctx, CONFIG_KEY);
  const sameEndpoint = !!prev && prev.kind === c.kind && origin(prev.url) === origin(c.url);
  const keyAfter = input.key !== undefined ? !!input.key : sameEndpoint && !!(await readRow<{ sealed: string }>(ctx, KEY_KEY))?.sealed;
  if (keyAfter && new URL(c.url).protocol === 'http:' && !isLocalAddress(c.url)) {
    throw new LlmError('A key is sent only over https, or to an address on your own network');
  }
  await writeRow(ctx, CONFIG_KEY, c, userId);
  const dropped = input.key === undefined && !sameEndpoint;
  if (input.key) await writeRow(ctx, KEY_KEY, { sealed: ctx.box.seal(input.key, SEAL_CONTEXT) }, userId);
  else if (input.key !== undefined || dropped) await ctx.db.delete(settings).where(eq(settings.key, KEY_KEY));
  await audit(ctx, { userId, action: 'llm.config', subjectType: 'settings', subjectId: null, details: { kind: c.kind, url: c.url, model: c.model, keyChanged: input.key !== undefined || dropped } });
  return (await getLlmConfig(ctx))!;
}

export async function clearLlmConfig(ctx: AppContext, userId: string | null) {
  await ctx.db.delete(settings).where(eq(settings.key, CONFIG_KEY));
  await ctx.db.delete(settings).where(eq(settings.key, KEY_KEY));
  // Also what the migration copied from, so nothing can bring the removed model back.
  await ctx.db.delete(settings).where(eq(settings.key, OLD_ENDPOINT_KEY));
  await writeRow(ctx, MIGRATED_KEY, true, userId);
  await audit(ctx, { userId, action: 'llm.config_delete', subjectType: 'settings', subjectId: null, details: {} });
}

const origin = (u: string) => { try { return new URL(u).origin; } catch { return u; } };
/** The start of an endpoint's answer for an error message, with recognised secrets removed. */
const tail = (s: string, n = 300) => redactSecrets(s.replace(/\s+/g, ' ').trim().slice(0, n));

/**
 * The token counts in an answer, as the provider names them (item 35b): Ollama's
 * prompt_eval_count and eval_count, an OpenAI-compatible endpoint's usage.prompt_tokens and
 * usage.completion_tokens, Anthropic's usage.input_tokens and usage.output_tokens. Anthropic's
 * prompt is its input plus any cache reads and writes, which it counts apart. Only numbers are
 * kept; null where the provider said nothing.
 */
export function usageOf(kind: LlmKind, body: unknown): { prompt: number | null; completion: number | null; raw: Record<string, number> } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const src = (kind === 'ollama' ? b : b.usage) as Record<string, unknown> | undefined;
  const raw: Record<string, number> = {};
  const names = kind === 'ollama' ? ['prompt_eval_count', 'eval_count']
    : kind === 'openai' ? ['prompt_tokens', 'completion_tokens', 'total_tokens']
      : ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];
  for (const n of names) {
    const v = src?.[n];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) raw[n] = Math.round(v);
  }
  const has = (n: string) => n in raw;
  if (kind === 'ollama') return { prompt: has('prompt_eval_count') ? raw.prompt_eval_count : null, completion: has('eval_count') ? raw.eval_count : null, raw };
  if (kind === 'openai') return { prompt: has('prompt_tokens') ? raw.prompt_tokens : null, completion: has('completion_tokens') ? raw.completion_tokens : null, raw };
  const prompt = has('input_tokens') ? raw.input_tokens + (raw.cache_creation_input_tokens ?? 0) + (raw.cache_read_input_tokens ?? 0) : null;
  return { prompt, completion: has('output_tokens') ? raw.output_tokens : null, raw };
}

/** Sends one conversation to the configured model and returns its text; every call is recorded with its token counts. */
export async function llmChat(ctx: AppContext, req: ChatRequest): Promise<{ text: string; model: string; kind: LlmKind }> {
  const c = await getLlmConfig(ctx);
  if (!c) throw new LlmError('No language model is set up (Settings, Language model)');
  const started = Date.now();
  let body: unknown = null;
  let outcome: 'ok' | 'error' | 'unavailable' = 'ok';
  try {
    return await sendChat(ctx, c, req, (b) => { body = b; });
  } catch (err) {
    outcome = err instanceof LlmUnavailable ? 'unavailable' : 'error';
    throw err;
  } finally {
    const u = usageOf(c.kind, body);
    try {
      await ctx.db.insert(llmCalls).values({
        at: ctx.clock.now(), kind: c.kind, model: c.model, local: c.local, purpose: (req.purpose ?? 'unnamed').slice(0, 80), outcome,
        promptTokens: u.prompt, completionTokens: u.completion, usage: u.raw, durationMs: Math.max(0, Date.now() - started),
      });
    } catch (err) {
      // Counting must never break the call it counts.
      ctx.log.warn('could not record a language-model call', { err: errorMessage(err) });
    }
  }
}

async function sendChat(ctx: AppContext, c: LlmConfigView, req: ChatRequest, seen: (body: unknown) => void): Promise<{ text: string; model: string; kind: LlmKind }> {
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
  seen(body);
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
    purpose: 'settings.test',
  });
  return { ok: true, ms: Date.now() - started, answer: r.text.slice(0, 200), model: r.model };
}

export interface LlmUsageRow {
  kind: string; model: string; local: boolean; purpose: string;
  calls: number; counted: number; promptTokens: number; completionTokens: number; first: string; last: string;
}
/**
 * The totals of every recorded call (item 35b), by provider, model, place and purpose, with the
 * whole split into the owner's network (local) and outside it (cloud). `counted` is how many calls
 * came back with token counts; a call without them (no answer, a timeout) adds nothing.
 */
export async function llmUsage(ctx: Pick<AppContext, 'db'>): Promise<{ rows: LlmUsageRow[]; local: { calls: number; promptTokens: number; completionTokens: number }; cloud: { calls: number; promptTokens: number; completionTokens: number }; recent: Array<{ at: string; kind: string; model: string; local: boolean; purpose: string; outcome: string; promptTokens: number | null; completionTokens: number | null; durationMs: number }> }> {
  const rows = await ctx.db.select({
    kind: llmCalls.kind, model: llmCalls.model, local: llmCalls.local, purpose: llmCalls.purpose,
    calls: sql<number>`count(*)::int`,
    counted: sql<number>`count(${llmCalls.promptTokens})::int`,
    promptTokens: sql<number>`coalesce(sum(${llmCalls.promptTokens}), 0)::bigint`,
    completionTokens: sql<number>`coalesce(sum(${llmCalls.completionTokens}), 0)::bigint`,
    first: sql<string>`min(${llmCalls.at})`, last: sql<string>`max(${llmCalls.at})`,
  }).from(llmCalls).groupBy(llmCalls.kind, llmCalls.model, llmCalls.local, llmCalls.purpose)
    .orderBy(llmCalls.local, llmCalls.kind, llmCalls.model, llmCalls.purpose);
  const norm = rows.map((r) => ({ ...r, promptTokens: Number(r.promptTokens), completionTokens: Number(r.completionTokens), first: new Date(r.first).toISOString(), last: new Date(r.last).toISOString() }));
  const sum = (local: boolean) => norm.filter((r) => r.local === local).reduce((a, r) => ({ calls: a.calls + r.calls, promptTokens: a.promptTokens + r.promptTokens, completionTokens: a.completionTokens + r.completionTokens }), { calls: 0, promptTokens: 0, completionTokens: 0 });
  const recent = await ctx.db.select({
    at: llmCalls.at, kind: llmCalls.kind, model: llmCalls.model, local: llmCalls.local, purpose: llmCalls.purpose, outcome: llmCalls.outcome,
    promptTokens: llmCalls.promptTokens, completionTokens: llmCalls.completionTokens, durationMs: llmCalls.durationMs,
  }).from(llmCalls).orderBy(desc(llmCalls.at), desc(llmCalls.id)).limit(20);
  return { rows: norm, local: sum(true), cloud: sum(false), recent: recent.map((r) => ({ ...r, at: r.at.toISOString() })) };
}

/**
 * Once, at start: an installation whose log module had its own model endpoint (before item 33)
 * gets that endpoint as the app's language model, key included, unless one is set already.
 */
export async function migrateLlmFromLogModule(ctx: AppContext): Promise<boolean> {
  // Once means once: a model the owner removed later must not come back at the next start (found
  // in review). The marker is set whatever happens below, and the old row is removed when copied.
  if (await readRow(ctx, MIGRATED_KEY)) return false;
  await writeRow(ctx, MIGRATED_KEY, true, null);
  if (await readRow(ctx, CONFIG_KEY)) return false;
  const ep = await readRow<{ url: string; secret: string | null }>(ctx, OLD_ENDPOINT_KEY);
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
      await writeRow(ctx, KEY_KEY, { sealed: ctx.box.seal(ctx.box.open(ep.secret, OLD_ENDPOINT_KEY), SEAL_CONTEXT) }, null);
    } catch { /* an unreadable key is not carried over; the owner sets it again */ }
  }
  await ctx.db.delete(settings).where(eq(settings.key, OLD_ENDPOINT_KEY));
  await audit(ctx, { userId: null, action: 'llm.config', subjectType: 'settings', subjectId: null, details: { kind: c.kind, url: c.url, model: c.model, from: 'log-analysis' } });
  return true;
}
