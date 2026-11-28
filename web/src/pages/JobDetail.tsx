// One job, followed live (item 21): steps and log update without a reload, the
// active step is marked with its elapsed time, the safety net has its own line near
// the top, and a rollback reads as one story with a plain header. Polling only (no
// new dependency): every 1.5 s while the job is active and the tab is visible, with
// only the new log lines fetched each time.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useAction } from '../hooks';
import { Badge, ErrorNote, Modal, copyText, formatDate } from '../components/ui';
import { Link } from '../router';
import { useZones } from '../zones';
import type { PageProps } from '../components/Shell';
import { JobStatus, TYPE_LABEL, type JobListRow } from './Jobs';

interface StepRow {
  id: string; seq: number; key: string; title: string; status: string; attempt: number;
  startedAt: string | null; finishedAt: string | null; error: string | null; output: Record<string, unknown> | null;
  executor: string | null; zoneId: string | null;
}
interface LogRow { id: number; seq: number | null; ts: string; level: string; message: string }
interface SafetyNetInfo {
  kind: 'snapshot' | 'backup' | 'image'; name: string; where: string; takenAt: string | null;
  keptUntil: string | null; deletedAt: string | null; deleteError: string | null; hostSnapshot: string | null;
}
interface Outcome { kind: string; cause: 'health' | 'apply' | 'reboot' | null; failedChecks: string[] }
interface JobDetail {
  job: JobListRow & {
    plan: Record<string, unknown> | null; error: string | null; approvedAt: string | null; targetKind: string | null; notAfter: string | null;
    params: Record<string, unknown>; scheduleId: string | null;
  };
  steps: StepRow[];
  logs: LogRow[];
  safetyNet: SafetyNetInfo | null;
  outcome: Outcome;
  serverTime: string;
}

const LIVE = ['queued', 'running', 'waiting', 'awaiting_approval'];

/** Scripts (core) and the software module's install jobs run the action chain (item 16). */
export function isActionJob(type: string): boolean {
  return type === 'script' || type.startsWith('software.');
}

/** Loads the job, then follows it while it is active: new log lines only, steps and status each time. */
function useJobLive(id: string) {
  const [data, setData] = useState<JobDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const offset = useRef(0);
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let lastLog = 0;
    const load = async () => {
      const incremental = lastLog > 0;
      try {
        const d = await api.get<JobDetail>(`/api/v1/jobs/${id}${incremental ? `?afterLogId=${lastLog}` : ''}`);
        if (stopped) return;
        offset.current = new Date(d.serverTime).getTime() - Date.now();
        if (d.logs.length) lastLog = d.logs[d.logs.length - 1].id;
        setData((prev) => ({ ...d, logs: incremental && prev ? [...prev.logs, ...d.logs] : d.logs }));
        setError(null);
        if (LIVE.includes(d.job.status)) timer = window.setTimeout(load, document.visibilityState === 'visible' ? 1500 : 10_000);
      } catch (e) {
        if (stopped) return;
        setError((e as Error).message);
        timer = window.setTimeout(load, 5000);
      }
    };
    void load();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [id, reloads]);
  return { data, error, offset, reload: () => setReloads((n) => n + 1) };
}

