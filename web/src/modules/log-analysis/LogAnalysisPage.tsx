// The log analysis module's page (item 13): which backend receives data, the
// collection settings, which targets take part, and the daily view per target.
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { useAction, useApi } from '../../hooks';
import { Badge, ErrorNote, TimeAgo, formatDate } from '../../components/ui';
import type { ModulePageProps } from '../index';

type Kind = 'ollama' | 'openai' | 'anthropic';
interface Settings {
  targets: Record<string, boolean>;
  backend: { kind: Kind; model: string; contextSize: number; maxTokens: number };
  redact: boolean;
  collectAt: string;
  window: { start: string; end: string } | null;
  queueDays: number;
  retainRawDays: number;
  mailHighSeverity: boolean;
  windowsChannels: string[];
  maxLines: number;
  maxBytes: number;
}
interface Row {
  id: string; name: string; kind: string; enabled: boolean; lastDay: string | null;
  patterns: number | null; newPatterns: number | null; increased: number | null;
  analysis: { day: string; state: string; findings: number; error: string | null } | null;
}
interface Overview {
  settings: Settings;
  defaults: Record<Kind, string>;
  endpoint: { url: string; hasSecret: boolean; local: boolean } | null;
  redactionActive: boolean;
  inWindow: boolean;
  queued: number;
  targets: Row[];
}
interface Pattern {
  id: string; source: string; pattern: string; level: string; count: number; firstSeen: string | null; lastSeen: string | null;
  examples: string[]; interval: string | null; trend: 'new' | 'increased' | 'unchanged' | 'stopped'; previousAverage: number | null;
}
interface AiFinding { title: string; severity: 'high' | 'medium' | 'low'; patterns: string[]; explanation: string; action: string; confidence: string; trend?: string }
interface DayData {
  digest: { day: string; collectedAt: string; lines: number; truncated: boolean; facts: Record<string, unknown>; patterns: Pattern[]; targetName: string };
  analysis: { state: string; error: string | null; findings: AiFinding[]; dropped: number; omittedPatterns: number; redacted: number; backend: { kind: string; model: string } | null; finishedAt: string | null } | null;
}

const BASE = '/api/v1/modules/log-analysis';
const KIND_LABEL: Record<Kind, string> = { ollama: 'Ollama (native API)', openai: 'OpenAI-compatible endpoint', anthropic: 'Anthropic API' };
const URL_HINT: Record<Kind, string> = { ollama: 'http://192.168.1.100:11434', openai: 'http://192.168.1.100:8000/v1', anthropic: 'https://api.anthropic.com' };
const SEV: Record<string, string> = { high: 'bad', medium: 'warn', low: 'info' };
const TREND: Record<string, string> = { new: 'warn', increased: 'bad', unchanged: '', stopped: 'ok' };
const STATE: Record<string, string> = { done: 'ok', queued: 'info', failed: 'bad', expired: 'warn', skipped: '' };

/** Collection facts in words: "up 12 days", "journal: read", "2 failed units". */
function factText(key: string, v: unknown): string {
  const n = Number(v);
  switch (key) {
    case 'uptimeSeconds': return n >= 86400 ? `up ${Math.floor(n / 86400)} days` : `up ${Math.floor(n / 3600)} hours`;
    case 'failedUnits': return `${n} failed unit${n === 1 ? '' : 's'}`;
    case 'failedTasks': return `${n} failed Proxmox task${n === 1 ? '' : 's'}`;
    case 'containers': return `${n} containers`;
    case 'restarting': return `${n} restarted`;
    case 'exitedWithError': return `${n} exited with an error`;
    case 'channelsNotReadable': return `not readable: ${String(v)}`;
    default: return `${key}: ${String(v)}`;
  }
}

