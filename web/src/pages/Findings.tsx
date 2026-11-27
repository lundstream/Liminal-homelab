import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Badge, ErrorNote, Modal, TimeAgo, formatDate } from '../components/ui';
import type { Target } from '../types';
import type { PageProps } from '../components/Shell';
import { Link, useLocation } from '../router';

type View = 'open' | 'acknowledged' | 'resolved';
type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';

interface Finding {
  id: string;
  targetId: string;
  subject: string;
  source: string;
  vulnId: string;
  pkg: string;
  installedVersion: string | null;
  fixedVersion: string | null;
  severity: Severity;
  fixAvailable: boolean;
  title: string | null;
  firstSeenAt: string;
  resolvedAt: string | null;
  ackAt: string | null;
  ackReason: string | null;
  reviewAt: string | null;
  /** Log findings (item 13): explanation, action, confidence, cited patterns. */
  data?: Record<string, unknown>;
}

interface Counts {
  open: number;
  withFix: number;
  waitingUpstream: number;
  dueForReview: number;
  acknowledged: number;
  bySeverity: Record<Severity, number>;
}

const SEV_KIND: Record<Severity, string> = { CRITICAL: 'bad', HIGH: 'bad', MEDIUM: 'warn', LOW: 'info', UNKNOWN: '' };
const SOURCE: Record<string, string> = { trivy: 'image scan', apt: 'apt security update', dnf: 'dnf advisory', wua: 'Windows Update', 'log-analysis': 'log analysis' };

export function SevBadge({ s }: { s: Severity }) {
  return <Badge kind={SEV_KIND[s]}>{s.toLowerCase()}</Badge>;
}

interface MachineFixes {
  targetId: string;
  targetName: string;
  updates: Array<{ pendingUpdateId: string; name: string; newVersion: string; held: boolean; cves: string[]; kev: string[]; source: string; fetchedAt: string }>;
  cves: number;
  kev: string[];
  sources: string[];
  fetchedAt: string;
}

/**
 * Item 47: the CVEs the waiting updates fix, by machine, known exploited first, with the source and
 * when it was fetched. Shown only when a source (the vulnerability watch) has said something.
 */