/** The server's "now", ticking every second while `live`. */
function useServerNow(offset: { current: number }, live: boolean): number {
  const [now, setNow] = useState(() => Date.now() + offset.current);
  useEffect(() => {
    setNow(Date.now() + offset.current);
    if (!live) return;
    const t = window.setInterval(() => setNow(Date.now() + offset.current), 1000);
    return () => window.clearInterval(t);
  }, [live, offset]);
  return now;
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** The time to the second, with the date only when it was not today. */
const at = (iso: string) => (new Date(iso).toDateString() === new Date().toDateString() ? clock(iso) : `${formatDate(iso)} (${clock(iso)})`);

/** The steps that tell a rollback: what went wrong, the rollback, the check after it. */
function storyKeys(outcome: Outcome, steps: StepRow[]): Record<string, string> {
  const rb = steps.find((s) => s.key === 'rollback');
  const started = rb && rb.status !== 'pending' && rb.status !== 'skipped';
  if (!started && !outcome.kind.startsWith('rolled_back')) return {};
  const cause = outcome.cause ?? (steps.find((s) => s.key === 'apply')?.status === 'failed' ? 'apply' : steps.find((s) => s.key === 'reboot')?.status === 'failed' ? 'reboot' : 'health');
  return { [cause]: 'What went wrong', rollback: 'What the app did', recheck: 'Checked again' };
}

function Headline({ d, now }: { d: JobDetail; now: number }) {
  const { job, outcome, steps, safetyNet } = d;
  const target = job.subject ? `${job.subject} on ${job.targetName}` : String(job.targetName);
  const container = job.type === 'container_update';
  // Scripts and software installs (item 16) tell the same story with their own words.
  const action = isActionJob(job.type);
  const active = steps.find((s) => s.status === 'running');
  const net = safetyNet ? `${safetyNet.kind === 'image' ? 'its recorded image and configuration' : `${safetyNet.kind} ${safetyNet.name}`}${safetyNet.takenAt ? `, taken at ${clock(safetyNet.takenAt)}` : ''}` : 'the safety net';
  const waitLine = active ? [...d.logs].reverse().find((l) => l.seq === active.seq && l.message.startsWith('Waiting: '))?.message.slice(9) : null;
  const changedNothing = ['apply', 'reboot'].every((k) => ['pending', 'skipped', undefined].includes(steps.find((s) => s.key === k)?.status));
  let cls = 'empty';
  let title = '';
  let text: string | null = null;
  switch (outcome.kind) {
    case 'running':
      cls = 'attention';
      title = active ? `Running: ${active.title}` : 'Running';
      break;
    case 'waiting':
      cls = 'attention';
      title = `Waiting${active ? ` in ${active.title}` : ''}`;
      text = `${waitLine ? `${waitLine[0].toUpperCase()}${waitLine.slice(1)}. ` : ''}${job.runAfter ? `Next look in ${duration(new Date(job.runAfter).getTime() - now)}.` : ''}`;
      break;
    case 'queued':
      title = job.runAfter && new Date(job.runAfter).getTime() > now ? `Queued: starts ${formatDate(job.runAfter)}` : 'Queued: starts within a few seconds';
      break;
    case 'approval':
      cls = 'attention';
      title = 'Waiting for your approval';
      text = job.params?.approvalReason
        ? `It waits because ${String(job.params.approvalReason)}. Nothing runs until you approve it; approving runs it${action && !job.dryRun ? ' without a snapshot if it has no snapshot path' : ''}.`
        : 'Nothing runs until you approve it, for the next maintenance window or now.';
      break;
    case 'dry_run':
      cls = '';
      title = 'Dry run finished: nothing was changed';
      text = 'The checks passed. The plan below is what a real job would do.';
      break;
    case 'succeeded':
    case 'nothing':
      cls = '';
      title = job.summary ?? 'Succeeded';
      text = outcome.kind === 'nothing'
        ? /held back/.test(job.summary ?? '') ? 'A version that was rolled back is never tried again on its own. To try it again: the machine\'s pending updates (on its page, or its update count on the Overview), Offer again.' : 'Nothing needed to change.'
        : `${target} is healthy after ${action ? 'it ran' : 'the update'}.${safetyNet?.kind === 'snapshot' && !safetyNet.deletedAt && safetyNet.keptUntil ? ` The safety net is kept until ${formatDate(safetyNet.keptUntil)}, then deleted.` : ''}`;
      break;
    case 'rolled_back':
      // Handled: amber, not the red of a machine that still needs the owner.
      cls = 'attention';
      title = `Rolled back: ${target} is back in its earlier state and healthy`;
      text = `${outcome.cause === 'apply' ? (action ? 'It did not finish as expected' : 'Installing the updates failed') : outcome.cause === 'reboot' ? 'The machine did not come back from its reboot' : `After ${action ? 'it ran' : 'the update'} the health check failed`}${outcome.failedChecks.length ? ` (${outcome.failedChecks.join('; ')})` : ''}. ` +
        `The app ${container ? `restored ${net}` : `rolled ${job.targetName} back to ${net}, started it`} and checked it again: it is healthy. ` +
        `${container ? 'The image it tried is held back and not tried again on its own; a newer image is offered as usual. Data inside volumes is not undone.' : action ? 'The schedule runs it again at its next run; fix the cause first, or pause the schedule.' : 'The versions it tried are held back and not tried again on their own (the app does not know which of them made the check fail); newer ones are offered as usual.'}`;
      break;
    case 'rolled_back_unhealthy':
      cls = 'critical';
      title = `Rolled back, but ${target} is still not healthy: look at it now`;
      text = `The app ${container ? `restored ${net}` : `rolled it back to ${net}`}, but the health check after that still fails. The step below says which check.`;
      break;
    case 'stopped':
      cls = 'critical';
      title = `Stopped${changedNothing ? ' before changing anything' : ''}`;
      text = job.summary;
      break;
    case 'failed':
      cls = 'critical';
      title = 'Failed';
      text = `${job.summary ?? ''}${changedNothing ? ' Nothing was changed on the target.' : ''}`;
      break;
    case 'cancelled':
      title = 'Cancelled';
      text = job.summary;
      break;
  }
  return (
    <div className={`status ${cls}`} style={{ margin: 0, padding: 0, border: 0 }}>
      <div className="status-head">
        <span className="status-dot" aria-hidden="true" />
        <h2 className="status-verdict job-verdict" role="status" aria-live="polite">{title}</h2>
      </div>
      {text && <p className="job-explain">{text}</p>}
    </div>
  );
}

function SafetyNetLine({ d }: { d: JobDetail }) {
  const { safetyNet: n, job, steps } = d;
  if (job.dryRun || !(['patch', 'container_update'].includes(job.type) || isActionJob(job.type))) return null;
  const step = steps.find((s) => s.key === 'safety_net');
  if (!n) {
    const off = isActionJob(job.type) && job.params?.safetyNet === false;
    const why = off ? 'switched off for this schedule: no snapshot, nothing is rolled back'
      : step?.status === 'skipped' ? (isActionJob(job.type) ? 'none: nothing to do, or no snapshot path (see the plan)' : 'not needed (nothing to install)')
      : step?.status === 'failed' ? 'could not be taken, so nothing was changed' : 'not taken yet: it is taken before anything changes';
    return <div className="safety-line"><span className="safety-label">Safety net</span><span className="muted">{why}</span></div>;
  }
  const what = n.kind === 'snapshot' ? `Proxmox snapshot ${n.name} of ${n.where}` : n.kind === 'backup' ? `Backup ${n.name} of ${n.where}` : `Recorded configuration and image ${n.name} of ${n.where}`;
  return (
    <div className="safety-line">
      <span className="safety-label">Safety net</span>
      <span><strong className="mono">{what}</strong>{n.takenAt ? <>, taken {at(n.takenAt)}</> : null}</span>
      <span className="small muted">
        {n.deletedAt ? `deleted ${formatDate(n.deletedAt)} after its retention`
          : n.keptUntil ? `kept until ${formatDate(n.keptUntil)}`
          : n.kind !== 'image' ? 'kept by the storage\'s own retention'
          : job.status === 'rolled_back' ? 'used to put the container back'
          : job.status === 'succeeded' ? 'the old container was removed once the new one was healthy'
          : 'the old container is kept until the new one is healthy'}
        {n.hostSnapshot ? `; also host snapshot ${n.hostSnapshot}` : ''}
      </span>
      {n.deleteError && (
        <div className="alert warn safety-delete" role="note">
          <strong>Could not be deleted after its retention.</strong> {n.deleteError.split('\n')[0]}
          <div className="small">
            The app tries again every 15 minutes. If the cause stays (a lock, a missing privilege, a snapshot Proxmox will not
            remove), delete it in Proxmox yourself: the VM or container, <em>Snapshots</em>,{' '}
            <span className="mono">{n.kind === 'image' ? (n.hostSnapshot ?? '').split(' ')[0] : n.name}</span>, <em>Remove</em>.
            The app then counts it as deleted.
          </div>
        </div>
      )}
    </div>
  );
}

const STATE_LABEL: Record<string, string> = { succeeded: 'done', failed: 'failed', skipped: 'skipped', running: 'running', pending: 'to do' };
const STEP_ICON: Record<string, string> = { succeeded: '✓', failed: '✕', skipped: '–', running: '▸', pending: '·' };

function Steps({ d, now }: { d: JobDetail; now: number }) {
  const story = storyKeys(d.outcome, d.steps);
  const waiting = d.job.status === 'waiting';
  return (
    <ol className="steps job-steps">
      {d.steps.map((s) => {
        const active = s.status === 'running';
        const took = s.startedAt ? (s.finishedAt ? new Date(s.finishedAt).getTime() : now) - new Date(s.startedAt).getTime() : null;
        const last = active ? [...d.logs].reverse().find((l) => l.seq === s.seq && !l.message.startsWith('Waiting: ')) : null;
        const caption = story[s.key];
        return (
          <li key={s.id} className={`step-${s.status}${active ? ' active' : ''}${caption ? ` story story-${s.key === 'rollback' ? 'act' : s.key === 'recheck' ? 'check' : 'cause'}` : ''}`} aria-current={active ? 'step' : undefined}>
            {caption && <div className="story-caption">{caption}</div>}
            <div className="step-head">
              <span className="step-mark" aria-hidden="true">{STEP_ICON[s.status] ?? '·'}</span>
              <strong className="step-title">{s.seq + 1}. {s.title}</strong>
              <span className="step-state">{active && waiting ? 'waiting' : STATE_LABEL[s.status] ?? s.status}{s.attempt > 1 ? `, attempt ${s.attempt}` : ''}</span>
              {took !== null && s.status !== 'skipped' && <span className="step-time" title={s.startedAt ? `started ${clock(s.startedAt)}` : undefined}>{duration(took)}</span>}
            </div>
            {active && last && <div className="step-now mono">{last.message.split('\n').filter((x) => x.trim()).pop()}</div>}
            {s.error && <div className="step-error">{s.error}</div>}
            {s.status === 'skipped' && s.output?.reason ? <div className="small faint">{String(s.output.reason)}</div> : null}
          </li>
        );
      })}
    </ol>
  );
}

/** The log, with a line between steps; it follows new lines unless the reader has scrolled up. */
function LogPane({ d }: { d: JobDetail }) {
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  const titles = new Map(d.steps.map((s) => [s.seq, `${s.seq + 1}. ${s.title}`]));
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [d.logs.length]);
  const out: string[] = [];
  let seq: number | null | undefined;
  for (const l of d.logs) {
    if (l.seq !== seq) {
      seq = l.seq;
      out.push(`── ${seq === null ? 'job' : titles.get(seq) ?? `step ${seq + 1}`} ──`);
    }
    out.push(`${clock(l.ts)}  ${l.level === 'info' ? '' : `${l.level.toUpperCase()} `}${l.message}`);
  }
  return (
    <pre
      className="log job-log"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {out.join('\n') || 'No output yet.'}
    </pre>
  );
}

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

