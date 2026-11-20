// The audit log (item 12): every action with who did it (or the system), newest
// first, filterable by kind, 100 at a time.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { ErrorNote, formatDate } from './ui';

interface Entry {
  id: number;
  ts: string;
  userId: string | null;
  username: string | null;
  action: string;
  subjectType: string | null;
  subjectId: string | null;
  details: Record<string, unknown> | null;
  ip: string | null;
}

const KINDS: Array<[string, string]> = [
  ['', 'Everything'], ['auth.', 'Sign-in and passwords'], ['job.', 'Jobs'], ['target.', 'Targets'], ['credential.', 'Credentials'],
  ['inventory.', 'Inventory'], ['container.', 'Containers'], ['ring.', 'Rings'], ['finding', 'Findings'], ['health_check.', 'Health checks'],
  ['update.', 'Held updates'], ['state.', 'State collection'], ['safety_net.', 'Safety nets'], ['windows_helper.', 'Windows helper'],
  ['settings.', 'Settings'], ['notify.', 'Notifications'], ['zone.', 'Zones'], ['api.', 'Other requests'],
];

const short = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
};

export function AuditLog() {
  const [kind, setKind] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  const load = async (before?: number) => {
    setError(null);
    try {
      const q = new URLSearchParams();
      if (kind) q.set('action', kind);
      if (before) q.set('before', String(before));
      const res = await api.get<{ entries: Entry[]; more: boolean }>(`/api/v1/audit?${q}`);
      setEntries((prev) => (before ? [...prev, ...res.entries] : res.entries));
      setMore(res.more);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  useEffect(() => {
    void load();
  }, [kind]);

  return (
    <div className="card pad">
      <div className="row between" style={{ gap: 12, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0 }}>Audit log</h2>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Show" style={{ width: 'auto' }}>
          {KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </div>
      <p className="small muted">Every action, with the user who did it; "system" is the app itself (discovery, policy, cleanup). Secrets are never written here.</p>
      <ErrorNote error={error} />
      <div className="table-wrap">
        <table className="small">
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Subject</th><th>Details</th></tr></thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} onClick={() => setOpen(open === e.id ? null : e.id)} style={{ cursor: e.details ? 'pointer' : undefined }}>
                <td className="nowrap">{formatDate(e.ts)}</td>
                <td className="nowrap">{e.username ?? (e.userId ? 'removed user' : <span className="faint">system</span>)}{e.ip ? <div className="faint mono">{e.ip}</div> : null}</td>
                <td className="mono nowrap">{e.action}</td>
                <td className="mono">{e.subjectType ? `${e.subjectType}${e.subjectId ? ` ${short(e.subjectId)}` : ''}` : ''}</td>
                <td className="mono">
                  {e.details && (open === e.id
                    ? <pre className="log" style={{ maxHeight: 260 }}>{JSON.stringify(e.details, null, 2)}</pre>
                    : short(e.details))}
                </td>
              </tr>
            ))}
            {!entries.length && !error && <tr><td colSpan={5} className="empty">Nothing recorded.</td></tr>}
          </tbody>
        </table>
      </div>
      {more && <button style={{ marginTop: 10 }} onClick={() => load(entries[entries.length - 1]?.id)}>Older entries</button>}
    </div>
  );
}
