// Item 53: one page per machine with everything the app knows about it (GET /api/v1/machines/:id), and the
// actions that are on its row under Machines. Every part says where it comes from and what to do when it is
// empty; a part the server could not read says so and the rest still shows.
import { useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../hooks';
import { Link } from '../router';
import { Badge, ErrorNote, StatusBadge, TimeAgo, formatDate } from '../components/ui';
import { KIND_LABEL, type Credential, type StateSummary, type Target } from '../types';
import { LastJob, ReasonText, STATE_BADGE, lastJobReasons, nowReasons, type MachineRow, type StatusReason } from './Status';
import type { PageProps } from '../components/Shell';
import { HealthChecksDialog, HelperDialog, PatchDialog, PreflightDialog } from '../components/TargetActions';
import { TargetForm, TestDialog } from './Targets';
import { UpdatesPanel } from '../components/TargetState';
import { useZones } from '../zones';

interface Part<T> { data: T | null; error: string | null }
interface PolicyView {
  ring: { id: string; name: string; mode: string; delayDays: number; deadlineDays: number; fastKev: boolean; window: { days: number[]; start: string; durationMinutes: number } } | null;
  excluded: boolean; excludeReason: string | null; status: string; due: number; waiting: number; held: number;
  nextDueAt: string | null; deadline: string | null; nextWindowStart: string | null; inWindow: boolean; approvalRequired: boolean;
}
interface TimelineEntry { at: string; kind: 'job' | 'event' | 'outside'; tone: string; title: string; text: string | null; jobId: string | null }
interface CertView { key: string; name: string; sourceLabel: string; daysLeft: number | null; stage: string; error: string | null; cert: { notAfter: string; issuer: string } | null; checkedAt: string | null }
interface GuestBackup { last: string | null; ageDays: number | null; verified: 'ok' | 'failed' | null; store: string | null; count: number; lacking: boolean; unclear: string | null }
interface MachineData {
  target: Target;
  guest: { vmid: number | null; node: string | null; type: string; hypervisor: string | null; status: string | null; vanished: boolean } | null;
  status: Part<{ row: MachineRow | null; containers: MachineRow[] }>;
  policy: Part<PolicyView | null>;
  safetyNet: Part<{ text: string; kind: string; detail: string | null }>;
  checks: Part<Array<{ id: string; kind: string; subject: string; config: Record<string, unknown> }>>;
  backup: Part<{ configured: boolean; guest: GuestBackup | null }>;
  certificates: Part<CertView[]>;
  installed: Part<{ source: string | null; count: number; collectedAt: string | null; error: string | null; outsideWeek: number; none: string | null; truncated: boolean } | null>;
  schedules: Part<Array<{ id: string; name: string; what: string; timing: string; nextRunAt: string | null; enabled: boolean; lastRun: string | null }>>;
  timeline: Part<TimelineEntry[]>;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const STATUS_WORDS: Record<string, string> = {
  no_ring: 'Not in a ring: it is never patched on its own',
  excluded: 'Excluded from automatic patching',
  up_to_date: 'Nothing pending',
  waiting: 'Updates are waiting for the ring\'s waiting days',
  due: 'Updates are due: they run in the next window',
  overdue: 'Past the deadline: they run in the next window',
  held: 'Only versions held back after a rollback are pending',
};
const JOB_TONE: Record<string, string> = { succeeded: 'ok', failed: 'bad', rolled_back: 'warn', stopped: 'bad', cancelled: '', running: 'info', queued: 'info', waiting: 'info', awaiting_approval: 'warn' };

function Section({ id, title, children, aside }: { id: string; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="card pad machine-part" id={id} aria-labelledby={`${id}-h`}>
      <div className="row between"><h2 id={`${id}-h`} style={{ marginTop: 0 }}>{title}</h2>{aside}</div>
      {children}
    </section>
  );
}
const PartError = ({ part }: { part: Part<unknown> }) => (part.error ? <div className="alert bad small">This part could not be read: {part.error}</div> : null);

function Reason({ r }: { r: StatusReason }) {
  return (
    <li>
      <Badge kind={STATE_BADGE[r.state]}>{r.label}</Badge>{' '}
      <ReasonText r={r} />
      {r.jobId && <> · <Link to={`/jobs/${r.jobId}`} className="small">the job</Link></>}
    </li>
  );
}

export function MachinePage({ params }: PageProps) {
  const d = useApi<MachineData>(`/api/v1/machines/${params.id}`, { refreshMs: 30_000 });
  const st = useApi<{ states: StateSummary[] }>('/api/v1/state', { refreshMs: 30_000 });
  const creds = useApi<{ credentials: Credential[] }>('/api/v1/credentials');
  const zones = useZones();
  const [action, setAction] = useState<'patch' | 'checks' | 'helper' | 'preflight' | 'test' | 'edit' | null>(null);
  const t = d.data?.target;
  const summary = st.data?.states.find((s) => s.targetId === params.id);
  const reload = () => {
    d.reload();
    st.reload();
  };
  // A link to a part (#updates, #containers) scrolls there once the page has loaded.
  const loaded = !!d.data;
  useEffect(() => {
    if (loaded && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [loaded]);

  if (!d.data) {
    return (
      <>
        <p className="small"><Link to="/machines">Machines</Link></p>
        {d.error ? <ErrorNote error={`${d.error}. The machine may have been deleted; the list under Machines has every machine the app knows.`} /> : <p className="muted">Loading…</p>}
      </>
    );
  }
  const m = d.data;
  const row = m.status.data?.row ?? null;
  const g = m.guest;
  const patchable = t!.kind === 'linux' || t!.kind === 'windows';
  return (
    <>
      <p className="small crumbs"><Link to="/machines">Machines</Link> ›</p>
      <div className="row between machine-head">
        <div>
          <h1 style={{ marginBottom: 4 }}>{t!.name}</h1>
          <div className="muted small wrap-anywhere">
            {KIND_LABEL[t!.kind]} · <span className="mono">{t!.address}{t!.kind !== 'proxmox' && t!.port !== 22 ? `:${t!.port}` : ''}</span>
            {g && <> · {g.type === 'lxc' ? 'container' : 'VM'} {g.vmid} on {g.node ?? g.hypervisor}</>}
            {zones.multi && <> · zone {zones.name(t!.zoneId)}</>}
            {' · '}connection <StatusBadge status={t!.status} title={t!.statusMessage} /> <TimeAgo value={t!.lastCheckedAt} />
          </div>
        </div>
        <div className="row machine-actions">
          {patchable && <button className="primary" onClick={() => setAction('patch')}>Patch</button>}
          {t!.kind !== 'proxmox' && <button onClick={() => setAction('checks')}>Checks</button>}
          {t!.kind === 'windows' && <button onClick={() => setAction('helper')}>Helper</button>}
          <button onClick={() => setAction('preflight')} title="Read-only: will a patch job work here? Changes nothing">Preflight</button>
          <button onClick={() => setAction('test')}>Test</button>
          <button onClick={() => setAction('edit')}>Edit</button>
        </div>
      </div>

      <Section id="state" title="State" aside={<Link to="/status" className="small">Status of all machines</Link>}>
        <PartError part={m.status} />
        {row ? (
          <>
            <p style={{ marginBottom: 6 }}><Badge kind={STATE_BADGE[row.state]}>{row.label}</Badge>{row.where && <span className="muted small"> · {row.where}</span>}</p>
            {/* Item 60a: the health now first; what the last job did after it. */}
            <ul className="plain-list">{nowReasons(row).map((r, i) => <Reason key={i} r={r} />)}</ul>
            {lastJobReasons(row).length > 0 && (
              <>
                <h3 className="small muted" style={{ margin: '10px 0 4px' }}>From the last job</h3>
                <ul className="plain-list">{lastJobReasons(row).map((r, i) => <Reason key={i} r={r} />)}</ul>
              </>
            )}
          </>
        ) : !m.status.error && <p className="muted">No state yet: the connection test has not run.</p>}
      </Section>

      <div className="grid2 section">
        <Section id="plan" title="Ring and next window" aside={<Link to="/rings" className="small">Rings and windows</Link>}>
          <PartError part={m.policy} />
          {!patchable && <p className="muted">{t!.kind === 'docker' ? 'Containers have rings of their own (below and under Rings and windows); the Docker host itself takes none.' : 'Proxmox nodes are not patched in this version.'}</p>}
          {patchable && m.policy.data && <PolicyText p={m.policy.data} />}
        </Section>
        <Section id="safety-net" title="Safety net">
          <PartError part={m.safetyNet} />
          {m.safetyNet.data && (
            <>
              <p><Badge kind={m.safetyNet.data.kind === 'none' ? 'bad' : m.safetyNet.data.kind === 'not_patched' ? '' : 'ok'}>{m.safetyNet.data.kind === 'none' ? 'none' : m.safetyNet.data.kind === 'not_patched' ? 'not patched' : 'before every change'}</Badge> {m.safetyNet.data.text}.</p>
              {m.safetyNet.data.detail && <p className="muted small">{m.safetyNet.data.detail}</p>}
            </>
          )}
        </Section>
      </div>

      {t!.kind === 'docker' ? (
        <Section id="containers" title="Containers">
          <PartError part={m.status} />
          {(m.status.data?.containers ?? []).length ? (
            <div className="table-wrap"><table className="small">
              <thead><tr><th>Container</th><th>State</th><th>Why</th></tr></thead>
              <tbody>
                {m.status.data!.containers.map((c) => (
                  <tr key={c.key}><td>{c.name}</td><td><Badge kind={STATE_BADGE[c.state]}>{c.label}</Badge></td><td className="wrap-anywhere">{nowReasons(c)[0] && <ReasonText r={nowReasons(c)[0]} />}{lastJobReasons(c)[0] && <div className="small"><LastJob r={lastJobReasons(c)[0]} /></div>}{c.jobId && <> · <Link to={`/jobs/${c.jobId}`}>the job</Link></>}</td></tr>
                ))}
              </tbody>
            </table></div>
          ) : <p className="muted">No containers found on this host at the last discovery. Discovery runs every hour; <b>Discover now</b> on the overview reads it again.</p>}
        </Section>
      ) : t!.kind !== 'proxmox' && (
        <Section id="updates" title="Pending updates and the CVEs they fix">
          <UpdatesPanel target={t!} summary={summary} onChanged={reload} />
        </Section>
      )}

      <div className="grid2 section">
        <Section id="checks" title="Health checks" aside={t!.kind !== 'proxmox' && <button className="small" onClick={() => setAction('checks')}>Change</button>}>
          <PartError part={m.checks} />
          <p className="muted small">Always checked after a change: the machine answers and every service that ran before still runs{t!.kind === 'docker' ? ' (for a container: it runs, does not restart, and passes its own Docker health check)' : ''}.</p>
          {m.checks.data && (m.checks.data.length ? (
            <ul className="plain-list">{m.checks.data.map((c) => <li key={c.id}><Badge>{c.kind}</Badge> <span className="mono small wrap-anywhere">{describeCheck(c)}</span>{c.subject && <span className="faint small"> · {c.subject}</span>}</li>)}</ul>
          ) : <p className="small">No checks of your own. Add one for what matters here, such as a web page that must answer 200: <b>Change</b>.</p>)}
        </Section>
        <Section id="backups" title="Backups" aside={<Link to="/settings#backups" className="small">Settings, Backups</Link>}>
          <PartError part={m.backup} />
          {m.backup.data && !m.backup.data.configured && <p className="muted">No backup server is set, so the app cannot say when this machine was last backed up. Add a Proxmox Backup Server under Settings, Backups (read only).</p>}
          {m.backup.data?.configured && !m.backup.data.guest && <p className="muted">{g ? 'The backup server has no backup of this guest.' : 'Not linked to a Proxmox guest, so its backups cannot be matched.'}</p>}
          {m.backup.data?.guest && <BackupText b={m.backup.data.guest} />}
        </Section>
      </div>

      <div className="grid2 section">
        <Section id="certificates" title="Certificates" aside={<Link to="/settings#certificates" className="small">Settings, Certificates</Link>}>
          <PartError part={m.certificates} />
          {m.certificates.data && (m.certificates.data.length ? (
            <ul className="plain-list">{m.certificates.data.map((c) => (
              <li key={c.key}>
                <Badge kind={c.stage === 'expired' ? 'bad' : c.stage === 'expiring' ? 'warn' : c.stage === 'ok' ? 'ok' : ''}>{c.stage === 'unknown' ? 'not read' : c.daysLeft != null ? (c.daysLeft < 0 ? 'expired' : `${c.daysLeft} days left`) : c.stage}</Badge>{' '}
                {c.name} <span className="faint small">({c.sourceLabel}{c.cert ? `, until ${formatDate(c.cert.notAfter)}` : ''}{c.error ? `; ${c.error}` : ''})</span>
              </li>
            ))}</ul>
          ) : <p className="muted">No certificate is watched on this address. A Proxmox node's is read on its own; any other host and port can be added under Settings, Certificates.</p>)}
        </Section>
        <Section id="installed" title="Installed software" aside={<Link to="/installed?view=machines" className="small">Installed software</Link>}>
          <PartError part={m.installed} />
          {m.installed.data && (m.installed.data.source ? (
            <p>
              {m.installed.data.count} {m.installed.data.source === 'registry' ? 'programs' : 'packages'} ({m.installed.data.source}), read <TimeAgo value={m.installed.data.collectedAt} />
              {m.installed.data.truncated && ' (the list was cut at its limit)'}.{' '}
              {m.installed.data.outsideWeek > 0 ? <>{m.installed.data.outsideWeek} changed outside the app in the last 7 days: <Link to="/installed?view=outside">which</Link>.</> : 'Nothing changed outside the app in the last 7 days.'}
              {m.installed.data.error && <span className="small" style={{ color: 'var(--bad)' }}> The last read failed: {m.installed.data.error}</span>}
            </p>
          ) : <p className="muted">{m.installed.data.none}.</p>)}
        </Section>
      </div>

      <Section id="schedules" title="Schedules that include it" aside={<Link to="/schedules" className="small">Schedules and scripts</Link>}>
        <PartError part={m.schedules} />
        {m.schedules.data && (m.schedules.data.length ? (
          <ul className="plain-list">{m.schedules.data.map((s) => (
            <li key={s.id}><Link to={`/schedules/${s.id}`}>{s.name}</Link> <span className="muted small">· {s.what} · {s.timing}{!s.enabled ? ' · paused' : s.nextRunAt ? ` · next ${formatDate(s.nextRunAt)}` : ''}</span></li>
          ))}</ul>
        ) : <p className="muted">No schedule runs a script or an install here. Patching does not need one: the ring above decides when.</p>)}
      </Section>

      <Section id="history" title="History" aside={<Link to={`/jobs?target=${t!.id}`} className="small">All its jobs</Link>}>
        <PartError part={m.timeline} />
        {m.timeline.data && (m.timeline.data.length ? (
          <ol className="timeline">{m.timeline.data.map((e, i) => (
            <li key={i} className={`tl-${e.kind}`}>
              <span className="tl-time small faint">{formatDate(e.at)}</span>
              <span className="tl-body">
                {e.kind === 'job' ? <Badge kind={JOB_TONE[e.tone] ?? ''}>{e.tone.replace(/_/g, ' ')}</Badge> : e.kind === 'event' ? <Badge kind={e.tone === 'critical' ? 'bad' : e.tone === 'warning' ? 'warn' : ''}>{e.tone}</Badge> : <Badge kind="info">outside the app</Badge>}{' '}
                {e.jobId ? <Link to={`/jobs/${e.jobId}`}>{e.title}</Link> : e.title}
                {e.text && <div className="small muted wrap-anywhere">{e.text}</div>}
              </span>
            </li>
          ))}</ol>
        ) : <p className="muted">Nothing has happened here yet. A preflight and a dry run (<b>Preflight</b>, then <b>Next: dry run</b>) are the safe first steps; they change nothing.</p>)}
      </Section>

      {action === 'patch' && <PatchDialog target={t!} onClose={() => { setAction(null); reload(); }} />}
      {action === 'checks' && <HealthChecksDialog target={t!} onClose={() => { setAction(null); reload(); }} />}
      {action === 'helper' && <HelperDialog target={t!} onClose={() => { setAction(null); reload(); }} />}
      {action === 'preflight' && <PreflightDialog target={t!} onClose={() => { setAction(null); reload(); }} />}
      {action === 'test' && <TestDialog target={t!} onClose={() => { setAction(null); reload(); }} />}
      {action === 'edit' && <TargetForm target={t!} credentials={creds.data?.credentials ?? []} onClose={() => setAction(null)} onSaved={() => { setAction(null); reload(); }} />}
    </>
  );
}

function describeCheck(c: { kind: string; config: Record<string, unknown> }): string {
  // The words of the Checks dialog (TargetActions), so the same check reads the same everywhere.
  if (c.kind === 'command') return `"${String(c.config.command ?? '')}" exits ${String(c.config.expectExit ?? 0)}`;
  if (c.kind === 'http') return `${String(c.config.url ?? '')} answers ${String(c.config.expectStatus ?? 200)}`;
  if (c.kind === 'tcp') return `TCP port ${String(c.config.port ?? '')} open`;
  return JSON.stringify(c.config);
}

function windowText(w: { days: number[]; start: string; durationMinutes: number }): string {
  const days = !w.days.length || w.days.length === 7 ? 'every day' : w.days.map((d) => DAYS[d]).join(', ');
  return `${days} at ${w.start} for ${w.durationMinutes >= 60 ? `${Math.round(w.durationMinutes / 6) / 10} h` : `${w.durationMinutes} min`}`;
}

function PolicyText({ p }: { p: PolicyView }) {
  if (!p.ring) return <p>Not in a ring, so it is never patched on its own. Put it in one under <Link to="/rings">Rings and windows</Link>; until then <b>Patch</b> runs it by hand.</p>;
  return (
    <>
      <p>
        Ring <Link to={`/rings?ring=${p.ring.id}`}><b>{p.ring.name}</b></Link>: {p.ring.mode === 'approve' ? 'asks for your approval' : 'patches on its own'}, waits {p.ring.delayDays} day{p.ring.delayDays === 1 ? '' : 's'} after an update is first seen{p.ring.fastKev ? ' (not for a known exploited vulnerability)' : ''}, deadline {p.ring.deadlineDays} days; window {windowText(p.ring.window)}.
      </p>
      <p><Badge kind={p.status === 'overdue' ? 'bad' : p.status === 'due' ? 'warn' : p.status === 'up_to_date' ? 'ok' : ''}>{p.status.replace(/_/g, ' ')}</Badge> {p.excluded ? `Excluded: ${p.excludeReason ?? 'no reason given'}` : STATUS_WORDS[p.status] ?? p.status}.</p>
      <dl className="kv small">
        {p.due > 0 && <><dt>Due</dt><dd>{p.due} update{p.due === 1 ? '' : 's'}</dd></>}
        {p.waiting > 0 && <><dt>Waiting</dt><dd>{p.waiting}{p.nextDueAt ? `, the first due ${formatDate(p.nextDueAt)}` : ''}</dd></>}
        {p.held > 0 && <><dt>Held back</dt><dd>{p.held} after a rollback</dd></>}
        {p.nextWindowStart && (p.due > 0 || p.waiting > 0) && <><dt>Next window</dt><dd>{p.inWindow ? 'open now' : formatDate(p.nextWindowStart)}{p.approvalRequired ? ', after your approval' : ''}</dd></>}
        {p.deadline && <><dt>Deadline</dt><dd>{formatDate(p.deadline)}</dd></>}
      </dl>
    </>
  );
}

function BackupText({ b }: { b: GuestBackup }) {
  if (b.unclear) return <p className="muted">{b.unclear}</p>;
  if (!b.last) return <p><Badge kind="bad">no backup</Badge> The backup server has no backup of this guest.</p>;
  return (
    <p>
      <Badge kind={b.lacking ? 'warn' : 'ok'}>{b.ageDays === 0 ? 'today' : `${b.ageDays} day${b.ageDays === 1 ? '' : 's'} old`}</Badge> Newest of {b.count} on {b.store ?? 'the server'}, {formatDate(b.last)};{' '}
      verify: {b.verified === 'ok' ? 'passed' : b.verified === 'failed' ? <span style={{ color: 'var(--bad)' }}>failed</span> : 'not verified yet'}.
    </p>
  );
}
