// Item 42: notification channels next to mail: ntfy and Discord webhooks get the same events that are
// mailed at once, with the same wording. The address is a secret: sealed, never shown again in full.
import { useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, ErrorNote, formatDate } from './ui';

type Kind = 'ntfy' | 'discord';
interface Channel { id: string; kind: Kind; name: string; enabled: boolean; createdAt: string; hint: string; hasToken: boolean }
interface Delivery { title: string; status: string; at: string; error: string | null }
const KIND: Record<Kind, string> = { ntfy: 'ntfy', discord: 'Discord webhook' };

export function ChannelSettings() {
  const d = useApi<{ channels: Channel[]; deliveries: Record<string, Delivery[]> }>('/api/v1/channels', { refreshMs: 60_000 });
  const act = useAction();
  const [kind, setKind] = useState<Kind>('ntfy');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [note, setNote] = useState<string | null>(null);
  if (!d.data) return <ErrorNote error={d.error} />;
  const add = async () => {
    setNote(null);
    if (await act.run(() => api.post('/api/v1/channels', { kind, name: name.trim(), url: url.trim(), ...(kind === 'ntfy' && token.trim() ? { token: token.trim() } : {}) }))) {
      setName(''); setUrl(''); setToken(''); d.reload();
    }
  };
  const test = async (c: Channel) => {
    setNote(null);
    if (await act.run(() => api.post(`/api/v1/channels/${c.id}/test`, {}))) setNote(`A test was sent to ${c.name}.`);
  };
  const toggle = async (c: Channel) => {
    if (await act.run(() => api.put(`/api/v1/channels/${c.id}`, { enabled: !c.enabled }))) d.reload();
  };
  const remove = async (c: Channel) => {
    if (confirm(`Remove ${c.name}? Its address is deleted.`) && await act.run(() => api.del(`/api/v1/channels/${c.id}`))) d.reload();
  };
  return (
    <div className="card pad" style={{ gridColumn: '1 / -1' }}>
      <h2 style={{ marginTop: 0 }}>Other channels</h2>
      <p className="small muted">
        ntfy and Discord get the same events that are mailed at once (rollbacks, stopped jobs, approvals, unreachable machines, missed
        deadlines, and failures if you chose them), with the same words, whether or not mail is set up. A channel gets only events raised after
        it was added. Its address is a secret: it is stored encrypted, never shown again in full, and never written to a log.
      </p>
      <ErrorNote error={act.error} />
      {note && <div className="alert ok small">{note}</div>}
      {d.data.channels.length > 0 && (
        <div className="table-wrap">
          <table className="small">
            <thead><tr><th>Channel</th><th>Address</th><th>Last deliveries</th><th /></tr></thead>
            <tbody>
              {d.data.channels.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.name}</strong><div className="faint">{KIND[c.kind]}{c.hasToken ? ', with a token' : ''}{c.enabled ? '' : ', off'}</div></td>
                  <td className="mono wrap-any">{c.hint}</td>
                  <td>
                    {(d.data!.deliveries[c.id] ?? []).slice(0, 3).map((x, i) => (
                      <div key={i}><Badge kind={x.status === 'sent' ? 'ok' : x.status === 'failed' ? 'bad' : 'warn'}>{x.status}</Badge> {x.title} <span className="faint">{formatDate(x.at)}</span>{x.error ? <div className="faint wrap-any">{x.error}</div> : null}</div>
                    ))}
                    {!(d.data!.deliveries[c.id] ?? []).length && <span className="faint">none yet</span>}
                  </td>
                  <td className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                    <button className="small" onClick={() => test(c)} disabled={act.busy}>Send a test</button>
                    <button className="small" onClick={() => toggle(c)} disabled={act.busy}>{c.enabled ? 'Switch off' : 'Switch on'}</button>
                    <button className="small danger" onClick={() => remove(c)} disabled={act.busy}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h3>Add a channel</h3>
      <div className="form-grid">
        <div className="field">
          <label>Kind</label>
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            <option value="ntfy">ntfy</option>
            <option value="discord">Discord webhook</option>
          </select>
        </div>
        <div className="field"><label>Name</label><input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={kind === 'ntfy' ? 'Phone' : 'Homelab channel'} /></div>
        <div className="field">
          <label>{kind === 'ntfy' ? 'Topic address' : 'Webhook address'}</label>
          <input type="password" autoComplete="off" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={kind === 'ntfy' ? 'https://ntfy.example.com/my-secret-topic' : 'https://discord.com/api/webhooks/…'} />
          <div className="hint">{kind === 'ntfy' ? 'The server and the topic. Over https, or http on your own network.' : 'Discord: the channel, Edit, Integrations, Webhooks, Copy Webhook URL.'}</div>
        </div>
        {kind === 'ntfy' && (
          <div className="field"><label>Access token (optional)</label><input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="tk_…" /></div>
        )}
      </div>
      <button className="primary" onClick={add} disabled={act.busy || !name.trim() || !url.trim()}>Add the channel</button>
    </div>
  );
}
