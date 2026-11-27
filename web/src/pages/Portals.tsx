// Item 41: Portals. Links to the home's admin interfaces, grouped; the owner adds, edits, groups and
// removes them. The app suggests only what it already knows. Every link is a plain link that opens
// in a new tab without a referrer or an opener; the server never fetches one.
import { useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { ErrorNote } from '../components/ui';
import type { PageProps } from '../components/Shell';

export interface Portal { id: string; group: string; name: string; url: string; note: string }
interface Suggestion { group: string; name: string; url: string; note: string; source: string }
interface Data { portals: Portal[]; wall: boolean; suggestions: Suggestion[] }

/** Only http and https become links; anything else (it never should be) is shown as text. */
export const isWebLink = (u: string) => /^https?:\/\//i.test(u);
export function PortalLink({ p }: { p: { name: string; url: string } }) {
  return isWebLink(p.url) ? <a href={p.url} target="_blank" rel="noopener noreferrer">{p.name}</a> : <span>{p.name}</span>;
}
/** Groups in the order they first appear. */
export function grouped(list: Portal[]): Array<[string, Portal[]]> {
  const m = new Map<string, Portal[]>();
  for (const p of list) m.set(p.group, [...(m.get(p.group) ?? []), p]);
  return [...m.entries()];
}

export function PortalsPage(_props: PageProps) {
  const d = useApi<Data>('/api/v1/portals');
  const act = useAction();
  const [editing, setEditing] = useState<Portal | 'new' | null>(null);
  const [form, setForm] = useState({ group: '', name: '', url: '', note: '' });
  if (!d.data) return <ErrorNote error={d.error} />;
  const open = (p: Portal | 'new', from?: Suggestion) => {
    setEditing(p);
    setForm(p === 'new' ? { group: from?.group ?? '', name: from?.name ?? '', url: from?.url ?? '', note: from?.note ?? '' } : { group: p.group, name: p.name, url: p.url, note: p.note });
  };
  const save = async () => {
    const ok = await act.run(() => (editing === 'new' ? api.post('/api/v1/portals', form) : api.put(`/api/v1/portals/${(editing as Portal).id}`, form)));
    if (ok) { setEditing(null); d.reload(); }
  };
  const remove = async (p: Portal) => {
    if (confirm(`Remove the link ${p.name}?`) && await act.run(() => api.del(`/api/v1/portals/${p.id}`))) d.reload();
  };
  const toggleWall = async () => {
    if (await act.run(() => api.put('/api/v1/portals-wall', { show: !d.data!.wall }))) d.reload();
  };
  const groups = [...new Set(d.data.portals.map((p) => p.group))];

  return (
    <>
      <div className="row between">
        <h1>Portals</h1>
        <button className="primary" onClick={() => open('new')}>Add a link</button>
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>
        The admin pages of your home in one place. They are plain links that open in a new tab; the app never visits them or checks whether
        they answer. Suggestions come only from what the app already knows, never from looking around your network.
      </p>
      <ErrorNote error={act.error} />
      {editing && (
        <div className="card pad section">
          <h2 style={{ marginTop: 0 }}>{editing === 'new' ? 'Add a link' : `Edit ${editing.name}`}</h2>
          <div className="form-grid">
            <div className="field"><label>Name</label><input value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div className="field"><label>Address</label><input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://pve.lan:8006" /><div className="hint">http or https only.</div></div>
            <div className="field">
              <label>Group</label>
              <input value={form.group} maxLength={40} list="portal-groups" onChange={(e) => setForm({ ...form, group: e.target.value })} placeholder="Other" />
              <datalist id="portal-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
            </div>
            <div className="field"><label>Note</label><input value={form.note} maxLength={200} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="primary" onClick={save} disabled={act.busy || !form.name.trim() || !form.url.trim()}>Save</button>
            <button onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      )}
      {d.data.portals.length === 0 && !editing && <p className="small">No links yet. Add the admin pages you open often (the router, the NAS, a service's settings) with <b>Add a link</b>; once machines are added under Machines, the app suggests their pages.</p>}
      <div className="portal-groups">
        {grouped(d.data.portals).map(([g, list]) => (
          <section key={g} className="card pad" aria-label={g}>
            <h2 style={{ marginTop: 0 }}>{g}</h2>
            <ul className="portal-list">
              {list.map((p) => (
                <li key={p.id}>
                  <div className="portal-main">
                    <PortalLink p={p} />
                    <div className="small muted wrap-any">{p.url}{p.note ? ` · ${p.note}` : ''}</div>
                  </div>
                  <span className="row" style={{ gap: 6 }}>
                    <button className="small" onClick={() => open(p)}>Edit</button>
                    <button className="small danger" onClick={() => remove(p)}>Remove</button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {d.data.suggestions.length > 0 && (
        <div className="card pad section">
          <h2 style={{ marginTop: 0 }}>Suggested</h2>
          <p className="small muted">From what the app already knows. Nothing is added until you choose.</p>
          <ul className="portal-list">
            {d.data.suggestions.map((s) => (
              <li key={s.url}>
                <div className="portal-main"><strong>{s.name}</strong><div className="small muted wrap-any">{s.url} · from {s.source}</div></div>
                <button className="small" onClick={() => open('new', s)}>Add…</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="check section">
        <input type="checkbox" checked={d.data.wall} onChange={toggleWall} disabled={act.busy} /> Show these links on the wall view
      </label>
    </>
  );
}
