// The vulnerability watch's page (item 32): the sources and their state (nothing is fetched until
// the owner confirms an address), the world (new CVEs per week, known exploited), and here (the
// CVEs the app already knows on the owner's machines), with what the view does not cover.
import { useState } from 'react';
import { api } from '../../api';
import { useAction, useApi } from '../../hooks';
import { Badge, ErrorNote, TimeAgo, formatDate } from '../../components/ui';
import type { ModulePageProps } from '../index';
import { WeekChart, type WorldWeek } from './WeekChart';

interface SourceState { lastOkAt: string | null; lastErrorAt: string | null; lastError: string | null }
interface Source { name: string; url: string; purpose: string; key?: string; confirmed: { url: string; hasKey: boolean } | null; state: SourceState }
interface World { weeks: WorldWeek[]; rated: { rated: number; total: number; weeks: number } | null; kev: { version: string | null; fetchedAt: string; total: number } | null }
interface Machine { targetName: string; subject: string; pkg: string; installedVersion: string | null; fixedVersion: string | null; fix: string; firstSeenAt: string }
interface Row {
  cve: string; severity: string; severitySource: 'nvd' | 'scanner'; score: number | null; published: string | null; summary: string;
  exploited: { dateAdded: string; name: string; ransomware: boolean } | null; machines: Machine[]; openSince: string; openDays: number; acknowledged: boolean;
}
interface Here {
  rows: Row[];
  others: Array<{ targetName: string; subject: string; items: Array<{ id: string; pkg: string; fix: string }>; openSince: string }>;
  counts: { cves: number; exploited: number; enriched: number; rejected: number; machines: number };
}

const BASE = '/api/v1/modules/vuln-watch';
const SEV_KIND: Record<string, string> = { CRITICAL: 'bad', HIGH: 'bad', MEDIUM: 'warn', LOW: 'info', UNKNOWN: '' };
const where = (m: { targetName: string; subject: string }) => (m.subject ? `${m.subject} on ${m.targetName}` : m.targetName);
/** The machines of one CVE on one line. */
const names = (ms: Machine[]) => {
  const list = [...new Set(ms.map(where))];
  return list.length > 5 ? `${list.slice(0, 5).join(', ')} and ${list.length - 5} more` : list.join(', ');
};
/** Each distinct fix once, with how many machines it applies to. */
const fixes = (ms: Machine[]) => {
  const by = new Map<string, number>();
  for (const m of ms) {
    const text = `${m.pkg}${m.installedVersion ? ` ${m.installedVersion}` : ''}: ${m.fix}`;
    by.set(text, (by.get(text) ?? 0) + 1);
  }
  return [...by].map(([text, count]) => ({ text, count }));
};
const FIRST = 50;
/** A share as a whole percent, or "under 1%" so a small part never reads as none. */
const pct = (n: number, of: number) => (of > 0 && n > 0 && n * 100 < of ? 'under 1%' : `${Math.round((n * 100) / Math.max(1, of))}%`);

