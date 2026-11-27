// Item 38: the app's own patch state, shown as openly as a guest's: what runs, when its own image
// was last scanned with the bundled Trivy, what that found by severity, and plainly when the scan
// is stale, failed, or used an old database. A card on the overview; the details under Settings.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { Link } from '../router';
import { Badge, ErrorNote, formatDate } from './ui';
import { BRAND } from '../brand';

type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
type Counts = Record<Severity, number>;
interface Finding { vulnId: string; pkg: string; installedVersion: string | null; fixedVersion: string | null; severity: Severity; title: string | null; type: string; target: string; place: 'os' | 'dependencies' | 'other' }
export interface SelfStateData {
  version: string; commit: string | null; builtAt: string | null;
  running: { writtenAt: string; commit: string | null; containers: Array<{ service: string; name: string; image: string; imageId: string; repoDigests: string[]; started: string | null }> } | null;
  runningNote: string | null;
  scanning: boolean;
  scan: {
    at: string; ok: boolean; error: string | null; dbUpdatedAt: string | null; stale: boolean; dbStale: boolean; from: string | null;
    counts: Counts; byPlace: Record<'os' | 'dependencies' | 'other', Counts>; withFix: { critical: number; high: number }; findings: Finding[];
  } | null;
  verdict: { tone: 'ok' | 'warn' | 'bad'; headline: string; detail: string };
}

const SEV: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
const SEV_BADGE: Record<Severity, string> = { CRITICAL: 'bad', HIGH: 'bad', MEDIUM: 'warn', LOW: 'info', UNKNOWN: '' };
const TONE = { ok: { cls: 'tone-ok', badge: 'ok', word: 'up to date' }, warn: { cls: 'tone-warning', badge: 'warn', word: 'needs a look' }, bad: { cls: 'tone-critical', badge: 'bad', word: 'failed' } };
const PLACE = { os: 'Operating system (Debian)', dependencies: 'Dependencies (npm)', other: 'Other (the bundled Trivy)' };
const short = (id: string) => id.replace(/^sha256:/, '').slice(0, 12);
const countsText = (c: Counts) => SEV.filter((s) => c[s]).map((s) => `${c[s]} ${s.toLowerCase()}`).join(', ') || 'none';

function versionLine(d: SelfStateData) {
  return `${BRAND.shortName} ${d.version}${d.commit ? ` · commit ${d.commit.slice(0, 7)}` : ' · development build'}`;
}