function PendingFixes({ targetLink }: { targetLink: (id: string) => string }) {
  const d = useApi<{ machines: MachineFixes[] }>('/api/v1/update-fixes');
  const list = d.data?.machines ?? [];
  if (!list.length) return null;
  return (
    <div className="card section">
      <div style={{ padding: '10px 14px' }}>
        <h2 style={{ margin: 0 }}>Fixed by pending updates</h2>
        <p className="small muted" style={{ margin: '4px 0 0' }}>
          The CVEs that updates waiting on your machines fix. Sources: {[...new Set(list.flatMap((m) => m.sources))].join(', ')}; known exploited means listed in CISA&apos;s catalogue.
          This is what is known, not a promise that anything else is safe.
        </p>
      </div>
      <div className="table-wrap">
        <table className="small">
          <thead><tr><th>Machine</th><th>Known exploited</th><th>Updates that fix CVEs</th><th>Source, fetched</th></tr></thead>
          <tbody>
            {list.map((m) => (
              <tr key={m.targetId}>
                <td><Link to={targetLink(m.targetId)}>{m.targetName}</Link></td>
                <td className="wrap-anywhere">{m.kev.length ? <span style={{ color: 'var(--bad)' }}>{m.kev.join(', ')}</span> : <span className="faint">none known</span>}</td>
                <td className="wrap-anywhere">
                  {m.updates.filter((u) => u.kev.length).map((u) => <div key={u.pendingUpdateId}><strong>{u.name}</strong>{u.newVersion !== u.name ? ` ${u.newVersion}` : ''}{u.held ? ' (held back)' : ''}: fixes {u.cves.length} CVE{u.cves.length === 1 ? '' : 's'}</div>)}
                  <div className="faint">{m.updates.length} update{m.updates.length === 1 ? '' : 's'} fix {m.cves} known CVE{m.cves === 1 ? '' : 's'} in all</div>
                </td>
                <td className="small">{m.sources.join(', ')}<div className="faint">{formatDate(m.fetchedAt)}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function FindingsPage(_props: PageProps) {
  // Links from the overview's activity strip (item 22): ?group=<target>|<subject>, ?finding=<id>, ?view=resolved.
  const { query } = useLocation();
  const wantGroup = query.get('group');
  const wantFinding = query.get('finding');
  const [view, setView] = useState<View>((['open', 'acknowledged', 'resolved'] as View[]).includes(query.get('view') as View) ? query.get('view') as View : 'open');
  const data = useApi<{ findings: Finding[]; counts: Counts }>(`/api/v1/findings?view=${view}`);
  const targets = useApi<{ targets: Target[] }>('/api/v1/targets');
  const [acking, setAcking] = useState<Finding | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(wantGroup ? [wantGroup] : []));
  const shownFinding = useRef(false);
  useEffect(() => {
    if (!wantFinding || shownFinding.current || !data.data) return;
    const f = data.data.findings.find((x) => x.id === wantFinding);
    if (!f) return;
    shownFinding.current = true;
    setExpanded((s) => new Set([...s, `${f.targetId}|${f.subject}`]));
    window.setTimeout(() => document.getElementById(`finding-${f.id}`)?.scrollIntoView({ block: 'center' }), 50);
  }, [data.data, wantFinding]);
  useEffect(() => {
    if (wantGroup && data.data) window.setTimeout(() => document.getElementById(`group-${wantGroup}`)?.scrollIntoView({ block: 'start' }), 50);
  }, [data.data, wantGroup]);
  const scan = useAction();
  const unack = useAction();

  const targetName = (id: string) => targets.data?.targets.find((t) => t.id === id)?.name ?? '…';
  const groups = useMemo(() => {
    const m = new Map<string, Finding[]>();
    for (const f of data.data?.findings ?? []) {
      const k = `${f.targetId}|${f.subject}`;
      m.set(k, [...(m.get(k) ?? []), f]);
    }
    return [...m.entries()];
  }, [data.data]);

  const c = data.data?.counts;
  const toggle = (k: string) => setExpanded((s) => {
    const n = new Set(s);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    return n;
  });

  return (
    <>
      <div className="row between">
        <h1>Findings</h1>
        <button onClick={() => scan.run(() => api.post('/api/v1/findings/scan')).then(data.reload)} disabled={scan.busy}>
          {scan.busy ? 'Scanning images…' : 'Scan images now'}
        </button>
      </div>
      <ErrorNote error={data.error || scan.error || unack.error} />
      {c && (
        <div className="card pad section row" style={{ gap: 18 }}>
          <span><strong>{c.open}</strong> open</span>
          <span><strong>{c.withFix}</strong> with a fix available</span>
          <span><strong>{c.waitingUpstream}</strong> waiting for a fix upstream</span>
          <span><strong>{c.acknowledged}</strong> acknowledged</span>
          {c.dueForReview > 0 && <Badge kind="warn">{c.dueForReview} due for review</Badge>}
          <span className="row" style={{ gap: 6 }}>
            {(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as Severity[]).filter((s) => c.bySeverity[s]).map((s) => (
              <Badge key={s} kind={SEV_KIND[s]}>{c.bySeverity[s]} {s.toLowerCase()}</Badge>
            ))}
          </span>
        </div>
      )}
      {view === 'open' && <PendingFixes targetLink={(id) => `/machines/${id}#updates`} />}
      <div className="tabs">
        {(['open', 'acknowledged', 'resolved'] as View[]).map((v) => (
          <button key={v} className={view === v ? 'active' : ''} onClick={() => setView(v)}>{v[0].toUpperCase() + v.slice(1)}</button>
        ))}
      </div>
      {data.data && !groups.length && <div className="card empty">{view === 'open' ? 'No open findings. Findings are the known vulnerabilities on your machines: pending security updates (from apt, dnf and Windows Update), and the container images Trivy scans. They appear after the first state collection of a machine you add under Machines, and after the first image scan.' : view === 'acknowledged' ? 'Nothing acknowledged. A finding without a fix can be acknowledged with a reason and a date to look again.' : 'Nothing resolved yet. A finding is resolved when its update is installed or its image replaced.'}</div>}
      <div className="stack">
        {groups.map(([k, list]) => {
          const [targetId, subject] = k.split('|');
          const counts = list.reduce<Record<string, number>>((a, f) => ({ ...a, [f.severity]: (a[f.severity] ?? 0) + 1 }), {});
          const open = expanded.has(k) || groups.length === 1;
          return (
            <div className="card" key={k} id={`group-${k}`}>
              <div className="row between" style={{ padding: '9px 14px', cursor: 'pointer' }} onClick={() => toggle(k)}>
                <div className="row">
                  <strong>{subject ? subject : <Link to={`/machines/${targetId}`}>{targetName(targetId)}</Link>}</strong>
                  <span className="muted small">{subject ? <>container on <Link to={`/machines/${targetId}#containers`}>{targetName(targetId)}</Link></> : [...new Set(list.map((f) => SOURCE[f.source] ?? f.source))].join(', ')}</span>
                  {(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'] as Severity[]).filter((s) => counts[s]).map((s) => (
                    <Badge key={s} kind={SEV_KIND[s]}>{counts[s]} {s.toLowerCase()}</Badge>
                  ))}
                  <span className="small muted">{list.filter((f) => f.fixAvailable).length} with fix</span>
                </div>
                <span className="muted small">{open ? 'Hide' : 'Show'}</span>
              </div>
              {open && (
                <div className="table-wrap">
                  <table className="small">
                    <thead>
                      <tr><th>Severity</th><th>Vulnerability</th><th>Package</th><th>Installed</th><th>Fixed in</th><th>First seen</th><th /></tr>
                    </thead>
                    <tbody>
                      {list.map((f) => f.source === 'log-analysis' ? (
                        // Item 13: a log finding is an explanation and a suggestion, not a package with a fix.
                        <tr key={f.id} id={`finding-${f.id}`} className={f.id === wantFinding ? 'is-linked' : undefined}>
                          <td><SevBadge s={f.severity} /></td>
                          <td colSpan={4}>
                            <strong>{f.title}</strong> <span className="faint">from the logs{f.data?.confidence ? `, confidence ${String(f.data.confidence)}` : ''}</span>
                            {f.data?.explanation ? <div>{String(f.data.explanation)}</div> : null}
                            {f.data?.action ? <div className="muted">Suggested: {String(f.data.action)}</div> : null}
                            {f.ackReason && <div className="faint">Acknowledged: {f.ackReason}{f.reviewAt ? ` (review ${formatDate(f.reviewAt)})` : ''}</div>}
                            <Link to="/m/log-analysis" className="small">Daily log view</Link>
                          </td>
                          <td className="nowrap">{view === 'resolved' ? <>resolved <TimeAgo value={f.resolvedAt} /></> : <TimeAgo value={f.firstSeenAt} />}</td>
                          <td className="right nowrap">
                            {view === 'open' && <button className="small" onClick={() => setAcking(f)}>Acknowledge</button>}
                            {view === 'acknowledged' && (
                              <button className="small" onClick={() => unack.run(() => api.post(`/api/v1/findings/${f.id}/unacknowledge`)).then(data.reload)}>Reopen</button>
                            )}
                          </td>
                        </tr>
                      ) : (
                        <tr key={f.id} id={`finding-${f.id}`} className={f.id === wantFinding ? 'is-linked' : undefined}>
                          <td><SevBadge s={f.severity} /></td>
                          <td>
                            <span className="mono">{f.vulnId}</span>
                            {f.title && <div className="faint">{f.title}</div>}
                            {f.ackReason && <div className="faint">Acknowledged: {f.ackReason}{f.reviewAt ? ` (review ${formatDate(f.reviewAt)})` : ''}</div>}
                          </td>
                          <td className="mono">{f.pkg}</td>
                          <td className="mono">{f.installedVersion ?? '–'}</td>
                          <td className="mono">{f.fixedVersion ?? <span className="faint">no fix yet</span>}</td>
                          <td className="nowrap">{view === 'resolved' ? <>resolved <TimeAgo value={f.resolvedAt} /></> : <TimeAgo value={f.firstSeenAt} />}</td>
                          <td className="right nowrap">
                            {view === 'open' && !f.fixAvailable && <button className="small" onClick={() => setAcking(f)}>Acknowledge</button>}
                            {view === 'acknowledged' && (
                              <button className="small" onClick={() => unack.run(() => api.post(`/api/v1/findings/${f.id}/unacknowledge`)).then(data.reload)}>Reopen</button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {acking && <AckDialog finding={acking} onClose={() => setAcking(null)} onDone={() => { setAcking(null); data.reload(); }} />}
    </>
  );
}

function AckDialog({ finding, onClose, onDone }: { finding: Finding; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [review, setReview] = useState('');
  const { busy, error, run } = useAction();
  const save = async () => {
    const body = { reason, reviewAt: review ? new Date(review + 'T09:00:00').toISOString() : null };
    if (await run(() => api.post(`/api/v1/findings/${finding.id}/acknowledge`, body))) onDone();
  };
  return (
    <Modal title={`Acknowledge ${finding.vulnId}`} onClose={onClose} footer={
      <>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={save} disabled={busy || reason.trim().length < 5}>Acknowledge</button>
      </>
    }>
      <ErrorNote error={error} />
      <p className="small muted">
        There is no fix for this yet. Acknowledging moves it out of the open view; it stays on record and comes back on the review date.
      </p>
      <div className="field">
        <label>Reason (required)</label>
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this is acceptable for now" style={{ fontFamily: 'inherit' }} />
      </div>
      <div className="field">
        <label>Review on (optional)</label>
        <input type="date" value={review} onChange={(e) => setReview(e.target.value)} />
      </div>
    </Modal>
  );
}
