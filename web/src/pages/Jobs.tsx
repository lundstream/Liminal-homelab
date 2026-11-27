import { useState } from 'react';
import { useApi } from '../hooks';
import { Badge, ErrorNote, TimeAgo, formatDate } from '../components/ui';
import { Link, navigate, useLocation } from '../router';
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

export const TYPE_LABEL: Record<string, string> = { patch: 'Patch', container_update: 'Container update', windows_helper: 'Windows helper install', host_patch: 'Host patch', script: 'Script', 'software.package': 'Software' };

export function JobsPage(_props: PageProps) {
  const [filter, setFilter] = useState<'all' | 'active' | 'finished'>('all');
  // Item 53: /jobs?target=<id> lists one machine's jobs (its page links here).
  const machine = useLocation().query.get('target');
  const one = machine && /^[0-9a-f-]{36}$/.test(machine) ? machine : null;
  const list = useApi<{ jobs: JobListRow[] }>(`/api/v1/jobs?status=${filter}${one ? `&targetId=${one}` : ''}`, { refreshMs: 10_000 });
  const zones = useZones();
  const name = one ? list.data?.jobs.find((j) => j.targetId === one)?.targetName : null;
  return (
    <>
      <h1>Jobs{one ? `: ${name ?? 'one machine'}` : ''}</h1>
      {one && <p className="small"><Link to={`/machines/${one}`}>{name ?? 'The machine'}</Link> · <Link to="/jobs">all machines</Link></p>}
      <div className="tabs">
        {(['all', 'active', 'finished'] as const).map((f) => (
          <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>{f[0].toUpperCase() + f.slice(1)}</button>
        ))}
      </div>
      <ErrorNote error={list.error} />
      <div className="card table-wrap">
        <table>
          <thead>
            <tr><th>Machine</th><th>Job</th><th>Status</th><th>Summary</th>{zones.multi && <th>Zone</th>}<th>Started</th><th>Trigger</th></tr>
          </thead>
          <tbody>
            {list.data?.jobs.map((j) => (
              <tr key={j.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/jobs/${j.id}`)}>
                <td style={{ fontWeight: 550 }}>{j.targetId ? <span onClick={(e) => e.stopPropagation()}><Link to={`/machines/${j.targetId}`}>{j.targetName}</Link></span> : j.targetName}{j.subject ? <span className="muted"> / {j.subject}</span> : null}</td>
                <td className="nowrap">{TYPE_LABEL[j.type] ?? j.type}{j.dryRun && <> <Badge>dry run</Badge></>}</td>
                <td><JobStatus status={j.status} /></td>
                <td className="small">{j.summary ?? (j.runAfter && j.status === 'queued' ? `runs ${formatDate(j.runAfter)}` : '')}</td>
                {zones.multi && <td className="small">{zones.name(j.zoneId)} ({j.executor})</td>}
                <td className="nowrap"><TimeAgo value={j.startedAt ?? j.createdAt} /></td>
                <td className="small muted">{j.trigger}</td>
              </tr>
            ))}
            {list.data && !list.data.jobs.length && <tr><td colSpan={7} className="empty">{filter === 'active' ? 'Nothing is running or waiting now.' : <>No jobs yet. A job is every change the app makes, and every dry run. The safe first one: <Link to="/machines">Machines</Link>, a machine's <b>Preflight</b>, then <b>Next: dry run</b>; it changes nothing.</>}</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="small faint" style={{ marginTop: 10 }}>
        Patch jobs, container updates, Windows helper installs, and the scripts and software installs of schedules (see Schedules and scripts). Proxmox host
        patching is not in this version.
      </p>
    </>
  );
}