/** The card on the overview. */
export function SelfStateCard() {
  const s = useApi<SelfStateData>('/api/v1/self', { refreshMs: 60_000 });
  if (!s.data) return <ErrorNote error={s.error} />;
  const d = s.data;
  const t = TONE[d.verdict.tone];
  return (
    <section className={`card pad module-card ${t.cls} section`} aria-label="This app">
      <div className="row between">
        <div className="row" style={{ gap: 8 }}>
          <h2 style={{ margin: 0 }}>This app</h2>
          <Badge kind={t.badge}>{t.word}</Badge>
        </div>
        <span className="small muted mono">{versionLine(d)}</span>
      </div>
      <p className="module-card-headline">{d.verdict.headline}</p>
      <p className="muted">{d.verdict.detail}</p>
      {d.scan && (
        <p className="small">
          Its own image: {countsText(d.scan.counts)}
          {d.scan.from && <span className="muted"> · scanned {formatDate(d.scan.from)}</span>}
          {d.scan.dbUpdatedAt && <span className="muted"> · Trivy's database of {formatDate(d.scan.dbUpdatedAt)}</span>}
        </p>
      )}
      <div className="row between small">
        <Link to="/settings#self">Settings, This app</Link>
        <span className="faint">a patching tool shows its own patch state</span>
      </div>
    </section>
  );
}

/** Settings, This app. */
export function SelfStateSettings() {
  const s = useApi<SelfStateData>('/api/v1/self');
  const scan = useAction();
  const [all, setAll] = useState(false);
  const scanning = !!s.data?.scanning;
  useEffect(() => {
    if (!scanning) return;
    const id = setInterval(() => s.reload(), 4000);
    return () => clearInterval(id);
  }, [scanning, s]);
  if (!s.data) return <ErrorNote error={s.error} />;
  const d = s.data;
  const start = async () => {
    if (await scan.run(() => api.post('/api/v1/self/scan', {}))) setTimeout(() => s.reload(), 800);
  };
  const findings = d.scan?.findings ?? [];
  return (
    <div className="card pad">
      <h2 style={{ marginTop: 0 }}>This app</h2>
      <p className="small muted">
        A patching tool should show its own patch state. What runs, when its own image was last scanned with the bundled Trivy, and what that
        found, said as plainly as for your machines. The scan reads the app's own files (the operating system packages of its image and its npm
        dependencies), offline, with the vulnerability database the image scans of your Docker hosts keep; it never downloads anything itself.
      </p>
      <div className={`alert small ${d.verdict.tone === 'ok' ? 'ok' : d.verdict.tone === 'bad' ? 'bad' : 'warn'}`}>
        <strong>{d.verdict.headline}.</strong> {d.verdict.detail}
      </div>

      <h3>What runs</h3>
      <table className="small">
        <tbody>
          <tr><td>Version</td><td className="mono">{d.version}</td></tr>
          <tr><td>Commit</td><td className="mono wrap-any">{d.commit ?? 'development build (no commit recorded)'}</td></tr>
          <tr><td>Image built</td><td>{d.builtAt ? formatDate(d.builtAt) : '–'}</td></tr>
        </tbody>
      </table>
      {d.runningNote && <p className="small muted">{d.runningNote}.</p>}
      {d.running && (
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table className="small">
            <thead><tr><th>Container</th><th>Image</th><th>Image id</th><th>Registry digest</th></tr></thead>
            <tbody>
              {d.running.containers.map((c) => (
                <tr key={c.name}>
                  <td>{c.service}</td>
                  <td className="mono wrap-any">{c.image}</td>
                  <td className="mono">{short(c.imageId)}</td>
                  <td className="mono wrap-any">{c.repoDigests.length ? c.repoDigests.map((r) => r.split('@')[1] ?? r).map((x) => <div key={x}>{x}</div>) : 'built here, not from a registry'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">Recorded by deploy/update.sh at {formatDate(d.running.writtenAt)}{d.running.commit ? `, commit ${d.running.commit.slice(0, 7)}` : ''}.</p>
        </div>
      )}

      <h3>Its own image</h3>
      <div className="row" style={{ gap: 10 }}>
        <button onClick={start} disabled={scan.busy || scanning}>{scanning ? 'Scanning…' : 'Scan now'}</button>
        {d.scan && <span className="small muted">Last scan {formatDate(d.scan.at)}{d.scan.ok ? '' : ' (failed)'}; it scans itself once a day.</span>}
      </div>
      <ErrorNote error={scan.error} />
      {d.scan && !d.scan.ok && <div className="alert bad small" style={{ marginTop: 10 }}>The last scan failed: {d.scan.error}</div>}
      {d.scan?.from && (
        <>
          <p className="small">
            Findings {d.scan.ok ? 'of this scan' : `of the last scan that worked, ${formatDate(d.scan.from)}`}
            {d.scan.dbUpdatedAt ? <>, with Trivy's database of {formatDate(d.scan.dbUpdatedAt)}{d.scan.dbStale ? <strong> (more than a week old)</strong> : ''}</> : ''}.
          </p>
          <div className="table-wrap">
            <table className="small">
              <thead><tr><th>Where</th>{SEV.map((x) => <th key={x}>{x.toLowerCase()}</th>)}</tr></thead>
              <tbody>
                {(Object.keys(PLACE) as Array<keyof typeof PLACE>).map((p) => (
                  <tr key={p}><td>{PLACE[p]}</td>{SEV.map((x) => <td key={x}>{d.scan!.byPlace[p][x]}</td>)}</tr>
                ))}
                <tr><td><strong>All</strong></td>{SEV.map((x) => <td key={x}><strong>{d.scan!.counts[x]}</strong></td>)}</tr>
              </tbody>
            </table>
          </div>
          {findings.length > 0 && (
            <div className="table-wrap" style={{ marginTop: 12 }}>
              <table className="small">
                <thead><tr><th>Severity</th><th>CVE</th><th>Package</th><th>Installed</th><th>Fixed in</th><th>Where</th></tr></thead>
                <tbody>
                  {(all ? findings : findings.slice(0, 25)).map((f) => (
                    <tr key={`${f.vulnId}|${f.pkg}|${f.installedVersion}`}>
                      <td><Badge kind={SEV_BADGE[f.severity]}>{f.severity.toLowerCase()}</Badge></td>
                      <td className="mono">{f.vulnId}</td>
                      <td className="mono wrap-any">{f.pkg}</td>
                      <td className="mono wrap-any">{f.installedVersion ?? '–'}</td>
                      <td className="mono wrap-any">{f.fixedVersion ?? 'no fix yet'}</td>
                      <td>{f.place === 'os' ? 'OS' : f.place === 'dependencies' ? 'npm' : 'other'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {findings.length > 25 && <button className="link small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${findings.length}`}</button>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