function Sources({ list, refreshing, onChange }: { list: Source[]; refreshing: boolean; onChange: () => void }) {
  const act = useAction();
  const [key, setKey] = useState('');
  const confirm = async (s: Source) => {
    if (await act.run(() => api.put(`/api/v1/modules/vuln-watch/endpoints/${s.name}`, { url: s.url }))) onChange();
  };
  const setNvdKey = async (s: Source) => {
    if (await act.run(() => api.put(`/api/v1/modules/vuln-watch/endpoints/${s.name}`, { url: s.confirmed?.url ?? s.url, secret: key.trim() || null }))) { setKey(''); onChange(); }
  };
  const forget = async (s: Source) => {
    if (confirm_(`Stop fetching from ${s.url}? What was fetched stays.`) && await act.run(() => api.del(`/api/v1/modules/vuln-watch/endpoints/${s.name}`))) onChange();
  };
  const fetchNow = async () => { if (await act.run(() => api.post(`${BASE}/refresh`, {}))) onChange(); };
  const anyConfirmed = list.some((s) => s.confirmed);
  return (
    <div className="card pad section">
      <div className="row between">
        <h2 style={{ margin: 0 }}>Sources</h2>
        {anyConfirmed && <button className="small" onClick={fetchNow} disabled={act.busy || refreshing}>{refreshing ? 'Fetching…' : 'Fetch now'}</button>}
      </div>
      <p className="small muted">
        This module needs the internet from the app's VM; the rest of the app does not. It fetches only from the addresses you confirm here, slowly, and
        keeps what it fetched, so the page still works when a source is down.
      </p>
      <ErrorNote error={act.error} />
      <ul className="vw-sources">
        {list.map((s) => (
          <li key={s.name}>
            <div className="row" style={{ gap: 8 }}>
              <strong className="mono">{s.url}</strong>
              {s.confirmed ? <Badge kind="ok">confirmed</Badge> : <Badge kind="warn">not confirmed: nothing is fetched</Badge>}
              {s.confirmed?.hasKey && <Badge kind="info">key set</Badge>}
            </div>
            <div className="small">{s.purpose}</div>
            {s.confirmed && (
              <div className="small muted">
                {s.state.lastOkAt ? <>Last fetched <TimeAgo value={s.state.lastOkAt} />.</> : 'Not fetched yet.'}
                {s.state.lastError && s.state.lastErrorAt && (!s.state.lastOkAt || s.state.lastErrorAt > s.state.lastOkAt) && (
                  <span className="vw-down"> Down since <TimeAgo value={s.state.lastErrorAt} />: {s.state.lastError}. Showing what was fetched before.</span>
                )}
              </div>
            )}
            <div className="row" style={{ gap: 8, marginTop: 6 }}>
              {!s.confirmed && <button className="small primary" onClick={() => confirm(s)} disabled={act.busy}>Confirm this address</button>}
              {s.confirmed && <button className="small" onClick={() => forget(s)} disabled={act.busy}>Stop using it</button>}
              {s.confirmed && s.key && (
                <span className="row" style={{ gap: 6 }}>
                  <input type="password" aria-label={`API key for ${s.url}`} placeholder={s.confirmed.hasKey ? 'Replace the key' : 'Optional API key'} value={key} onChange={(e) => setKey(e.target.value)} style={{ width: 220 }} autoComplete="off" />
                  <button className="small" onClick={() => setNvdKey(s)} disabled={act.busy || (!key.trim() && !s.confirmed.hasKey)}>{key.trim() ? 'Save key' : 'Remove key'}</button>
                </span>
              )}
            </div>
            {s.key && <div className="small faint">{s.key}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}
const confirm_ = (q: string) => window.confirm(q);

export function VulnWatchPage(_props: ModulePageProps) {
  const sources = useApi<{ sources: Source[]; refreshing: boolean }>(`${BASE}/sources`, { refreshMs: 10_000 });
  const world = useApi<World>(`${BASE}/world`);
  const here = useApi<Here>(`${BASE}/here`);
  const reload = () => { sources.reload(); world.reload(); here.reload(); };
  const fetched = world.data?.weeks.some((w) => w.total !== null);
  const [all, setAll] = useState(false);
  const rows = here.data ? (all ? here.data.rows : here.data.rows.slice(0, FIRST)) : [];

  return (
    <>
      <h1>Vulnerability watch</h1>
      <ErrorNote error={sources.error || world.error || here.error} />
      {sources.data && <Sources list={sources.data.sources} refreshing={sources.data.refreshing} onChange={reload} />}

      <div className="card pad section">
        <h2 style={{ marginTop: 0 }}>The world: new CVEs each week</h2>
        <p className="small muted">
          From the NVD. The totals are exact. The colours are the CVSS v3 ratings the NVD's severity filter finds, and most new CVEs have none there,
          in older weeks as in new ones
          {world.data?.rated ? <> (in these {world.data.rated.weeks} weeks: {world.data.rated.rated.toLocaleString('en-GB')} of {world.data.rated.total.toLocaleString('en-GB')}, {pct(world.data.rated.rated, world.data.rated.total)})</> : null},
          so most of each bar is hatched. The CVEs on your machines, below, are rated one by one from their own records, which usually carry a rating.
        </p>
        {world.data && (fetched || world.data.kev)
          ? <WeekChart weeks={world.data.weeks} />
          : <p className="empty">Nothing fetched yet. Confirm a source above; the first weeks arrive within a few minutes.</p>}
        {world.data?.kev && (
          <p className="small muted" style={{ marginBottom: 0 }}>
            CISA's catalogue {world.data.kev.version ?? ''}: {world.data.kev.total.toLocaleString('en-GB')} vulnerabilities known to be exploited, fetched <TimeAgo value={world.data.kev.fetchedAt} />.
          </p>
        )}
      </div>

      <div className="card pad section">
        <h2 style={{ marginTop: 0 }}>Here: CVEs on your machines</h2>
        <div className="alert info small">
          <strong>What this covers:</strong> the CVEs the app already knows: vulnerabilities its scanner found in container images, and security updates that
          carry CVE numbers (Windows, dnf). <strong>What it does not:</strong> it is not a full software inventory. Software that is not in an image the app
          scans or in a pending update is not looked at; Debian and Ubuntu security updates are listed below by package, without their CVE numbers; an image is
          only known after it has been scanned. An empty list means nothing known, not nothing there.
        </div>
        {here.data && (
          <p className="small">
            {here.data.counts.cves} CVE{here.data.counts.cves === 1 ? '' : 's'} on {here.data.counts.machines} machine{here.data.counts.machines === 1 ? '' : 's'} or container{here.data.counts.machines === 1 ? '' : 's'}
            {here.data.counts.exploited ? <>, <strong>{here.data.counts.exploited} known to be exploited</strong></> : ''}.
            {' '}Sorted by what matters most: known exploited first, then severity, then how long it has been open.
            {here.data.counts.rejected ? ` ${here.data.counts.rejected} id${here.data.counts.rejected === 1 ? '' : 's'} the NVD rejected ${here.data.counts.rejected === 1 ? 'is' : 'are'} left out.` : ''}
          </p>
        )}
        <div className="table-wrap">
          <table>
            <thead><tr><th>CVE</th><th>Severity</th><th>What it is</th><th>Where, and what fixes it</th><th>Open</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.cve}>
                  <td className="nowrap">
                    <a className="mono" href={`https://nvd.nist.gov/vuln/detail/${r.cve}`} target="_blank" rel="noreferrer">{r.cve}</a>
                    {r.exploited && <div><Badge kind="bad" title={`In CISA's catalogue since ${r.exploited.dateAdded}${r.exploited.ransomware ? '; used in ransomware campaigns' : ''}`}>known exploited</Badge></div>}
                    {r.acknowledged && <div><Badge>acknowledged</Badge></div>}
                  </td>
                  <td className="nowrap">
                    <Badge kind={SEV_KIND[r.severity] ?? ''}>{r.severity.toLowerCase()}{r.score !== null ? ` ${r.score}` : ''}</Badge>
                    <div className="small faint">{r.severitySource === 'nvd' ? 'NVD' : 'scanner (not in the NVD yet)'}</div>
                  </td>
                  <td>
                    {r.summary || <span className="faint">no description yet</span>}
                    {r.published && <div className="small faint">published <span className="time">{formatDate(r.published)}</span></div>}
                  </td>
                  <td>
                    <div className="small"><strong>{names(r.machines)}</strong></div>
                    {fixes(r.machines).map((f) => <div key={f.text} className="small muted">{f.text}{f.count > 1 && f.count < r.machines.length ? ` (${f.count})` : ''}</div>)}
                  </td>
                  <td className="nowrap"><span className="time">{r.openDays} d</span><div className="small faint">since {formatDate(r.openSince)}</div></td>
                </tr>
              ))}
              {here.data && !here.data.rows.length && <tr><td colSpan={5} className="empty">No CVE known on your machines. See what this covers above.</td></tr>}
            </tbody>
          </table>
        </div>
        {here.data && here.data.rows.length > FIRST && !all && (
          <button className="small" onClick={() => setAll(true)} style={{ marginTop: 8 }}>Show all {here.data.rows.length}</button>
        )}
        {here.data && here.data.counts.cves > here.data.counts.enriched && (
          <p className="small muted">The NVD's details for {here.data.counts.cves - here.data.counts.enriched} of them are still being fetched (a few a minute without an API key).</p>
        )}
        {here.data && here.data.others.length > 0 && (
          <>
            <h3>Security updates without CVE numbers</h3>
            <ul className="small vw-others">
              {here.data.others.map((o) => (
                <li key={`${o.targetName}/${o.subject}`}>
                  <strong>{where(o)}</strong>: {o.items.length} security update{o.items.length === 1 ? '' : 's'} pending ({o.items.slice(0, 8).map((i) => i.pkg || i.id).join(', ')}{o.items.length > 8 ? ` and ${o.items.length - 8} more` : ''}), open since {formatDate(o.openSince)}.
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
}
