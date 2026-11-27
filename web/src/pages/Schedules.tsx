// Schedules (item 16.1): what runs, on which machines, when, and what happened.
// The form shows the exact machines a schedule means before it is saved; saving
// sends that list, and the server refuses if it changed meanwhile.
import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, ErrorNote, Modal } from '../components/ui';
import { Link, navigate, useLocation } from '../router';
import { useZones } from '../zones';
import type { Target } from '../types';
import type { PageProps } from '../components/Shell';
import { JobStatus } from './Jobs';
import { ScriptLibrary } from './Scripts';

type Platform = 'linux' | 'windows';
type Op = 'run' | 'install' | 'uninstall';

export interface What { kind: string; itemId: string; version: number; op?: Op; params?: Record<string, string> }
export type Targeting =
  | { kind: 'targets'; ids: string[] } | { kind: 'ring'; ringId: string } | { kind: 'tag'; tag: string }
  | { kind: 'zone'; zoneId: string } | { kind: 'os'; os: Platform };
export type Timing =
  | { kind: 'manual' } | { kind: 'once'; at: string } | { kind: 'daily'; time: string } | { kind: 'weekly'; days: number[]; time: string }
  | { kind: 'monthly'; day: number | 'last'; time: string } | { kind: 'cron'; expr: string } | { kind: 'window' };

interface WorkParam { name: string; description: string; default: string | null; secret: boolean; required: boolean; hasDefault: boolean }
interface WorkDescription { label: string; name: string; version: number; platforms: Platform[]; params: WorkParam[]; summary: string; ops: Op[]; notes: string[] }
interface WorkItem { itemId: string; name: string; description: string; platforms: Platform[]; ops: Op[]; versions: Array<{ version: number; label: string; createdAt: string }> }
interface WorkKind { kind: string; title: string; items: WorkItem[] }

interface RunTarget { targetId: string; name: string; jobId: string | null; note: string | null; status: string | null; dryRun: boolean | null; summary: string | null }
interface RunView {
  id: string; kind: 'scheduled' | 'manual' | 'dry_run' | 'missed' | 'skipped'; scheduledFor: string | null; createdAt: string; pin: string; summary: string;
  result: 'running' | 'waiting' | 'succeeded' | 'failed' | 'mixed' | 'missed' | 'skipped' | 'nothing'; counts: Record<string, number>; targets: RunTarget[];
}
export interface ScheduleView {
  id: string; name: string; description: string; enabled: boolean; what: What; whatLabel: string; whatProblem: string | null; platforms: Platform[]; notes: string[];
  targeting: Targeting; targetingLabel: string; timing: Timing; timingLabel: string; timeZone: string; safetyNet: boolean; allowWithoutSnapshot: boolean;
  missedPolicy: 'skip' | 'run_once'; confirmedTargetIds: string[]; secretsSet: string[]; nextRunAt: string | null; lastRunAt: string | null; lastRun: RunView | null;
  finished: boolean; createdAt: string; updatedAt: string;
}
interface Preview {
  work: WorkDescription;
  resolution: { included: Array<{ id: string; name: string; kind: string; via: string }>; left: Array<{ id: string; name: string; reason: string }> };
  timingProblem: string | null; timingLabel: string | null; nextRuns: string[]; nextRunsLocal: string[]; timeZone: string;
}

