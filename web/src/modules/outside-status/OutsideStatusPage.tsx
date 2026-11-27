// Outside services (item 40): which services outside the home are up, from their own Statuspage feeds.
// Nothing is fetched until you confirm each address here; the result shows on the Status page and the
// wall view. Addresses are shown as plain links that open in a new tab without a referrer.
import { useState } from 'react';
import { api } from '../../api';
import { useAction, useApi } from '../../hooks';
import { Badge, ErrorNote, formatDate } from '../../components/ui';
import { Link } from '../../router';
import type { ModulePageProps } from '../index';

interface Result { state: 'ok' | 'warning' | 'critical' | 'unknown'; description: string | null; indicator: string | null; incidents: Array<{ name: string; impact: string; status: string }>; checkedAt: string; error: string | null; okAt: string | null }
interface Service { endpoint: string; name: string; url: string; builtIn: boolean; confirmedUrl: string | null; result: Result | null }
const BASE = '/api/v1/modules/outside-status';
const ENDPOINTS = '/api/v1/modules/outside-status/endpoints';
const BADGE = { ok: ['ok', 'up'], warning: ['warn', 'degraded'], critical: ['bad', 'down'], unknown: ['', 'unknown'] } as const;

export function OutsideStatusPage(_props: ModulePageProps) {
  const o = useApi<{ services: Service[]; checking: boolean }>(`${BASE}/overview`, { refreshMs: 15_000 });
  const act = useAction();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  if (!o.data) return <ErrorNote error={o.error} />;
  const confirm = async (s: Service) => {
    if (await act.run(() => api.put(`${ENDPOINTS}/${s.endpoint}`, { url: s.url }))) o.reload();
  };
  const stop = async (s: Service) => {
    if (window.confirm(`Stop checking ${s.name}? Nothing is fetched from ${s.url} until you confirm it again.`) && await act.run(() => api.del(`${ENDPOINTS}/${s.endpoint}`))) o.reload();
  };
  const remove = async (s: Service) => {
    if (!window.confirm(`Remove ${s.name}?`)) return;
    if (await act.run(async () => { if (s.confirmedUrl) await api.del(`${ENDPOINTS}/${s.endpoint}`); return api.del(`${BASE}/services/${s.endpoint}`); })) o.reload();
  };
  const add = async () => {
    const ok = await act.run(async () => {
      const r = await api.post<{ endpoint: string; url: string }>(`${BASE}/services`, { name: name.trim(), url: url.trim() });
      return api.put(`${ENDPOINTS}/${r.endpoint}`, { url: r.url });
    });
    if (ok) { setName(''); setUrl(''); o.reload(); }
  };
  const check = async () => {
    if (await act.run(() => api.post(`${BASE}/refresh`, {}))) setTimeout(() => o.reload(), 2500);
  };
  const confirmed = o.data.services.filter((s) => s.confirmedUrl).length;

  return (
    <>
      <h1>Outside services</h1>
      <p className="muted small">
        Whether services outside the home are up, from each service's own status page, every ten minutes. The result shows on the{' '}
        <Link to="/status">Status page</Link> and the wall view. <strong>Nothing is fetched from an address until you confirm it here.</strong> Each
        request goes only to that address, does not follow redirects, and gives up after 15 seconds; the answer is read as plain data.
        Microsoft 365, Steam and Battle.net publish no status feed that works without an account or a key, so they are not offered.
      </p>
      <ErrorNote error={act.error} />
      <div className="card table-wrap section">
        <table>
          <thead><tr><th>Service</th><th>Address</th><th>Now</th><th /></tr></thead>
          <tbody>
            {o.data.services.map((s) => {
              const r = s.result;
              const [kind, word] = r ? BADGE[r.error ? 'unknown' : r.state] : ['', s.confirmedUrl ? 'not checked yet' : 'not confirmed'];
              return (
                <tr key={s.endpoint}>
                  <td style={{ fontWeight: 550 }}>{s.name}{!s.builtIn && <div className="small faint">added by you</div>}</td>
                  <td className="small wrap-any"><a href={s.url} target="_blank" rel="noopener noreferrer">{s.url}</a></td>
                  <td className="small">
                    <Badge kind={kind}>{word}</Badge>{' '}
                    {r?.error ? <span>Could not be checked: {r.error}</span> : r ? <span>{r.description}{r.incidents.length ? `: ${r.incidents.map((i) => i.name).join('; ')}` : ''}</span> : null}
                    {r && <div className="faint">checked {formatDate(r.checkedAt)}{r.error && r.okAt ? `; last good ${formatDate(r.okAt)}` : ''}</div>}
                  </td>
                  <td className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                    {!s.confirmedUrl && <button className="small primary" onClick={() => confirm(s)} disabled={act.busy}>Confirm this address</button>}
                    {s.confirmedUrl && <button className="small" onClick={() => stop(s)} disabled={act.busy}>Stop checking</button>}
                    {!s.builtIn && <button className="small danger" onClick={() => remove(s)} disabled={act.busy}>Remove</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button onClick={check} disabled={act.busy || !confirmed || o.data.checking}>{o.data.checking ? 'Checking…' : 'Check now'}</button>
        <span className="small muted">{confirmed} of {o.data.services.length} confirmed.</span>
      </div>

      <div className="card pad section">
        <h2 style={{ marginTop: 0 }}>Add a service</h2>
        <p className="small muted">
          Any status page made with Atlassian Statuspage (most of them: they answer at <span className="mono">/api/v2/status.json</span>). Type its
          address; adding it is your confirmation that the app may fetch from it.
        </p>
        <div className="form-grid">
          <div className="field"><label>Name</label><input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Discord" /></div>
          <div className="field"><label>Status page address</label><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://discordstatus.com" /></div>
        </div>
        <button className="primary" onClick={add} disabled={act.busy || !name.trim() || !url.trim()}>Confirm this address and add</button>
      </div>
    </>
  );
}