export function LogAnalysisPage(_props: ModulePageProps) {
  const ov = useApi<Overview>(`${BASE}/overview`, { refreshMs: 30_000 });
  const [view, setView] = useState<{ targetId: string; day: string | null } | null>(null);
  if (!ov.data) return <ErrorNote error={ov.error} />;
  const o = ov.data;
  return (
    <>
      <h1>Logs</h1>
      <p className="muted small" style={{ marginTop: -6 }}>
        Once a day, the warnings and errors of the machines you switch on below are reduced to patterns and sent to the model you choose.
        Its answer is shown as text and as findings; nothing it writes is executed.
      </p>
      <BackendCard o={o} onSaved={ov.reload} />
      <TargetsCard o={o} onChange={ov.reload} onView={(targetId, day) => setView({ targetId, day })} />
      {view && <DailyView key={view.targetId} targetId={view.targetId} day={view.day} name={o.targets.find((t) => t.id === view.targetId)?.name ?? ''} />}
      <CollectionCard s={o.settings} onSaved={ov.reload} />
    </>
  );
}

function BackendCard({ o, onSaved }: { o: Overview; onSaved: () => void }) {
  const [kind, setKind] = useState<Kind>(o.settings.backend.kind);
  const [model, setModel] = useState(o.settings.backend.model);
  const [contextSize, setContextSize] = useState(String(o.settings.backend.contextSize));
  const [maxTokens, setMaxTokens] = useState(String(o.settings.backend.maxTokens));
  const [url, setUrl] = useState(o.endpoint?.url ?? '');
  const [key, setKey] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const save = useAction();
  const test = useAction();

  const submit = async () => {
    setResult(null);
    const ok = await save.run(async () => {
      await api.put(`/api/v1/modules/log-analysis/endpoints/llm`, { url, ...(key ? { secret: key } : {}) });
      await api.put(`${BASE}/settings`, { backend: { kind, model, contextSize: Number(contextSize), maxTokens: Number(maxTokens) } });
      return true;
    });
    if (ok) {
      setKey('');
      onSaved();
    }
  };
  const runTest = async () => {
    setResult(null);
    const r = await test.run(() => api.post<{ ms: number; answer: string }>(`${BASE}/test-backend`));
    if (r) setResult(`Answered in ${(r.ms / 1000).toFixed(1)} s: ${r.answer}`);
  };
  const ep = o.endpoint;
  return (
    <div className="card pad section">
      <h2 style={{ marginTop: 0 }}>Model backend</h2>
      {ep ? (
        <div className={`alert ${ep.local ? 'info' : 'warn'}`}>
          Digests are sent to <span className="mono">{ep.url}</span>, {ep.local ? 'on your own network.' : 'outside your network.'}{' '}
          {!ep.local && (o.settings.redact
            ? 'User names, addresses, host and domain names are replaced by placeholders before sending, and put back here.'
            : 'Redaction is off: names and addresses are sent as they are.')}
        </div>
      ) : <div className="alert warn">No backend yet. Analyses wait in the queue until one is set up{o.queued ? ` (${o.queued} waiting)` : ''}.</div>}
      <ErrorNote error={save.error} />
      <div className="form-grid">
        <div className="field">
          <label>Backend</label>
          <select value={kind} onChange={(e) => { const k = e.target.value as Kind; setKind(k); if (!model || Object.values(o.defaults).includes(model)) setModel(o.defaults[k]); }}>
            {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </div>
        <div className="field">
          <label>Address</label>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={URL_HINT[kind]} />
        </div>
        <div className="field">
          <label>Model</label>
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={kind === 'openai' ? 'the model name your endpoint serves' : o.defaults[kind]} />
        </div>
        {kind === 'ollama' && (
          <div className="field">
            <label>Context size (tokens)</label>
            <input value={contextSize} inputMode="numeric" onChange={(e) => setContextSize(e.target.value)} />
            <div className="hint">Sent as num_ctx with every request; the digest is trimmed to fit.</div>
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
            <input type="password" value={key} autoComplete="new-password" onChange={(e) => setKey(e.target.value)} placeholder={ep?.hasSecret ? 'Saved; type to replace' : kind === 'openai' ? 'if the endpoint needs one' : ''} />
            <div className="hint">Encrypted with the app's key; the module itself never sees it.</div>
          </div>
        )}
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button className="primary" onClick={submit} disabled={save.busy || !url || (kind !== 'openai' && !model)}>Save</button>
        <button onClick={runTest} disabled={test.busy || !ep}>{test.busy ? 'Asking…' : 'Test the backend'}</button>
      </div>
      {test.error && <div className="alert bad" style={{ marginTop: 10 }}>{test.error}</div>}
      {result && <div className="alert ok" style={{ marginTop: 10 }}>{result}</div>}
    </div>
  );
}

function TargetsCard({ o, onChange, onView }: { o: Overview; onChange: () => void; onView: (id: string, day: string | null) => void }) {
  const act = useAction();
  const toggle = async (r: Row) => {
    if (await act.run(() => api.put(`${BASE}/targets/${r.id}`, { enabled: !r.enabled }))) onChange();
  };
  const run = async (r: Row) => {
    const res = await act.run(() => api.post<{ day: string }>(`${BASE}/run/${r.id}`));
    if (res) {
      onChange();
      onView(r.id, res.day);
    }
  };
  return (
    <div className="card section">
      <div style={{ padding: "14px 16px 0" }}>
        <h2 style={{ margin: 0 }}>Machines</h2>
        <p className="small muted">
          Off for every machine until you switch it on. Collection runs daily at {o.settings.collectAt} (server time) and reads the last 24 hours.
          {o.queued ? ` ${o.queued} analysis waiting for the backend.` : ''}{!o.inWindow && o.settings.window ? ` Analysis runs between ${o.settings.window.start} and ${o.settings.window.end}.` : ''}
        </p>
        <ErrorNote error={act.error} />
      </div>
      <div className="table-wrap">
        <table className="small">
          <thead><tr><th>Machine</th><th>Daily</th><th>Last day</th><th>Patterns</th><th>Analysis</th><th /></tr></thead>
          <tbody>
            {o.targets.map((r) => (
              <tr key={r.id}>
                <td><strong>{r.name}</strong> <span className="faint">{r.kind}</span></td>
                <td>
                  <label className="check" style={{ margin: 0 }}>
                    <input type="checkbox" checked={r.enabled} onChange={() => toggle(r)} disabled={act.busy} /> {r.enabled ? 'on' : 'off'}
                  </label>
                </td>
                <td className="nowrap">{r.lastDay ?? <span className="faint">–</span>}</td>
                <td className="nowrap">
                  {r.patterns ?? <span className="faint">–</span>}
                  {!!r.newPatterns && <> <Badge kind="warn">{r.newPatterns} new</Badge></>}
                  {!!r.increased && <> <Badge kind="bad">{r.increased} increased</Badge></>}
                </td>
                <td title={r.analysis?.error ?? ''}>
                  {r.analysis ? <><Badge kind={STATE[r.analysis.state]}>{r.analysis.state}</Badge>{r.analysis.state === 'done' ? ` ${r.analysis.findings} finding(s)` : ''}</> : <span className="faint">–</span>}
                </td>
                <td className="right nowrap">
                  {r.lastDay && <button className="small" onClick={() => onView(r.id, r.lastDay)}>View</button>}{' '}
                  <button className="small" onClick={() => run(r)} disabled={act.busy}>Collect now</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DailyView({ targetId, day, name }: { targetId: string; day: string | null; name: string }) {
  const days = useApi<{ days: Array<{ day: string; patterns: number; state: string | null; findings: number }> }>(`${BASE}/days/${targetId}`);
  const [selected, setSelected] = useState<string | null>(day);
  useEffect(() => {
    if (!selected && days.data?.days[0]) setSelected(days.data.days[0].day);
  }, [days.data, selected]);
  const data = useApi<DayData>(selected ? `${BASE}/digest/${targetId}/${selected}` : null);
  const [open, setOpen] = useState<string | null>(null);
  const d = data.data;
  const byId = new Map((d?.digest.patterns ?? []).map((p) => [p.id, p]));
  return (
    <div className="card pad section">
      <div className="row between" style={{ gap: 12, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0 }}>{name}: daily view</h2>
        <select value={selected ?? ''} onChange={(e) => setSelected(e.target.value)} style={{ width: 'auto' }} aria-label="Day">
          {days.data?.days.map((x) => <option key={x.day} value={x.day}>{x.day} · {x.patterns} patterns{x.state ? ` · ${x.state}` : ''}</option>)}
        </select>
      </div>
      <ErrorNote error={days.error || data.error} />
      {d && (
        <>
          <p className="small muted">
            Collected {formatDate(d.digest.collectedAt)} · {d.digest.lines} lines read{d.digest.truncated ? ' (bounded: the oldest were left out)' : ''} · {d.digest.patterns.filter((p) => p.count > 0).length} patterns
            {Object.entries(d.digest.facts).filter(([, v]) => v !== null && v !== '').map(([k, v]) => ` · ${factText(k, v)}`).join('')}
          </p>
          <h3>What the model found</h3>
          {!d.analysis && <p className="muted">Not analysed.</p>}
          {d.analysis && d.analysis.state !== 'done' && (
            <div className={`alert ${d.analysis.state === 'failed' ? 'bad' : 'info'}`}><Badge kind={STATE[d.analysis.state]}>{d.analysis.state}</Badge> {d.analysis.error ?? ''}</div>
          )}
          {d.analysis?.state === 'done' && (
            <>
              <p className="small muted">
                {d.analysis.backend ? `${d.analysis.backend.model} (${d.analysis.backend.kind})` : ''}{d.analysis.finishedAt ? <>, <TimeAgo value={d.analysis.finishedAt} /></> : null}
                {d.analysis.redacted ? ` · ${d.analysis.redacted} names and addresses were replaced before sending and are shown here as they are` : ''}
                {d.analysis.omittedPatterns ? ` · ${d.analysis.omittedPatterns} less important patterns did not fit the context` : ''}
                {d.analysis.dropped ? ` · ${d.analysis.dropped} finding(s) dropped for citing patterns that do not exist` : ''}
              </p>
              {!d.analysis.findings.length && <p>Nothing that needs attention.</p>}
              <div className="stack">
                {d.analysis.findings.map((f, i) => (
                  <div key={i} className="card pad" style={{ boxShadow: 'none' }}>
                    <div className="row" style={{ gap: 8 }}>
                      <Badge kind={SEV[f.severity]}>{f.severity}</Badge>
                      <strong>{f.title}</strong>
                      <span className="small faint">confidence {f.confidence}{f.trend ? ` · ${f.trend}` : ''}</span>
                    </div>
                    <p style={{ margin: '6px 0' }}>{f.explanation}</p>
                    <p className="muted" style={{ margin: '6px 0' }}>Suggested: {f.action}</p>
                    <div className="small faint">Based on: {f.patterns.map((id) => byId.get(id)?.pattern ?? id).join(' · ')}</div>
                  </div>
                ))}
              </div>
            </>
          )}
          <h3>Patterns</h3>
          <div className="table-wrap">
            <table className="small">
              <thead><tr><th>Level</th><th>Source</th><th>Pattern</th><th>Count</th><th>Trend</th><th>Interval</th><th>Last seen</th></tr></thead>
              <tbody>
                {d.digest.patterns.map((p) => (
                  <tr key={p.id} onClick={() => setOpen(open === p.id ? null : p.id)} style={{ cursor: 'pointer' }}>
                    <td>{p.level}</td>
                    <td className="mono">{p.source}</td>
                    <td className="mono" style={{ overflowWrap: 'anywhere' }}>
                      {p.pattern}
                      {open === p.id && <pre className="log" style={{ marginTop: 6 }}>{p.examples.join('\n')}</pre>}
                    </td>
                    <td>{p.count}{p.previousAverage !== null ? <span className="faint"> (avg {p.previousAverage})</span> : null}</td>
                    <td><Badge kind={TREND[p.trend]}>{p.trend}</Badge></td>
                    <td className="nowrap">{p.interval ?? <span className="faint">–</span>}</td>
                    <td className="nowrap">{p.lastSeen ? formatDate(p.lastSeen) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function CollectionCard({ s, onSaved }: { s: Settings; onSaved: () => void }) {
  const [f, setF] = useState({
    collectAt: s.collectAt, windowOn: !!s.window, start: s.window?.start ?? '22:00', end: s.window?.end ?? '06:00',
    queueDays: String(s.queueDays), retainRawDays: String(s.retainRawDays), redact: s.redact, mailHighSeverity: s.mailHighSeverity,
    channels: s.windowsChannels.join('\n'),
  });
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const set = (patch: Partial<typeof f>) => {
    setSaved(false);
    setF({ ...f, ...patch });
  };
  const save = async () => {
    const ok = await act.run(() => api.put(`${BASE}/settings`, {
      collectAt: f.collectAt, window: f.windowOn ? { start: f.start, end: f.end } : null, queueDays: Number(f.queueDays),
      retainRawDays: Number(f.retainRawDays), redact: f.redact, mailHighSeverity: f.mailHighSeverity,
      windowsChannels: f.channels.split('\n').map((c) => c.trim()).filter(Boolean),
    }));
    if (ok) {
      setSaved(true);
      onSaved();
    }
  };
  return (
    <div className="card pad section">
      <h2 style={{ marginTop: 0 }}>Collection and privacy</h2>
      <ErrorNote error={act.error} />
      {saved && <div className="alert ok">Saved.</div>}
      <div className="form-grid">
        <div className="field">
          <label>Collect daily at (server time)</label>
          <input value={f.collectAt} onChange={(e) => set({ collectAt: e.target.value })} placeholder="05:00" />
        </div>
        <div className="field">
          <label>Wait for the backend up to (days)</label>
          <input value={f.queueDays} inputMode="numeric" onChange={(e) => set({ queueDays: e.target.value })} />
          <div className="hint">For a model server that is not always on; older analyses expire.</div>
        </div>
        <div className="field">
          <label>Keep raw lines (days)</label>
          <input value={f.retainRawDays} inputMode="numeric" onChange={(e) => set({ retainRawDays: e.target.value })} />
          <div className="hint">0 = only the digest is kept; raw lines are discarded after reduction.</div>
        </div>
      </div>
      <label className="check field">
        <input type="checkbox" checked={f.windowOn} onChange={(e) => set({ windowOn: e.target.checked })} /> Run analysis only between
        <input value={f.start} onChange={(e) => set({ start: e.target.value })} style={{ width: 70, margin: '0 6px' }} disabled={!f.windowOn} /> and
        <input value={f.end} onChange={(e) => set({ end: e.target.value })} style={{ width: 70, margin: '0 6px' }} disabled={!f.windowOn} />
      </label>
      <label className="check field">
        <input type="checkbox" checked={f.redact} onChange={(e) => set({ redact: e.target.checked })} />
        Replace user names, IP addresses, host and domain names before sending to a backend outside your network
      </label>
      <label className="check field">
        <input type="checkbox" checked={f.mailHighSeverity} onChange={(e) => set({ mailHighSeverity: e.target.checked })} />
        Mail at once when the model rates a new finding high (otherwise it is in the weekly mail)
      </label>
      <div className="field">
        <label>Extra Windows event channels (one per line)</label>
        <textarea rows={4} value={f.channels} onChange={(e) => set({ channels: e.target.value })} />
        <div className="hint">System and Application are always read, at Critical, Error and Warning.</div>
      </div>
      <button className="primary" onClick={save} disabled={act.busy}>Save</button>
    </div>
  );
}
