// Settings, Language model (item 33): the one model of the app. Every module that uses a language
// model (log analysis, reports) asks the app for it; none is configured on its own. The key is
// sealed by the server and never comes back.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { ErrorNote } from './ui';

type Kind = 'ollama' | 'openai' | 'anthropic';
interface Llm { kind: Kind; url: string; model: string; contextSize: number; maxTokens: number; hasKey: boolean; local: boolean }
const KIND_LABEL: Record<Kind, string> = { ollama: 'Ollama (native API)', openai: 'OpenAI-compatible endpoint', anthropic: 'Anthropic API' };
const URL_HINT: Record<Kind, string> = { ollama: 'http://ollama.lan:11434', openai: 'http://llm.lan:8000/v1', anthropic: 'https://api.anthropic.com' };

export function LlmSettings() {
  const data = useApi<{ llm: Llm | null; defaults: Record<Kind, string> }>('/api/v1/settings/llm');
  const [kind, setKind] = useState<Kind>('ollama');
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [contextSize, setContextSize] = useState('16384');
  const [maxTokens, setMaxTokens] = useState('16000');
  const [key, setKey] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const save = useAction();
  const test = useAction();

  useEffect(() => {
    const l = data.data?.llm;
    if (!l) return;
    setKind(l.kind); setUrl(l.url); setModel(l.model); setContextSize(String(l.contextSize)); setMaxTokens(String(l.maxTokens));
  }, [data.data]);
  if (!data.data) return <ErrorNote error={data.error} />;
  const l = data.data.llm;
  const defaults = data.data.defaults;

  const submit = async () => {
    setResult(null);
    const body = { kind, url: url.trim(), model: model.trim(), contextSize: Number(contextSize), maxTokens: Number(maxTokens), ...(key ? { key } : {}) };
    if (await save.run(() => api.put('/api/v1/settings/llm', body))) { setKey(''); data.reload(); }
  };
  const removeKey = async () => {
    if (!l) return;
    if (await save.run(() => api.put('/api/v1/settings/llm', { kind: l.kind, url: l.url, model: l.model, contextSize: l.contextSize, maxTokens: l.maxTokens, key: null }))) data.reload();
  };
  const remove = async () => {
    if (confirm('Remove the language model? Log analysis waits and reports cannot be written until one is set again.') && await save.run(() => api.del('/api/v1/settings/llm'))) data.reload();
  };
  const runTest = async () => {
    setResult(null);
    const r = await test.run(() => api.post<{ ms: number; answer: string; model: string }>('/api/v1/settings/llm/test', {}));
    if (r) setResult(`${r.model} answered in ${(r.ms / 1000).toFixed(1)} s: ${r.answer}`);
  };

  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>Language model</h2>
      <p className="small muted">
        The one model every module uses that asks for one (log analysis, reports), set here once. What a module sends is shown on its own page; secrets the
        app recognises (keys, passwords, tokens) are removed from everything before it is sent.
      </p>
      {l ? (
        <div className={`alert small ${l.local ? 'info' : 'warn'}`}>
          Requests go to <span className="mono">{l.url}</span>, {l.local ? 'on your own network.' : 'outside your network: what a module sends leaves it.'}
        </div>
      ) : <div className="alert warn small">No language model yet. Modules that need one wait until it is set.</div>}
      <ErrorNote error={save.error} />
      <div className="form-grid">
        <div className="field">
          <label>Kind</label>
          <select value={kind} onChange={(e) => { const k = e.target.value as Kind; setKind(k); if (!model || Object.values(defaults).includes(model)) setModel(defaults[k]); }}>
            {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </div>
        <div className="field">
          <label>Address</label>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={URL_HINT[kind]} />
        </div>
        <div className="field">
          <label>Model</label>
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={kind === 'openai' ? 'the model name your endpoint serves' : defaults[kind]} />
        </div>
        {kind === 'ollama' && (
          <div className="field">
            <label>Context size (tokens)</label>
            <input value={contextSize} inputMode="numeric" onChange={(e) => setContextSize(e.target.value)} />
            <div className="hint">Sent as num_ctx with every request.</div>
          </div>
        )}
        {kind === 'anthropic' && (
          <div className="field">
            <label>Answer limit (tokens)</label>
            <input value={maxTokens} inputMode="numeric" onChange={(e) => setMaxTokens(e.target.value)} />
          </div>
        )}
        {kind !== 'ollama' && (
          <div className="field">
            <label>API key</label>
            <input type="password" value={key} autoComplete="new-password" onChange={(e) => setKey(e.target.value)} placeholder={l?.hasKey ? 'Saved; type to replace' : kind === 'openai' ? 'if the endpoint needs one' : ''} />
            <div className="hint">
              Encrypted with the app's key; no module ever sees it. It is kept only for this kind and address: change either and it is
              removed unless you type it again. Sent only over https or to an address on your own network.
            </div>
          </div>
        )}
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button className="primary" onClick={submit} disabled={save.busy || !url.trim() || !model.trim()}>Save</button>
        <button onClick={runTest} disabled={test.busy || !l}>{test.busy ? 'Asking…' : 'Test the model'}</button>
        {l?.hasKey && <button onClick={removeKey} disabled={save.busy}>Remove the key</button>}
        {l && <button className="danger" onClick={remove} disabled={save.busy}>Remove</button>}
      </div>
      {test.error && <div className="alert bad" style={{ marginTop: 10 }}>{test.error}</div>}
      {result && <div className="alert ok" style={{ marginTop: 10 }}>{result}</div>}
    </div>
  );
}
