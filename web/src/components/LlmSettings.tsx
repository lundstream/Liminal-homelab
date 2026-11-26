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
      <LlmUsage key={result ?? test.error ?? ''} />
    </div>
  );
}

interface UsageRow { kind: string; model: string; local: boolean; purpose: string; calls: number; counted: number; promptTokens: number; completionTokens: number; first: string; last: string }
interface UsageSum { calls: number; promptTokens: number; completionTokens: number }
interface Usage {
  rows: UsageRow[]; local: UsageSum; cloud: UsageSum;
  recent: Array<{ at: string; kind: string; model: string; local: boolean; purpose: string; outcome: string; promptTokens: number | null; completionTokens: number | null; durationMs: number }>;
}
const n = (v: number) => v.toLocaleString('en-US');
const PURPOSE: Record<string, string> = {
  'reports.report': 'a report', 'reports.report-retry': 'a report, corrected once', 'log-analysis.analysis': 'log analysis', 'settings.test': 'Test the model',
};

/** Item 35b: every call's tokens as the provider reported them; no prompt or answer is kept. */
function LlmUsage() {
  const u = useApi<Usage>('/api/v1/settings/llm/usage');
  if (!u.data) return <ErrorNote error={u.error} />;
  const { rows, local, cloud, recent } = u.data;
  return (
    <section style={{ marginTop: 22 }} aria-labelledby="llm-usage">
      <h3 id="llm-usage">Tokens used</h3>
      <p className="small muted">
        Every call to the model, counted as the model's server reported it (Ollama: prompt_eval_count and eval_count; the others: their
        usage fields). Only the counts, the model and what the call was for are kept, never what was sent or answered.
      </p>
      {rows.length === 0 ? <p className="small">No calls yet.</p> : (
        <>
          <table className="small">
            <thead><tr><th>Where</th><th>Calls</th><th>Prompt tokens</th><th>Answer tokens</th></tr></thead>
            <tbody>
              <tr><td>On your own network</td><td>{n(local.calls)}</td><td>{n(local.promptTokens)}</td><td>{n(local.completionTokens)}</td></tr>
              <tr><td>Outside your network</td><td>{n(cloud.calls)}</td><td>{n(cloud.promptTokens)}</td><td>{n(cloud.completionTokens)}</td></tr>
            </tbody>
          </table>
          <table className="small" style={{ marginTop: 12 }}>
            <thead><tr><th>Model</th><th>For</th><th>Calls</th><th>With counts</th><th>Prompt tokens</th><th>Answer tokens</th><th>Between</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.kind}|${r.model}|${r.local}|${r.purpose}`}>
                  <td><span className="mono wrap-any">{r.model}</span> <span className="muted">({r.kind}{r.local ? ', local' : ', outside'})</span></td>
                  <td>{PURPOSE[r.purpose] ?? r.purpose}</td>
                  <td>{n(r.calls)}</td><td>{n(r.counted)}</td><td>{n(r.promptTokens)}</td><td>{n(r.completionTokens)}</td>
                  <td className="mono">{r.first.slice(0, 10)}{r.last.slice(0, 10) !== r.first.slice(0, 10) ? ` to ${r.last.slice(0, 10)}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <details style={{ marginTop: 10 }}>
            <summary className="small">The last {recent.length} calls</summary>
            <table className="small">
              <thead><tr><th>When (UTC)</th><th>For</th><th>Outcome</th><th>Prompt</th><th>Answer</th><th>Took</th></tr></thead>
              <tbody>
                {recent.map((r, i) => (
                  <tr key={i}>
                    <td className="mono">{r.at.slice(0, 16).replace('T', ' ')}</td><td>{PURPOSE[r.purpose] ?? r.purpose}</td><td>{r.outcome}</td>
                    <td>{r.promptTokens === null ? 'not reported' : n(r.promptTokens)}</td><td>{r.completionTokens === null ? 'not reported' : n(r.completionTokens)}</td>
                    <td>{(r.durationMs / 1000).toFixed(1)} s</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
