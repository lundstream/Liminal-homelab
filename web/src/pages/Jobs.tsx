import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, ErrorNote, Modal, TimeAgo, copyText, formatDate } from '../components/ui';
import { Link, navigate } from '../router';
import { useZones } from '../zones';
import type { PageProps } from '../components/Shell';

export interface JobListRow {
  id: string;
  type: string;
  status: string;
  dryRun: boolean;
  targetId: string;
  targetName: string | null;
  subject: string;
  zoneId: string;
  executor: string;
  trigger: string;
  summary: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  runAfter: string | null;
}

const STATUS: Record<string, { kind: string; label: string }> = {
  queued: { kind: 'info', label: 'queued' },
  awaiting_approval: { kind: 'warn', label: 'needs approval' },
  running: { kind: 'accent', label: 'running' },
  waiting: { kind: 'accent', label: 'waiting' },
  succeeded: { kind: 'ok', label: 'succeeded' },
  failed: { kind: 'bad', label: 'failed' },
  rolled_back: { kind: 'bad', label: 'rolled back' },
  stopped: { kind: 'warn', label: 'stopped' },
  cancelled: { kind: '', label: 'cancelled' },
};

export function JobStatus({ status }: { status: string }) {
  const s = STATUS[status] ?? { kind: '', label: status };
  return <Badge kind={s.kind}>{s.label}</Badge>;
}

const TYPE_LABEL: Record<string, string> = { patch: 'Patch', container_update: 'Container update', windows_helper: 'Windows helper install', host_patch: 'Host patch', script: 'Script', install: 'Install' };