interface ActionPlan {
  what?: string; runsAs?: string; parameters?: string[]; expectedExitCodes?: number[]; timeout?: string;
  detection?: string | null; script?: string; command?: string | null;
}

function Plan({ plan, open }: { plan: Record<string, unknown>; open: boolean }) {
  if (!['volumes', 'safetyNet', 'apply', 'reboot', 'health', 'onFailure', 'updates', 'action'].some((k) => plan[k])) return null;
  const a = plan.action as ActionPlan | undefined;
  return (
    <details className="card pad section job-plan" open={open}>
      <summary><strong>Plan</strong>{Array.isArray(plan.updates) ? <span className="muted small"> · {(plan.updates as unknown[]).length} update(s)</span> : null}{a?.what ? <span className="muted small"> · {a.what}</span> : null}</summary>
      {plan.volumes ? <div className="alert warn" style={{ marginTop: 10 }}>{String(plan.volumes)}.</div> : null}
      {plan.nothingToDo ? <div className="alert info small" style={{ marginTop: 10 }}>{String(plan.nothingToDo)}.</div> : null}
      {a && (
        <dl className="kv" style={{ marginTop: 10 }}>
          {a.runsAs ? (<><dt>Runs as</dt><dd>{a.runsAs}</dd></>) : null}
          {a.command ? (<><dt>Command</dt><dd className="mono small">{a.command}</dd></>) : null}
          {a.parameters?.length ? (<><dt>Parameters</dt><dd className="mono small">{a.parameters.join(' · ')}</dd></>) : null}
          {a.expectedExitCodes ? (<><dt>Expected exit</dt><dd>{a.expectedExitCodes.join(' or ')}</dd></>) : null}
          {a.timeout ? (<><dt>Time limit</dt><dd>{a.timeout}</dd></>) : null}
          {a.detection ? (<><dt>Detection</dt><dd>{a.detection}</dd></>) : null}
          {plan.state ? (<><dt>Now</dt><dd>{String(plan.state)}</dd></>) : null}
        </dl>
      )}
      {a?.script ? <pre className="log mono small" style={{ maxHeight: 280 }}>{a.script}</pre> : null}
      <dl className="kv" style={{ marginTop: 10 }}>
        {plan.safetyNet ? (<><dt>Safety net</dt><dd>{String(plan.safetyNet)}</dd></>) : null}
        {plan.apply ? (<><dt>Apply</dt><dd>{String(plan.apply)}</dd></>) : null}
        {plan.reboot ? (<><dt>Reboot</dt><dd>{String(plan.reboot)}</dd></>) : null}
        {plan.health ? (<><dt>Health check</dt><dd>{Array.isArray(plan.health) ? (plan.health as string[]).join(', ') : String(plan.health)}</dd></>) : null}
        {plan.onFailure ? (<><dt>On failure</dt><dd>{String(plan.onFailure)}</dd></>) : null}
      </dl>
      {Array.isArray(plan.updates) && plan.updates.length > 0 && (
        <ul className="small mono" style={{ marginBottom: 0 }}>
          {(plan.updates as Array<{ name: string; from: string | null; to: string | null; security: boolean }>).map((u) => (
            <li key={u.name}>{u.name} {u.from ?? ''} → {u.to ?? ''}{u.security ? ' (security)' : ''}</li>
          ))}
        </ul>
      )}
    </details>
  );
}

