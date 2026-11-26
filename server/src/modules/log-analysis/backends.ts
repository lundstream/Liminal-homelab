// The model behind the log analysis is the app's one language model (Settings, Language model;
// item 33, D-189). The module asks the core through api.llm; the core holds the endpoint and its
// key, speaks Ollama, OpenAI-compatible endpoints and the Anthropic API (services/llm.ts, which
// is where the request shapes of item 13d moved), and redacts secrets from what it sends.
import { ModuleLlmError, type ModuleApi } from '../api';
import { FINDINGS_SCHEMA } from './prompt';

/** The model cannot be reached now: keep the analysis queued and try later. */
export class BackendUnavailable extends Error {}
/** The model answered with an error that a retry will not fix. */
export class BackendError extends Error {}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Sends one conversation and returns the model's text. */
export async function chat(api: ModuleApi, system: string, messages: ChatMessage[], timeoutMs = 10 * 60_000): Promise<string> {
  try {
    return (await api.llm.chat({ system, messages, schema: FINDINGS_SCHEMA, timeoutMs, purpose: 'analysis' })).text;
  } catch (err) {
    if (err instanceof ModuleLlmError) throw err.retryable ? new BackendUnavailable(err.message) : new BackendError(err.message);
    throw err;
  }
}

/** A tiny request to check that the model answers. */
export async function testBackend(api: ModuleApi): Promise<{ ok: true; ms: number; answer: string }> {
  const started = Date.now();
  const answer = await chat(api, 'Answer with the JSON object {"findings": []} and nothing else.', [{ role: 'user', content: 'Test.' }], 120_000);
  return { ok: true, ms: Date.now() - started, answer: answer.slice(0, 200) };
}