export function JobsPage(_props: PageProps) {
  const [filter, setFilter] = useState<'all' | 'active' | 'finished'>('all');
  const list = useApi<{ jobs: JobListRow[] }>(`/api/v1/jobs?status=${filter}`, { refreshMs: 10_000 });
  const zones = useZones();
  return (
    <>
      <h1>Jobs</h1>
      <div className="tabs">
        {(['all', 'active', 'finished'] as const).map((f) => (
          <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>{f[0].toUpperCase() + f.slice(1)}</button>
        ))}
      </div>
      <ErrorNote error={list.error} />
      <div className="card table-wrap">
        <table>
          <thead>
            <tr><th>Target</th><th>Job</th><th>Status</th><th>Summary</th>{zones.multi && <th>Zone</th>}<th>Started</th><th>Trigger</th></tr>
          </thead>
          <tbody>
            {list.data?.jobs.map((j) => (
              <tr key={j.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/jobs/${j.id}`)}>
                <td style={{ fontWeight: 550 }}>{j.targetName}{j.subject ? <span className="muted"> / {j.subject}</span> : null}</td>
                <td className="nowrap">{TYPE_LABEL[j.type] ?? j.type}{j.dryRun && <> <Badge>dry run</Badge></>}</td>
                <td><JobStatus status={j.status} /></td>
                <td className="small">{j.summary ?? (j.runAfter && j.status === 'queued' ? `runs ${formatDate(j.runAfter)}` : '')}</td>
                {zones.multi && <td className="small">{zones.name(j.zoneId)} ({j.executor})</td>}
                <td className="nowrap"><TimeAgo value={j.startedAt ?? j.createdAt} /></td>
                <td className="small muted">{j.trigger}</td>
              </tr>
            ))}
            {list.data && !list.data.jobs.length && <tr><td colSpan={7} className="empty">No jobs yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="small faint" style={{ marginTop: 10 }}>
        Patch jobs, container updates and Windows helper installs. Scheduled jobs (scripts and software installation on a schedule) and
        Proxmox host patching are not in this version.
      </p>
    </>
  );
}

interface JobDetail {
  job: JobListRow & { plan: Record<string, unknown> | null; error: string | null; approvedAt: string | null; targetKind: string | null; notAfter: string | null };
  steps: Array<{ id: string; seq: number; key: string; title: string; status: string; attempt: number; startedAt: string | null; finishedAt: string | null; error: string | null; output: Record<string, unknown> | null; executor: string | null; zoneId: string | null }>;
  logs: Array<{ id: number; seq: number | null; ts: string; level: string; message: string }>;
}

const STEP_ICON: Record<string, string> = { succeeded: '✓', failed: '✕', skipped: '–', running: '…', pending: '·' };


/** One click copies the whole job as text (secrets redacted by the server, item 18d). */
function CopyLogButton({ jobId }: { jobId: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'copied' | 'error'>('idle');
  const [fallback, setFallback] = useState<string | null>(null);
  const copy = async () => {
    setState('busy');
    try {
      const text = await api.text(`/api/v1/jobs/${jobId}/log.txt`);
      if (await copyText(text)) {
        setState('copied');
        setTimeout(() => setState('idle'), 2500);
      } else {
        setFallback(text);
        setState('idle');
      }
    } catch {
      setState('error');
    }
  };
  return (
    <>
      <button onClick={copy} disabled={state === 'busy'} title="The whole job: steps, errors and log, with secrets left out">
        {state === 'copied' ? 'Copied' : state === 'error' ? 'Copy failed, try again' : 'Copy log as text'}
      </button>
      <a className="small" href={`/api/v1/jobs/${jobId}/log.txt`} download={`job-${jobId}.txt`}>Download</a>
      {fallback !== null && (
        <Modal title="Job log as text" onClose={() => setFallback(null)} wide footer={<button className="primary" onClick={() => setFallback(null)}>Close</button>}>
          <p className="small muted">This browser did not allow copying here. Select the text below and copy it (Ctrl+A, Ctrl+C).</p>
          <textarea readOnly value={fallback} rows={20} style={{ width: '100%', fontFamily: 'var(--mono)' }} onFocus={(e) => e.currentTarget.select()} autoFocus />
        </Modal>
      )}
    </>
  );
}

export function JobDetailPage({ params }: PageProps) {
  const active = useRef(true);
  const detail = useApi<JobDetail>(`/api/v1/jobs/${params.id}`, { refreshMs: 4000 });
  const act = useAction();
  const zones = useZones();
  const j = detail.data?.job;
  useEffect(() => {
    active.current = !!j && ['queued', 'running', 'waiting', 'awaiting_approval'].includes(j.status);
  }, [j]);
  if (!detail.data) return <ErrorNote error={detail.error} />;
  const { steps, logs } = detail.data;
  const plan = j!.plan as Record<string, unknown> | null;

  return (
    <>
      <div className="row between">
        <h1>
          {TYPE_LABEL[j!.type] ?? j!.type}: {j!.subject ? `${j!.subject} on ` : ''}{j!.targetName}{j!.dryRun ? ' (dry run)' : ''}
        </h1>
        <div className="row">
          {j!.status === 'awaiting_approval' && (
            <>
              <button className="primary" disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/jobs/${j!.id}/approve`, { runNow: false })).then(detail.reload)}>Approve for next window</button>
              <button disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/jobs/${j!.id}/approve`, { runNow: true })).then(detail.reload)}>Approve and run now</button>
            </>
          )}
          {(j!.status === 'queued' || j!.status === 'awaiting_approval') && (
            <button className="danger" disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/jobs/${j!.id}/cancel`)).then(detail.reload)}>Cancel</button>
          )}
          <CopyLogButton jobId={j!.id} />
          <Link to="/jobs" className="small">All jobs</Link>
        </div>
      </div>
      <ErrorNote error={act.error} />
      <div className="card pad section">
        <div className="row" style={{ gap: 18 }}>
          <JobStatus status={j!.status} />
          <span>{j!.summary ?? ''}</span>
        </div>
        <dl className="kv" style={{ marginTop: 10 }}>
          <dt>Created</dt><dd>{formatDate(j!.createdAt)} ({j!.trigger})</dd>
          {j!.runAfter && j!.status === 'queued' && (<><dt>Runs</dt><dd>{formatDate(j!.runAfter)}{j!.notAfter ? `, until ${formatDate(j!.notAfter)}` : ''}</dd></>)}
          {j!.finishedAt && (<><dt>Finished</dt><dd>{formatDate(j!.finishedAt)}</dd></>)}
          {zones.multi && (<><dt>Zone</dt><dd>{zones.name(j!.zoneId)}, executor {j!.executor}</dd></>)}
        </dl>
      </div>

      {plan && ['volumes', 'safetyNet', 'apply', 'reboot', 'health', 'onFailure', 'updates'].some((k) => plan[k]) && (
        <div className="card pad section">
          <h2 style={{ marginTop: 0 }}>Plan</h2>
          {plan.volumes ? <div className="alert warn">{String(plan.volumes)}.</div> : null}
          <dl className="kv">
            {plan.safetyNet ? (<><dt>Safety net</dt><dd>{String(plan.safetyNet)}</dd></>) : null}
            {plan.apply ? (<><dt>Apply</dt><dd>{String(plan.apply)}</dd></>) : null}
            {plan.reboot ? (<><dt>Reboot</dt><dd>{String(plan.reboot)}</dd></>) : null}
            {plan.health ? (<><dt>Health check</dt><dd>{(plan.health as string[]).join(', ')}</dd></>) : null}
            {plan.onFailure ? (<><dt>On failure</dt><dd>{String(plan.onFailure)}</dd></>) : null}
          </dl>
          {Array.isArray(plan.updates) && plan.updates.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary className="small">{(plan.updates as unknown[]).length} update(s)</summary>
              <ul className="small mono">
                {(plan.updates as Array<{ name: string; from: string | null; to: string | null; security: boolean }>).map((u) => (
                  <li key={u.name}>{u.name} {u.from ?? ''} → {u.to ?? ''}{u.security ? ' (security)' : ''}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      <div className="grid2">
        <div className="card">
          <ul className="steps">
            {steps.map((s) => (
              <li key={s.id}>
                <div className="row between">
                  <span>
                    <span className="mono" style={{ display: 'inline-block', width: 16, color: s.status === 'failed' ? 'var(--bad)' : s.status === 'succeeded' ? 'var(--ok)' : 'var(--muted)' }}>{STEP_ICON[s.status] ?? '·'}</span>{' '}
                    <strong>{s.title}</strong>
                  </span>
                  <span className="small muted">{s.status}{s.attempt > 1 ? ` (attempt ${s.attempt})` : ''}</span>
                </div>
                {s.error && <div className="small" style={{ color: 'var(--bad)', marginTop: 4, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 240, overflow: 'auto' }}>{s.error}</div>}
                {s.status === 'skipped' && s.output?.reason ? <div className="small faint">{String(s.output.reason)}</div> : null}
              </li>
            ))}
          </ul>
        </div>
        <div className="card pad">
          <h3 style={{ marginTop: 0 }}>Log</h3>
          <pre className="log" style={{ maxHeight: 520 }}>
            {logs.map((l) => `${new Date(l.ts).toLocaleTimeString()}  ${l.level === 'info' ? '' : l.level.toUpperCase() + ' '}${l.message}`).join('\n') || 'No output yet.'}
          </pre>
        </div>
      </div>
    </>
  );
}