export function JobDetailPage({ params }: PageProps) {
  const live = useJobLive(params.id);
  const act = useAction();
  const zones = useZones();
  const d = live.data;
  const isLive = !!d && LIVE.includes(d.job.status);
  const now = useServerNow(live.offset, isLive);
  if (!d) return <ErrorNote error={live.error} />;
  const j = d.job;
  const total = j.startedAt ? (j.finishedAt ? new Date(j.finishedAt).getTime() : now) - new Date(j.startedAt).getTime() : null;
  const after = () => live.reload();

  return (
    <>
      <div className="row between">
        <h1>
          {TYPE_LABEL[j.type] ?? j.type}: {j.subject ? `${j.subject} on ` : ''}{j.targetId ? <Link to={`/machines/${j.targetId}`}>{j.targetName}</Link> : j.targetName}{j.dryRun ? ' (dry run)' : ''}
        </h1>
        <div className="row">
          {j.status === 'awaiting_approval' && (
            <>
              <button className="primary" disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/jobs/${j.id}/approve`, { runNow: false })).then(after)}>Approve for next window</button>
              <button disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/jobs/${j.id}/approve`, { runNow: true })).then(after)}>Approve and run now</button>
            </>
          )}
          {(j.status === 'queued' || j.status === 'awaiting_approval') && (
            <button className="danger" disabled={act.busy} onClick={() => act.run(() => api.post(`/api/v1/jobs/${j.id}/cancel`)).then(after)}>Cancel</button>
          )}
          <CopyLogButton jobId={j.id} />
          {j.scheduleId && <Link to={`/schedules/${j.scheduleId}`} className="small">Its schedule</Link>}
          <Link to="/jobs" className="small">All jobs</Link>
        </div>
      </div>
      <ErrorNote error={act.error} />
      {live.error && d && <div className="alert warn small">Lost contact with the server ({live.error}); trying again.</div>}

      <div className={`card pad section job-head`}>
        <Headline d={d} now={now} />
        <div className="job-facts small">
          <JobStatus status={j.status} />
          {isLive && <Badge kind="accent">live</Badge>}
          {total !== null && <span>{j.finishedAt ? 'took' : 'running for'} <strong>{duration(total)}</strong></span>}
          <span className="muted">created {formatDate(j.createdAt)} ({j.trigger})</span>
          {j.finishedAt && <span className="muted">finished {formatDate(j.finishedAt)}</span>}
          {j.runAfter && j.status === 'queued' && <span className="muted">runs {formatDate(j.runAfter)}{j.notAfter ? `, until ${formatDate(j.notAfter)}` : ''}</span>}
          {zones.multi && <span className="muted">zone {zones.name(j.zoneId)}, executor {j.executor}</span>}
        </div>
        <SafetyNetLine d={d} />
      </div>

      <div className="grid2 job-run">
        <div className="card"><Steps d={d} now={now} /></div>
        <div className="card pad">
          <h3 style={{ marginTop: 0 }}>Log{isLive ? <span className="muted small" style={{ textTransform: 'none', letterSpacing: 0 }}> · updating</span> : null}</h3>
          <LogPane d={d} />
        </div>
      </div>

      {j.plan && <Plan plan={j.plan} open={j.dryRun} />}
    </>
  );
}
