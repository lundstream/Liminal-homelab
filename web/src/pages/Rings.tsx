import { useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, ErrorNote, Modal, TimeAgo, formatDate } from '../components/ui';
import { useZones, ZoneSelect } from '../zones';
import { KIND_LABEL, type Target } from '../types';
import type { PageProps } from '../components/Shell';
import { Link } from '../router';

interface Ring {
  id: string;
  name: string;
  kind: string;
  description: string;
  delayDays: number;
  deadlineDays: number;
  mode: 'automatic' | 'approve';
  /** Item 47: updates that fix a known exploited vulnerability skip the waiting days. */
  fastKev: boolean;
  window: { days: number[]; start: string; durationMinutes: number };
  sortOrder: number;
  zoneId: string | null;
  targets: number;
  containers: number;
}

interface Evaluation {
  status: 'no_ring' | 'excluded' | 'up_to_date' | 'waiting' | 'due' | 'overdue' | 'held';
  held?: unknown[];
  due: unknown[];
  waiting: unknown[];
  overdue: unknown[];
  nextDueAt: string | null;
  deadline: string | null;
  nextWindowStart: string | null;
  inWindow: boolean;
  approvalRequired: boolean;
}

interface Subject {
  subjectType: 'target' | 'container';
  id: string;
  name: string;
  targetId: string;
  kind: string;
  zoneId: string;
  ringId: string | null;
  excluded: boolean;
  excludeReason: string | null;
  isNew: boolean;
  evaluation: Evaluation;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function windowText(w: Ring['window']) {
  const days = !w.days.length || w.days.length === 7 ? 'every day' : w.days.map((d) => DAYS[d]).join(', ');
  const h = w.durationMinutes / 60;
  return `${days} ${w.start}, ${Number.isInteger(h) ? h : h.toFixed(1)} h`;
}

export function PolicyBadge({ e }: { e: Evaluation }) {
  switch (e.status) {
    case 'no_ring':
      return <Badge kind="warn" title="Not patched automatically until it has a ring">no ring</Badge>;
    case 'excluded':
      return <Badge>excluded</Badge>;
    case 'up_to_date':
      return <Badge kind="ok">up to date</Badge>;
    case 'waiting':
      return <Badge kind="info" title={`Due ${formatDate(e.nextDueAt)}`}>waiting for delay</Badge>;
    case 'due':
      return <Badge kind={e.approvalRequired ? 'warn' : 'accent'}>{e.approvalRequired ? 'due, needs approval' : 'due'}</Badge>;
    case 'overdue':
      return <Badge kind="bad">overdue</Badge>;
    case 'held':
      return <Badge kind="bad" title="The only pending versions were part of a run that was rolled back (which of them made it fail is not known); they are skipped until released under its updates, and newer versions are offered as usual">held back</Badge>;
  }
}

export function RingsPage(_props: PageProps) {
  const rings = useApi<{ rings: Ring[] }>('/api/v1/rings');
  const policy = useApi<{ subjects: Subject[] }>('/api/v1/policy', { refreshMs: 60_000 });
  const targets = useApi<{ targets: Target[] }>('/api/v1/targets');
  const zones = useZones();
  const [editing, setEditing] = useState<Ring | 'new' | null>(null);
  const [excluding, setExcluding] = useState<Subject | null>(null);
  const act = useAction();

  const reload = () => {
    rings.reload();
    policy.reload();
  };
  const hostName = (id: string) => targets.data?.targets.find((t) => t.id === id)?.name ?? '';
  const setRing = (s: Subject, ringId: string) =>
    act.run(() => (s.subjectType === 'target'
      ? api.put(`/api/v1/targets/${s.id}/ring`, { ringId: ringId || null })
      : api.put('/api/v1/containers/ring', { itemIds: [s.id], ringId: ringId || null }))).then(reload);
  const include = (s: Subject) =>
    act.run(() => api.put(s.subjectType === 'target' ? `/api/v1/targets/${s.id}/exclusion` : `/api/v1/containers/${s.id}/exclusion`, { excluded: false })).then(reload);

  const ringsFor = (s: Subject) => (rings.data?.rings ?? []).filter((r) => !r.zoneId || r.zoneId === s.zoneId);
  const subjects = [...(policy.data?.subjects ?? [])].sort((a, b) => Number(b.subjectType === 'target') - Number(a.subjectType === 'target') || a.name.localeCompare(b.name));

  return (
    <>
      <div className="row between">
        <h1>Rings and windows</h1>
        <button onClick={() => setEditing('new')}>Add ring</button>
      </div>
      <ErrorNote error={rings.error || policy.error || act.error} />
      <div className="card table-wrap section">
        <table>
          <thead>
            <tr>
              <th>Ring</th><th>Delay</th><th>Deadline</th><th>Window</th><th>Mode</th>{zones.multi && <th>Zone</th>}<th>Members</th><th />
            </tr>
          </thead>
          <tbody>
            {rings.data?.rings.map((r) => (
              <tr key={r.id}>
                <td>
                  <strong>{r.name}</strong>
                  {r.description && <div className="small faint">{r.description}</div>}
                </td>
                <td className="nowrap">{r.delayDays === 0 ? 'on release' : `${r.delayDays} d`}</td>
                <td className="nowrap">{r.deadlineDays} d</td>
                <td className="nowrap">{windowText(r.window)}</td>
                <td>{r.mode === 'automatic' ? <Badge kind="accent">automatic</Badge> : <Badge kind="warn">approve</Badge>}{r.fastKev && <div className="small faint">known exploited: no delay</div>}</td>
                {zones.multi && <td>{r.zoneId ? zones.name(r.zoneId) : 'any zone'}</td>}
                <td className="nowrap">{r.targets} machine{r.targets === 1 ? '' : 's'}, {r.containers} container{r.containers === 1 ? '' : 's'}</td>
                <td className="right"><button className="small" onClick={() => setEditing(r)}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">
        Delay and deadline count from the day an update was first seen. Nothing without a ring is patched automatically, and a new
        container never inherits one.
      </p>

      <h2>Membership</h2>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr><th>Machine or container</th><th>Ring</th><th>Status</th><th>Pending</th><th>Next window</th><th>Deadline</th><th /></tr>
          </thead>
          <tbody>
            {subjects.map((s) => {
              const e = s.evaluation;
              const pending = e.due.length + e.waiting.length;
              return (
                <tr key={s.id}>
                  <td>
                    <span style={{ fontWeight: 550 }}><Link to={`/machines/${s.targetId}${s.subjectType === 'container' ? '#containers' : ''}`}>{s.name}</Link></span>{' '}
                    <span className="small muted">{s.subjectType === 'container' ? `container on ${hostName(s.targetId)}` : KIND_LABEL[s.kind as keyof typeof KIND_LABEL]}</span>
                    {s.isNew && <> <Badge kind="info">new</Badge></>}
                    {s.excluded && s.excludeReason && <div className="small faint">Excluded: {s.excludeReason}</div>}
                  </td>
                  <td>
                    <select value={s.ringId ?? ''} onChange={(ev) => setRing(s, ev.target.value)} disabled={act.busy} style={{ minWidth: 130 }}>
                      <option value="">No ring</option>
                      {ringsFor(s).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  </td>
                  <td><PolicyBadge e={e} /></td>
                  <td className="nowrap">{pending ? `${pending}${e.due.length && e.waiting.length ? ` (${e.due.length} due)` : ''}` : '–'}</td>
                  <td className="nowrap">{e.inWindow ? 'now' : e.nextWindowStart ? <TimeAgo value={e.nextWindowStart} /> : '–'}</td>
                  <td className="nowrap">{e.deadline ? formatDate(e.deadline) : '–'}</td>
                  <td className="right">
                    {s.excluded
                      ? <button className="small" onClick={() => include(s)}>Include</button>
                      : <button className="small" onClick={() => setExcluding(s)}>Exclude</button>}
                  </td>
                </tr>
              );
            })}
            {policy.data && !subjects.length && <tr><td colSpan={7} className="empty">No machines or containers yet. Add them under Machines; each then gets a ring here, which decides when it is patched.</td></tr>}
          </tbody>
        </table>
      </div>
      {editing && <RingForm ring={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {excluding && <ExcludeDialog subject={excluding} onClose={() => setExcluding(null)} onDone={() => { setExcluding(null); reload(); }} />}
    </>
  );
}

function ExcludeDialog({ subject, onClose, onDone }: { subject: Subject; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const save = async () => {
    const path = subject.subjectType === 'target' ? `/api/v1/targets/${subject.id}/exclusion` : `/api/v1/containers/${subject.id}/exclusion`;
    if (await run(() => api.put(path, { excluded: true, reason }))) onDone();
  };
  return (
    <Modal title={`Exclude ${subject.name}`} onClose={onClose} footer={
      <>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || reason.trim().length < 5}>Exclude</button>
      </>
    }>
      <ErrorNote error={error} />
      <p className="small muted">An excluded {subject.subjectType} is never patched automatically, whatever its ring says. Its updates still show as pending.</p>
      <div className="field">
        <label>Reason (required)</label>
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} style={{ fontFamily: 'inherit' }} />
      </div>
    </Modal>
  );
}

function RingForm({ ring, onClose, onSaved }: { ring: Ring | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(ring?.name ?? '');
  const [description, setDescription] = useState(ring?.description ?? '');
  const [delayDays, setDelay] = useState(String(ring?.delayDays ?? 3));
  const [deadlineDays, setDeadline] = useState(String(ring?.deadlineDays ?? 10));
  const [mode, setMode] = useState<'automatic' | 'approve'>(ring?.mode ?? 'automatic');
  const [fastKev, setFastKev] = useState(ring?.fastKev ?? false);
  const [days, setDays] = useState<number[]>(ring?.window.days ?? []);
  const [start, setStart] = useState(ring?.window.start ?? '03:00');
  const [hours, setHours] = useState(String((ring?.window.durationMinutes ?? 180) / 60));
  const [zoneId, setZoneId] = useState(ring?.zoneId ?? '');
  const zones = useZones();
  const { busy, error, run } = useAction();

  const toggleDay = (d: number) => setDays((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d].sort()));
  const save = async () => {
    const body = {
      name, description, delayDays: Number(delayDays), deadlineDays: Number(deadlineDays), mode, fastKev,
      window: { days, start, durationMinutes: Math.round(Number(hours) * 60) },
      ...(zones.multi ? { zoneId: zoneId || null } : {}),
    };
    if (await run(() => (ring ? api.patch(`/api/v1/rings/${ring.id}`, body) : api.post('/api/v1/rings', body)))) onSaved();
  };
  const remove = async () => {
    if (ring && confirm(`Delete ring ${ring.name}?`) && (await run(() => api.del(`/api/v1/rings/${ring.id}`)))) onSaved();
  };

  return (
    <Modal title={ring ? `Edit ring ${ring.name}` : 'New ring'} onClose={onClose} wide footer={
      <>
        {ring && <button className="danger" onClick={remove} disabled={busy} style={{ marginRight: 'auto' }}>Delete</button>}
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !name}>Save</button>
      </>
    }>
      <ErrorNote error={error} />
      <div className="form-grid">
        <div className="field"><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field"><label>Delay after release (days)</label><input value={delayDays} onChange={(e) => setDelay(e.target.value)} inputMode="numeric" /></div>
        <div className="field"><label>Deadline after release (days)</label><input value={deadlineDays} onChange={(e) => setDeadline(e.target.value)} inputMode="numeric" /></div>
        {zones.multi && <ZoneSelect value={zoneId} onChange={setZoneId} label="Zone (empty = any)" />}
      </div>
      <div className="field"><label>Description</label><input value={description} onChange={(e) => setDescription(e.target.value)} /></div>
      <div className="field">
        <label>Mode</label>
        <div className="row">
          <label className="check"><input type="radio" checked={mode === 'automatic'} onChange={() => setMode('automatic')} /> Automatic: patch in the window</label>
          <label className="check"><input type="radio" checked={mode === 'approve'} onChange={() => setMode('approve')} /> Approve: ask first, then patch in the window</label>
        </div>
      </div>
      <div className="field">
        <label className="check">
          <input type="checkbox" checked={fastKev} onChange={(e) => setFastKev(e.target.checked)} />{' '}
          Known exploited first: an update that fixes a vulnerability in CISA&apos;s catalogue of known exploited ones skips the delay and goes in the next window
        </label>
        <div className="small faint">
          Still with the safety net, the health check and the rollback, and still waiting for approval if this ring asks for it. Which updates fix
          such a vulnerability comes from the vulnerability watch module, once its sources are confirmed. On Linux a job installs every pending update
          of the machine, so the others come along.
        </div>
      </div>
      <div className="field">
        <label>Maintenance window</label>
        <div className="row">
          {DAYS.map((d, i) => (
            <label key={d} className="check"><input type="checkbox" checked={days.includes(i)} onChange={() => toggleDay(i)} /> {d}</label>
          ))}
          <span className="small muted">(none ticked = every day)</span>
        </div>
        <div className="form-grid" style={{ marginTop: 8 }}>
          <div className="field"><label>Starts at</label><input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></div>
          <div className="field"><label>Length (hours)</label><input value={hours} onChange={(e) => setHours(e.target.value)} inputMode="decimal" /></div>
        </div>
        <p className="small muted" style={{ margin: '6px 0 0' }}>
          No job begins to change a machine outside this window. A job that has begun is allowed to finish, with its health check and
          rollback, even after the window has closed.
        </p>
      </div>
    </Modal>
  );
}