/** A time in the installation's zone, which is what schedules mean. */
export function inZone(iso: string | null | undefined, tz: string): string {
  if (!iso) return '–';
  try {
    return new Date(iso).toLocaleString(undefined, { timeZone: tz, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return new Date(iso).toLocaleString();
  }
}

const RESULT: Record<RunView['result'], { kind: string; label: string; mark: string }> = {
  running: { kind: 'accent', label: 'running', mark: '…' },
  waiting: { kind: 'warn', label: 'needs approval', mark: '?' },
  succeeded: { kind: 'ok', label: 'succeeded', mark: '✓' },
  failed: { kind: 'bad', label: 'failed', mark: '✕' },
  mixed: { kind: 'bad', label: 'some failed', mark: '✕' },
  missed: { kind: 'warn', label: 'missed', mark: '⌀' },
  skipped: { kind: '', label: 'not started', mark: '–' },
  nothing: { kind: '', label: 'nothing ran', mark: '–' },
};

export function RunResult({ run }: { run: RunView | null }) {
  if (!run) return <span className="faint small">not run yet</span>;
  const r = RESULT[run.result];
  return <Badge kind={r.kind} title={run.summary}><span aria-hidden="true">{r.mark} </span>{run.kind === 'dry_run' && run.result !== 'missed' ? `dry run ${r.label}` : r.label}</Badge>;
}

const KIND_WORD: Record<RunView['kind'], string> = { scheduled: 'Scheduled', manual: 'Run now', dry_run: 'Dry run after saving', missed: 'Missed', skipped: 'Not started' };

export function SchedulesPage(_props: PageProps) {
  const { query } = useLocation();
  const list = useApi<{ schedules: ScheduleView[]; timeZone: string }>('/api/v1/schedules', { refreshMs: 15_000 });
  // "Pick targets and a schedule" from a package or a script opens the form with the item chosen.
  const preset = query.get('new') ? { kind: query.get('kind') ?? '', itemId: query.get('item') ?? '', version: Number(query.get('version') ?? 0), op: (query.get('op') as Op | null) ?? undefined } : null;
  const [editing, setEditing] = useState<ScheduleView | 'new' | null>(preset ? 'new' : null);
  const [tab, setTab] = useState<'schedules' | 'scripts'>(query.get('tab') === 'scripts' ? 'scripts' : 'schedules');
  // "Schedule…" on a script's row changes only the query of this page, which stays mounted:
  // open the form whenever a preset arrives, not only on the first render (D-160).
  const presetKey = preset ? `${preset.kind}:${preset.itemId}:${preset.version}:${preset.op ?? ''}` : '';
  useEffect(() => {
    if (presetKey) setEditing('new');
  }, [presetKey]);
  const tz = list.data?.timeZone ?? '';
  const pick = (t: 'schedules' | 'scripts') => {
    setTab(t);
    navigate(t === 'scripts' ? '/schedules?tab=scripts' : '/schedules', { replace: true });
  };

  return (
    <>
      <div className="row between">
        <h1>Schedules and scripts</h1>
        {tab === 'schedules' && <button className="primary" onClick={() => setEditing('new')}>New schedule</button>}
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'schedules'} className={tab === 'schedules' ? 'active' : ''} onClick={() => pick('schedules')}>Schedules</button>
        <button role="tab" aria-selected={tab === 'scripts'} className={tab === 'scripts' ? 'active' : ''} onClick={() => pick('scripts')}>Script library</button>
      </div>
      {tab === 'scripts' ? <ScriptLibrary /> : (
        <>
          <ErrorNote error={list.error} />
          <div className="card table-wrap">
            <table>
              <thead><tr><th>Schedule</th><th>Runs</th><th>On</th><th>When</th><th>Next run</th><th>Last result</th></tr></thead>
              <tbody>
                {list.data?.schedules.map((s) => (
                  <tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/schedules/${s.id}`)}>
                    <td style={{ fontWeight: 550 }}>
                      {s.name} {!s.enabled && <Badge>paused</Badge>} {s.finished && <Badge>done</Badge>}
                      {!s.safetyNet && <> <Badge kind="warn" title="The safety net is switched off for this schedule">no safety net</Badge></>}
                    </td>
                    <td className="small">{s.whatLabel}{s.what.op && s.what.op !== 'run' ? ` (${s.what.op})` : ''}{s.whatProblem && <div className="alert bad small">{s.whatProblem}</div>}</td>
                    <td className="small">{s.targetingLabel}</td>
                    <td className="small">{s.timingLabel}</td>
                    <td className="nowrap small">{s.nextRunAt ? <span title={inZone(s.nextRunAt, tz)}>{inZone(s.nextRunAt, tz)}</span> : <span className="faint">{s.enabled ? '–' : 'paused'}</span>}</td>
                    <td><RunResult run={s.lastRun} /></td>
                  </tr>
                ))}
                {list.data && !list.data.schedules.length && (
                  <tr><td colSpan={6} className="empty">No schedules yet. A schedule runs a script from the library, or installs a software package, on the machines you pick: now, once, on a recurring time, or in each machine's maintenance window. Start with a script under Script library, then New schedule. Patching needs no schedule: rings decide when.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {tz && <p className="small faint" style={{ marginTop: 10 }}>Times are in the installation's time zone, {tz}. Daylight saving never skips or doubles a run.</p>}
        </>
      )}
      {editing && (
        <ScheduleForm
          schedule={editing === 'new' ? null : editing}
          preset={editing === 'new' ? preset : null}
          onClose={() => { setEditing(null); if (preset) navigate('/schedules', { replace: true }); }}
          onSaved={(id) => { setEditing(null); list.reload(); navigate(`/schedules/${id}`); }}
        />
      )}
    </>
  );
}

export function ScheduleDetailPage({ params }: PageProps) {
  const res = useApi<{ schedule: ScheduleView; history: RunView[] }>(`/api/v1/schedules/${params.id}`, { refreshMs: 5000 });
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();
  const s = res.data?.schedule;
  if (!s) return <><ErrorNote error={res.error} />{!res.error && <p className="muted">Loading…</p>}</>;
  const tz = s.timeZone;
  const act = async (path: string) => {
    if (await run(() => api.post(path))) res.reload();
  };
  const remove = async () => {
    if (confirm(`Delete the schedule ${s.name}? Its jobs stay in the job history.`) && (await run(() => api.del(`/api/v1/schedules/${s.id}`)))) navigate('/schedules');
  };
  return (
    <>
      <p className="small"><Link to="/schedules">Schedules</Link></p>
      <div className="row between">
        <h1>{s.name} {!s.enabled && <Badge>paused</Badge>} {s.finished && <Badge>done</Badge>}</h1>
        <div className="row">
          <button className="primary" onClick={() => act(`/api/v1/schedules/${s.id}/run`)} disabled={busy} title="Runs it now on the machines it means; a machine without a successful dry run of this version gets a dry run">Run now</button>
          {s.enabled ? <button onClick={() => act(`/api/v1/schedules/${s.id}/pause`)} disabled={busy}>Pause</button> : <button onClick={() => act(`/api/v1/schedules/${s.id}/resume`)} disabled={busy}>Resume</button>}
          <button onClick={() => setEditing(true)}>Edit</button>
          <button className="danger" onClick={remove} disabled={busy}>Delete</button>
        </div>
      </div>
      <ErrorNote error={error} />
      {s.whatProblem && <div className="alert bad">{s.whatProblem}</div>}
      {!s.safetyNet && <div className="alert warn"><strong>The safety net is off for this schedule.</strong> No snapshot is taken first and nothing is rolled back if it fails; the health check still runs and says what it found.</div>}
      {s.notes.map((n) => <div key={n} className="alert info small">{n}</div>)}
      <div className="card pad section">
        <dl className="kv" style={{ margin: 0 }}>
          <dt>Runs</dt><dd>{s.whatLabel}{s.what.op && s.what.op !== 'run' ? `, ${s.what.op}` : ''}{Object.keys(s.what.params ?? {}).length ? <span className="muted small"> · {Object.entries(s.what.params ?? {}).map(([k, v]) => `${k}=${v}`).join(', ')}</span> : null}{s.secretsSet.length ? <span className="muted small"> · secret: {s.secretsSet.join(', ')} (set, never shown)</span> : null}</dd>
          <dt>On</dt><dd>{s.targetingLabel} <span className="muted small">({s.confirmedTargetIds.length} machine{s.confirmedTargetIds.length === 1 ? '' : 's'} confirmed; others that match later wait for your approval)</span></dd>
          <dt>When</dt><dd>{s.timingLabel} <span className="muted small">({tz})</span></dd>
          <dt>Next run</dt><dd>{s.nextRunAt ? inZone(s.nextRunAt, tz) : s.enabled ? (s.timing.kind === 'manual' ? 'when you click Run now' : '–') : 'paused'}</dd>
          <dt>Safety</dt><dd>{s.safetyNet ? 'Snapshot or verified backup first, health check after, rollback on failure' : 'Off: no snapshot, no rollback'}; machines without a snapshot path {s.allowWithoutSnapshot ? 'run without one' : 'wait for your approval'}</dd>
          <dt>Missed runs</dt><dd>{s.missedPolicy === 'run_once' ? 'Run once when the app is back' : 'Skipped and reported, never caught up'}</dd>
        </dl>
      </div>
      <h2>History</h2>
      <div className="stack">
        {res.data!.history.map((r) => (
          <div key={r.id} className="card pad">
            <div className="row between">
              <div><strong>{KIND_WORD[r.kind]}</strong> <span className="muted small">{inZone(r.scheduledFor ?? r.createdAt, tz)}</span></div>
              <RunResult run={r} />
            </div>
            {r.summary && <div className="small muted" style={{ marginTop: 4 }}>{r.summary}</div>}
            {r.targets.length > 0 && (
              <table className="small" style={{ marginTop: 8 }}>
                <tbody>
                  {r.targets.map((t) => (
                    <tr key={`${r.id}-${t.targetId}`}>
                      <td className="nowrap" style={{ fontWeight: 550, width: '22%' }}>{t.name}</td>
                      <td className="nowrap" style={{ width: '20%' }}>{t.jobId ? <Link to={`/jobs/${t.jobId}`}>{t.status ? <JobStatus status={t.status} /> : 'job'}{t.dryRun ? <> <Badge>dry run</Badge></> : null}</Link> : <span className="faint">no job</span>}</td>
                      <td>{t.summary ?? ''}{t.note && <div className="muted">{t.note}</div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))}
        {!res.data!.history.length && <p className="muted small">Nothing has run yet.</p>}
      </div>
      {editing && <ScheduleForm schedule={s} preset={null} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); res.reload(); }} />}
    </>
  );
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function defaultTiming(kind: Timing['kind']): Timing {
  switch (kind) {
    case 'manual': return { kind };
    case 'once': {
      const d = new Date(Date.now() + 86400_000);
      const p = (n: number) => String(n).padStart(2, '0');
      return { kind, at: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T03:00` };
    }
    case 'daily': return { kind, time: '03:00' };
    case 'weekly': return { kind, days: [1], time: '03:00' };
    case 'monthly': return { kind, day: 1, time: '03:00' };
    case 'cron': return { kind, expr: '30 2 * * 1-5' };
    case 'window': return { kind };
  }
}

function ScheduleForm({ schedule, preset, onClose, onSaved }: { schedule: ScheduleView | null; preset: Partial<What> | null; onClose: () => void; onSaved: (id: string) => void }) {
  const catalog = useApi<{ kinds: WorkKind[]; timeZone: string }>('/api/v1/work');
  const targets = useApi<{ targets: Target[] }>('/api/v1/targets');
  const rings = useApi<{ rings: Array<{ id: string; name: string }> }>('/api/v1/rings');
  const zones = useZones();
  const [name, setName] = useState(schedule?.name ?? '');
  const [description, setDescription] = useState(schedule?.description ?? '');
  const [what, setWhat] = useState<What>(schedule?.what ?? { kind: preset?.kind ?? '', itemId: preset?.itemId ?? '', version: preset?.version ?? 0, op: preset?.op, params: {} });
  const [targeting, setTargeting] = useState<Targeting>(schedule?.targeting ?? { kind: 'targets', ids: [] });
  const [timing, setTiming] = useState<Timing>(schedule?.timing ?? { kind: 'manual' });
  const [safetyNet, setSafetyNet] = useState(schedule?.safetyNet ?? true);
  const [allowWithoutSnapshot, setAllow] = useState(schedule?.allowWithoutSnapshot ?? false);
  const [missedPolicy, setMissed] = useState<'skip' | 'run_once'>(schedule?.missedPolicy ?? 'skip');
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const kinds = catalog.data?.kinds ?? [];
  const kind = kinds.find((k) => k.kind === what.kind) ?? null;
  const item = kind?.items.find((i) => i.itemId === what.itemId) ?? null;

  // Pick sensible defaults as the choices narrow.
  useEffect(() => {
    if (!catalog.data || schedule) return;
    if (!what.kind && kinds.length) setWhat((w) => ({ ...w, kind: kinds[0].kind }));
  }, [catalog.data]);
  useEffect(() => {
    if (!item) return;
    const latest = Math.max(...item.versions.map((v) => v.version));
    setWhat((w) => ({ ...w, version: item.versions.some((v) => v.version === w.version) ? w.version : latest, op: w.op && item.ops.includes(w.op) ? w.op : item.ops[0] }));
    if (!name && !schedule) setName(item.name);
  }, [item?.itemId]);

  const whatReady = !!(what.kind && what.itemId && what.version);
  // Ask the server only once the machines are chosen, so an empty choice is not an error.
  const targetsReady = targeting.kind === 'targets' ? targeting.ids.length > 0 : targeting.kind === 'tag' ? !!targeting.tag.trim() : targeting.kind === 'ring' ? !!targeting.ringId : targeting.kind === 'zone' ? !!targeting.zoneId : true;
  const complete = whatReady && targetsReady;
  const key = JSON.stringify({ what: { ...what, params: what.params ?? {} }, targeting, timing });
  useEffect(() => {
    if (!complete) return;
    let cancelled = false;
    const t = setTimeout(() => {
      api.post<Preview>('/api/v1/schedules/preview', { what, targeting, timing })
        .then((p) => { if (!cancelled) { setPreview(p); setPreviewError(null); } })
        .catch((e: Error) => { if (!cancelled) { setPreview(null); setPreviewError(e.message); } });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [key, complete]);

  const params = preview?.work.params ?? [];
  const setParam = (n: string, v: string) => setWhat((w) => ({ ...w, params: { ...(w.params ?? {}), [n]: v } }));

  const save = async () => {
    if (!preview) return;
    setStale(null);
    const plain = Object.fromEntries(Object.entries(what.params ?? {}).filter(([k, v]) => v !== '' && !params.find((p) => p.name === k)?.secret));
    const body = {
      name, description, what: { ...what, params: plain }, targeting, timing, safetyNet, allowWithoutSnapshot, missedPolicy,
      confirmedTargetIds: preview.resolution.included.map((t) => t.id),
      secrets: Object.keys(secrets).length ? secrets : undefined,
    };
    try {
      const res = await run(async () => {
        try {
          return await (schedule ? api.put<{ schedule: ScheduleView }>(`/api/v1/schedules/${schedule.id}`, body) : api.post<{ schedule: ScheduleView }>('/api/v1/schedules', body));
        } catch (e) {
          if (e instanceof ApiError && e.status === 409 && (e.details as { resolution?: Preview['resolution'] } | undefined)?.resolution) {
            setPreview((p) => (p ? { ...p, resolution: (e.details as { resolution: Preview['resolution'] }).resolution } : p));
            setStale('The machines changed while you were looking. Check the list below and save again.');
            return undefined;
          }
          throw e;
        }
      });
      if (res) onSaved(res.schedule.id);
    } catch {
      // shown by useAction
    }
  };

  const allTargets = (targets.data?.targets ?? []).filter((t) => t.kind === 'linux' || t.kind === 'windows');
  const nothingToPick = catalog.data && !kinds.some((k) => k.items.length);

  return (
    <Modal title={schedule ? `Edit ${schedule.name}` : 'New schedule'} onClose={onClose} wide footer={
      <>
        <span className="small muted" style={{ marginRight: 'auto' }}>{schedule ? 'A new version or other machines start with a dry run.' : 'Saving starts a dry run on these machines; nothing changes there.'}</span>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || !name.trim() || !preview || !!preview.timingProblem}>{schedule ? 'Save' : 'Save and dry run'}</button>
      </>
    }>
      <ErrorNote error={error} />
      {stale && <div className="alert warn">{stale}</div>}
      {nothingToPick && <div className="alert info">Nothing to schedule yet. Add a script under Schedules, Script library{kinds.some((k) => k.kind !== 'script') ? ', or a package on the Software page' : ''}.</div>}
      <div className="form-grid">
        <div className="field"><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field"><label>Description (optional)</label><input value={description} onChange={(e) => setDescription(e.target.value)} /></div>
      </div>

      <h3 style={{ margin: '6px 0 8px' }}>What runs</h3>
      <div className="form-grid">
        <div className="field">
          <label>Kind</label>
          <select value={what.kind} onChange={(e) => setWhat({ kind: e.target.value, itemId: '', version: 0, params: {} })}>
            <option value="">Choose…</option>
            {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.title}</option>)}
          </select>
        </div>
        <div className="field">
          <label>{kind?.title ?? 'Item'}</label>
          <select value={what.itemId} onChange={(e) => setWhat((w) => ({ ...w, itemId: e.target.value, params: {} }))} disabled={!kind}>
            <option value="">Choose…</option>
            {kind?.items.map((i) => <option key={i.itemId} value={i.itemId}>{i.name} ({i.platforms.map((p) => (p === 'linux' ? 'Linux' : 'Windows')).join(', ')})</option>)}
          </select>
        </div>
        <div className="field">
          <label>Version (pinned)</label>
          <select value={what.version || ''} onChange={(e) => setWhat((w) => ({ ...w, version: Number(e.target.value) }))} disabled={!item}>
            {item?.versions.slice().sort((a, b) => b.version - a.version).map((v) => <option key={v.version} value={v.version}>{v.label}</option>)}
          </select>
          <div className="hint">The schedule runs this version until you move it.</div>
        </div>
        {item && item.ops.length > 1 && (
          <div className="field">
            <label>Action</label>
            <select value={what.op ?? item.ops[0]} onChange={(e) => setWhat((w) => ({ ...w, op: e.target.value as Op }))}>
              {item.ops.map((o) => <option key={o} value={o}>{o[0].toUpperCase() + o.slice(1)}</option>)}
            </select>
          </div>
        )}
      </div>
      {preview && <p className="small muted" style={{ marginTop: -4 }}>{preview.work.summary}</p>}
      {params.length > 0 && (
        <div className="form-grid">
          {params.map((p) => (
            <div className="field" key={p.name}>
              <label>{p.name}{p.required ? '' : ' (optional)'}{p.secret ? ' · secret' : ''}</label>
              {p.secret ? (
                <input type="password" autoComplete="new-password" value={secrets[p.name] ?? ''} onChange={(e) => setSecrets((x) => ({ ...x, [p.name]: e.target.value }))}
                  placeholder={schedule?.secretsSet.includes(p.name) ? 'set (leave empty to keep)' : p.hasDefault ? 'the script\'s default' : ''} />
              ) : (
                <input value={what.params?.[p.name] ?? ''} onChange={(e) => setParam(p.name, e.target.value)} placeholder={p.default ?? ''} />
              )}
              <div className="hint">{p.description}{p.secret ? ' Sealed at rest, never shown again, hidden in logs and mail.' : ''}</div>
            </div>
          ))}
        </div>
      )}

      <h3 style={{ margin: '6px 0 8px' }}>On which machines</h3>
      <div className="row" style={{ marginBottom: 8 }}>
        {(['targets', 'ring', 'tag', 'zone', 'os'] as const).filter((k) => k !== 'zone' || zones.multi).map((k) => (
          <label key={k} className="check">
            <input type="radio" checked={targeting.kind === k} onChange={() => setTargeting(
              k === 'targets' ? { kind: k, ids: [] } : k === 'ring' ? { kind: k, ringId: rings.data?.rings[0]?.id ?? '' } : k === 'tag' ? { kind: k, tag: '' } : k === 'zone' ? { kind: k, zoneId: zones.defaultId ?? '' } : { kind: k, os: 'linux' },
            )} /> {({ targets: 'Machines', ring: 'A ring', tag: 'A tag', zone: 'A zone', os: 'An OS type' } as const)[k]}
          </label>
        ))}
      </div>
      {targeting.kind === 'targets' && (
        <div className="row small" style={{ marginBottom: 10 }}>
          {allTargets.map((t) => (
            <label key={t.id} className="check">
              <input type="checkbox" checked={targeting.ids.includes(t.id)} onChange={() => setTargeting({ kind: 'targets', ids: targeting.ids.includes(t.id) ? targeting.ids.filter((x) => x !== t.id) : [...targeting.ids, t.id] })} />
              {t.name} <span className="faint">{t.kind}</span>
            </label>
          ))}
          {!allTargets.length && <span className="muted">No Linux or Windows machines yet: add one under Machines first.</span>}
        </div>
      )}
      {targeting.kind === 'ring' && (
        <div className="field"><select value={targeting.ringId} onChange={(e) => setTargeting({ kind: 'ring', ringId: e.target.value })}>{rings.data?.rings.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
      )}
      {targeting.kind === 'tag' && (
        <div className="field"><input value={targeting.tag} onChange={(e) => setTargeting({ kind: 'tag', tag: e.target.value })} placeholder="web" /><div className="hint">Your tags on targets (Targets, Edit), and the Proxmox tags of linked guests.</div></div>
      )}
      {targeting.kind === 'zone' && (
        <div className="field"><select value={targeting.zoneId} onChange={(e) => setTargeting({ kind: 'zone', zoneId: e.target.value })}>{zones.zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</select></div>
      )}
      {targeting.kind === 'os' && (
        <div className="row" style={{ marginBottom: 10 }}>
          <label className="check"><input type="radio" checked={targeting.os === 'linux'} onChange={() => setTargeting({ kind: 'os', os: 'linux' })} /> Every Linux target</label>
          <label className="check"><input type="radio" checked={targeting.os === 'windows'} onChange={() => setTargeting({ kind: 'os', os: 'windows' })} /> Every Windows target</label>
        </div>
      )}
      <MachinePreview preview={complete ? preview : null} error={complete ? previewError : null} group={targeting.kind !== 'targets'} whatReady={whatReady} targetsReady={targetsReady} />

      <h3 style={{ margin: '6px 0 8px' }}>When</h3>
      <TimingFields timing={timing} onChange={setTiming} />
      {preview?.timingProblem ? <div className="alert bad small">{preview.timingProblem}</div>
        : preview && preview.nextRunsLocal.length > 0 ? <p className="small muted">Next: {preview.nextRunsLocal.join(' · ')} ({preview.timeZone})</p>
        : preview && timing.kind === 'manual' ? <p className="small muted">Runs only when you click Run now.</p> : null}

      <h3 style={{ margin: '6px 0 8px' }}>Safety</h3>
      <label className="check"><input type="checkbox" checked={safetyNet} onChange={(e) => setSafetyNet(e.target.checked)} /> Safety net: a snapshot (or a verified backup) first, a health check after, and a rollback if it fails</label>
      {!safetyNet && <div className="alert warn small" style={{ marginTop: 6 }}>Off means no snapshot is taken, and nothing is rolled back when the script or install fails or breaks the machine. Only switch it off for something you can undo by hand.</div>}
      <label className="check" style={{ marginTop: 6 }}><input type="checkbox" checked={allowWithoutSnapshot} onChange={(e) => setAllow(e.target.checked)} /> Machines with no snapshot path (not linked to a Proxmox guest) run without asking</label>
      <div className="hint small faint" style={{ marginLeft: 24 }}>Unticked, their real runs wait for your approval each time.</div>
      <div className="field" style={{ marginTop: 10 }}>
        <label>If the app was not running at a run time</label>
        <div className="row">
          <label className="check"><input type="radio" checked={missedPolicy === 'skip'} onChange={() => setMissed('skip')} /> Skip it and tell me (default)</label>
          <label className="check"><input type="radio" checked={missedPolicy === 'run_once'} onChange={() => setMissed('run_once')} /> Run once when the app is back</label>
        </div>
        <div className="hint">Never a backlog: several missed runs are at most one run.</div>
      </div>
    </Modal>
  );
}

function MachinePreview({ preview, error, group, whatReady, targetsReady }: { preview: Preview | null; error: string | null; group: boolean; whatReady: boolean; targetsReady: boolean }) {
  if (!whatReady) return <p className="small faint">Choose what runs to see the machines.</p>;
  if (!targetsReady) return <p className="small faint">Pick at least one machine, or a ring, tag, zone or OS type.</p>;
  if (error) return <div className="alert bad small">{error}</div>;
  if (!preview) return <p className="small faint">Working out the machines…</p>;
  const { included, left } = preview.resolution;
  return (
    <div className="card pad section small" aria-label="Machines this schedule means right now">
      <strong>{included.length === 1 ? 'This machine, right now:' : included.length ? `These ${included.length} machines, right now:` : 'No machine matches right now.'}</strong>
      {included.length > 0 && <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{included.map((t) => <li key={t.id}>{t.name} <span className="muted">({t.kind}{group ? `, ${t.via}` : ''})</span></li>)}</ul>}
      {left.length > 0 && <><div className="muted" style={{ marginTop: 6 }}>Left out:</div><ul style={{ margin: '2px 0 0', paddingLeft: 18 }} className="muted">{left.map((t) => <li key={t.id}>{t.name}: {t.reason}</li>)}</ul></>}
      {group && <div className="faint" style={{ marginTop: 6 }}>The rule is applied again at every run. A machine that matches later and is not in this list waits for your approval instead of running.</div>}
    </div>
  );
}

function TimingFields({ timing, onChange }: { timing: Timing; onChange: (t: Timing) => void }) {
  const kinds: Array<[Timing['kind'], string]> = [['manual', 'Run now only'], ['once', 'Once'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['cron', 'Cron'], ['window', 'Next maintenance window']];
  return (
    <>
      <div className="row" style={{ marginBottom: 8 }}>
        {kinds.map(([k, label]) => (
          <label key={k} className="check"><input type="radio" checked={timing.kind === k} onChange={() => onChange(defaultTiming(k))} /> {label}</label>
        ))}
      </div>
      <div className="form-grid">
        {timing.kind === 'once' && <div className="field"><label>Date and time</label><input type="datetime-local" value={timing.at} onChange={(e) => onChange({ kind: 'once', at: e.target.value })} /></div>}
        {(timing.kind === 'daily' || timing.kind === 'weekly' || timing.kind === 'monthly') && (
          <div className="field"><label>At</label><input type="time" value={timing.time} onChange={(e) => onChange({ ...timing, time: e.target.value })} /></div>
        )}
        {timing.kind === 'monthly' && (
          <div className="field">
            <label>Day of the month</label>
            <select value={String(timing.day)} onChange={(e) => onChange({ ...timing, day: e.target.value === 'last' ? 'last' : Number(e.target.value) })}>
              {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
              <option value="last">Last day</option>
            </select>
          </div>
        )}
        {timing.kind === 'cron' && (
          <div className="field"><label>Cron expression</label><input value={timing.expr} onChange={(e) => onChange({ kind: 'cron', expr: e.target.value })} className="mono" /><div className="hint">minute hour day-of-month month day-of-week, e.g. 30 2 * * 1-5</div></div>
        )}
      </div>
      {timing.kind === 'weekly' && (
        <div className="row" style={{ marginBottom: 10 }}>
          {DAYS.map((d, i) => (
            <label key={d} className="check"><input type="checkbox" checked={timing.days.includes(i)} onChange={() => onChange({ ...timing, days: timing.days.includes(i) ? timing.days.filter((x) => x !== i) : [...timing.days, i].sort() })} /> {d}</label>
          ))}
        </div>
      )}
      {timing.kind === 'window' && <p className="small muted">Each machine runs once, in the next maintenance window of its ring. Machines without a ring do not run.</p>}
    </>
  );
}
