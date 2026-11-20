// The model backends behind one interface (item 13d). Every request goes through
// the module API to the endpoint the owner configured ("llm"); the core adds its key
// to the request, so this code never sees it.
// - Ollama: native /api/chat with options.num_ctx and think: false set explicitly
//   (its OpenAI-compatible endpoint ignores the context size).
// - Any OpenAI-compatible endpoint: /chat/completions with a JSON response format.
// - Anthropic: the Messages API, /v1/messages, with a JSON schema output format.
import type { ModuleHttp } from '../api';
import { FINDINGS_SCHEMA } from './prompt';
import type { Settings } from './types';

export const ENDPOINT = 'llm';
export const ANTHROPIC_VERSION = '2026-10-21';
/** Models that accept server-side refusal fallbacks; others are sent without them. */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

/** The backend cannot be reached now: keep the analysis queued and try later. */
export class BackendUnavailable extends Error {}
/** The backend answered with an error that a retry will not fix. */
export class BackendError extends Error {}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

const tail = (s: string, n = 400) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** Sends one conversation and returns the model's text. */
export async function chat(http: ModuleHttp, backend: Settings['backend'], system: string, messages: ChatMessage[], timeoutMs = 10 * 60_000): Promise<string> {
  const ep = await http.endpoint(ENDPOINT);
  if (!ep) throw new BackendError('No model backend is set up (Log analysis, Settings)');
  if (!backend.model) throw new BackendError('No model is named in the settings');
  let res;
  try {
    if (backend.kind === 'ollama') {
      res = await http.request(ENDPOINT, {
        method: 'POST', path: '/api/chat', timeoutMs, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: backend.model,
          messages: [{ role: 'system', content: system }, ...messages],
          stream: false,
          think: false,
          format: FINDINGS_SCHEMA,
          options: { num_ctx: backend.contextSize, temperature: 0 },
        }),
      });
    } else if (backend.kind === 'openai') {
      res = await http.request(ENDPOINT, {
        method: 'POST', path: '/chat/completions', timeoutMs, headers: { 'content-type': 'application/json' },
        ...(ep.hasSecret ? { secretHeader: { header: 'authorization', prefix: 'Bearer ' } } : {}),
        body: JSON.stringify({
          model: backend.model,
          messages: [{ role: 'system', content: system }, ...messages],
          temperature: 0,
          response_format: { type: 'json_object' },
        }),
      });
    } else {
      const fallbacks = FALLBACK_MODELS.has(backend.model);
      res = await http.request(ENDPOINT, {
        method: 'POST', path: '/v1/messages', timeoutMs, secretHeader: { header: 'x-api-key' },
        headers: {
          'content-type': 'application/json',
          'anthropic-version': ANTHROPIC_VERSION,
          ...(fallbacks ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
        },
        body: JSON.stringify({
          model: backend.model,
          max_tokens: backend.maxTokens,
          system,
          messages,
          output_config: { format: { type: 'json_schema', schema: FINDINGS_SCHEMA }, effort: 'medium' },
          ...(fallbacks ? { fallbacks: 'default' } : {}),
        }),
      });
    }
  } catch (err) {
    // Connection refused, DNS, timeout: the backend is not there right now.
    throw new BackendUnavailable((err as Error).message);
  }

  if (res.status === 429 || res.status >= 500) throw new BackendUnavailable(`HTTP ${res.status}: ${tail(res.text)}`);
  if (res.status >= 300) throw new BackendError(`The backend answered HTTP ${res.status}: ${tail(res.text)}`);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(res.text) as Record<string, unknown>;
  } catch {
    throw new BackendError(`The backend answered something that is not JSON: ${tail(res.text, 200)}`);
  }

  if (backend.kind === 'ollama') {
    const content = (body.message as { content?: unknown } | undefined)?.content;
    if (typeof content !== 'string') throw new BackendError(`Unexpected answer from Ollama: ${tail(res.text, 200)}`);
    return content;
  }
  if (backend.kind === 'openai') {
    const content = (body.choices as Array<{ message?: { content?: unknown } }> | undefined)?.[0]?.message?.content;
    if (typeof content !== 'string') throw new BackendError(`Unexpected answer from the endpoint: ${tail(res.text, 200)}`);
    return content;
  }
  // Anthropic: check why it stopped before reading the content.
  const stop = body.stop_reason;
  if (stop === 'refusal') throw new BackendError('The model declined this request');
  if (stop === 'max_tokens') throw new BackendError(`The answer was cut off at ${backend.maxTokens} tokens; raise the limit in the settings`);
  const blocks = (body.content as Array<{ type?: string; text?: string }> | undefined) ?? [];
  const text = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
  if (!text) throw new BackendError('The answer had no text');
  return text;
}

/** A tiny request to check that the backend answers and the model exists. */
export async function testBackend(http: ModuleHttp, backend: Settings['backend']): Promise<{ ok: true; ms: number; answer: string }> {
  const started = Date.now();
  const answer = await chat(http, { ...backend, maxTokens: Math.min(backend.maxTokens, 1024) }, 'Answer with the JSON object {"findings": []} and nothing else.', [{ role: 'user', content: 'Test.' }], 120_000);
  return { ok: true, ms: Date.now() - started, answer: answer.slice(0, 200) };
}
