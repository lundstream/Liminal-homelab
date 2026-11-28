// Item 37: the Status page and its wall view. Every machine and container, one state each, problems
// first, and why in plain words, from what the app already knows (nothing is probed for it). The wall
// view is the same data for a screen on the wall: full screen, no navigation, large type, the night
// look, updated by itself; it is behind the normal sign-in like every page.
import { useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../hooks';
import { Link } from '../router';
import { Badge, ErrorNote, formatDate } from '../components/ui';
import { BrandMark } from '../components/BrandMark';
import { BRAND } from '../brand';
import { DemoBanner } from '../components/DemoBanner';
import type { PageProps } from '../components/Shell';

export type MachineState = 'down' | 'problem' | 'busy' | 'attention' | 'ok' | 'listed';
/**
 * Item 60: `about: 'last-job'` marks what the last job did (a rollback that passed its check again, the versions it
 * held back), told after the machine's health now and never deciding its state; `short` is the reason in one sentence
 * in plain words, with `text` the whole of it (the command, the exit code) one click away.
 */
export interface StatusReason { state: MachineState; label: string; text: string; at: string | null; when?: string; jobId: string | null; about?: 'last-job'; short?: string }
/** The machine's health now, first; then what its last job did. */
export const nowReasons = (r: { reasons: StatusReason[] }) => r.reasons.filter((x) => x.about !== 'last-job');
export const lastJobReasons = (r: { reasons: StatusReason[] }) => r.reasons.filter((x) => x.about === 'last-job');
export interface MachineRow {
  key: string; kind: string; name: string; where: string | null; state: MachineState; label: string;
  reasons: StatusReason[]; link: string; jobId: string | null;
}
/**
 * A module's section (item 40), checked by the server: plain text, links only http or https. The core's
 * own sections (item 50: certificates) have the module "core", a `link` to their page in the app and a
 * `label` per row for its badge.
 */
export interface StatusSectionView {
  module: string; moduleName: string; title: string; note: string | null; link?: string; linkText?: string;
  rows: Array<{ name: string; state: 'ok' | 'warning' | 'critical' | 'unknown'; label?: string; text: string; at: string | null; when?: string; link: string | null }>;
}
export interface MachineStatus { generatedAt: string; rows: MachineRow[]; counts: Record<MachineState, number>; sections?: StatusSectionView[] }
const SECTION_BADGE = { ok: ['ok', 'up'], warning: ['warn', 'degraded'], critical: ['bad', 'down'], unknown: ['', 'unknown'] } as const;

/** A name as a plain link that opens in a new tab, without a referrer or an opener; text when there is no link. */
function OutLink({ href, children }: { href: string | null; children: ReactNode }) {
  return href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>;
}

function Sections({ list }: { list: StatusSectionView[] }) {
  return (
    <>
      {list.map((s) => (
        <section key={`${s.module}:${s.title}`} className="section" aria-label={s.title}>
          <div className="row between"><h2 style={{ margin: '18px 0 6px' }}>{s.title}</h2><Link to={s.link ?? `/m/${s.module}`} className="small">{s.linkText ?? `${s.moduleName}: settings`}</Link></div>
          {s.note && <p className="small muted" style={{ marginTop: 0 }}>{s.note}</p>}
          <div className="card table-wrap">
            <table className="status-table">
              <tbody>
                {s.rows.map((r, i) => (
                  <tr key={`${r.name}:${i}`}>
                    <td><Badge kind={SECTION_BADGE[r.state][0]}>{r.label ?? SECTION_BADGE[r.state][1]}</Badge></td>
                    <td className="status-name"><OutLink href={r.link}>{r.name}</OutLink></td>
                    <td className="status-why">{r.text}{r.at && <span className="faint small"> · {r.when ?? 'checked'} {formatDate(r.at)}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}

export const STATE_BADGE: Record<MachineState, string> = { down: 'bad', problem: 'bad', attention: 'warn', busy: 'info', ok: 'ok', listed: '' };
const STATE_WORD: Record<MachineState, [string, string]> = {
  down: ['down', 'down'], problem: ['problem', 'problems'], attention: ['needs a look', 'need a look'], busy: ['being worked on', 'being worked on'],
  ok: ['healthy', 'healthy'], listed: ['listed only', 'listed only'],
};
const KIND: Record<string, string> = { proxmox: 'Proxmox node', linux: 'Linux', windows: 'Windows', docker: 'Docker host', vm: 'VM', lxc: 'LXC', container: 'Container' };
const REFRESH_MS = 30_000;

/** "2 down · 1 problem · 5 healthy" */
export function countsLine(c: Record<MachineState, number>): string {
  return (Object.keys(STATE_WORD) as MachineState[]).filter((s) => c[s]).map((s) => `${c[s]} ${STATE_WORD[s][c[s] === 1 ? 0 : 1]}`).join(' · ');
}
const shortTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
/** A reason's time on the wall: the time today, the date too on another day (a certificate's expiry is weeks away). */
const wallTime = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? shortTime(iso) : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const notHealthy = (r: MachineRow) => r.state !== 'ok' && r.state !== 'listed';

export function StatusPage(_props: PageProps) {
  const s = useApi<MachineStatus>('/api/v1/status/machines', { refreshMs: REFRESH_MS });
  return (
    <>
      <div className="row between">
        <h1>Status</h1>
        <a href="/wall" target="_blank" rel="noopener noreferrer" className="btn">Open the wall view</a>
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>
        Every machine and container {BRAND.shortName} knows, problems first. Nothing is probed for this page: each reason comes from the connection
        tests, the state collection, the discovery in Proxmox and Docker, the certificate watch (Settings, Certificates), and the job history with its
        health checks. It updates every 30 seconds.
      </p>
      <ErrorNote error={s.error} />
      {s.data && (
        <>
          <p className="small" aria-live="polite">{[countsLine(s.data.counts), `updated ${shortTime(s.data.generatedAt)}`].filter(Boolean).join(' · ')}</p>
          <div className="card table-wrap">
            <table className="status-table">
              <thead>
                <tr><th>State</th><th>Machine</th><th>Why</th><th>Explained by</th></tr>
              </thead>
              <tbody>
                {s.data.rows.map((r) => <StatusRow key={r.key} r={r} />)}
                {s.data.rows.length === 0 && <tr><td colSpan={4} className="muted">No machines yet. Add your Proxmox node first under Machines, Add machine; its guests appear here by themselves.</td></tr>}
              </tbody>
            </table>
          </div>
          <Sections list={s.data.sections ?? []} />
        </>
      )}
    </>
  );
}

function StatusRow({ r }: { r: MachineRow }) {
  const now = nowReasons(r);
  const main = now[0];
  const more = now.slice(1).filter((x) => x.state !== 'ok' && x.state !== 'listed');
  return (
    <tr className={`status-${r.state}`}>
      <td><Badge kind={STATE_BADGE[r.state]}>{r.label}</Badge></td>
      <td>
        <Link to={r.link} className="status-name">{r.name}</Link>
        <div className="small muted">{KIND[r.kind] ?? r.kind}{r.where ? ` · ${r.where}` : ''}</div>
      </td>
      <td className="status-why">
        {main ? <ReasonText r={main} quiet={!notHealthy(r)} /> : <span className="muted">Healthy</span>}
        {more.map((x, i) => <div key={i} className="small" style={{ marginTop: 4 }}><ReasonText r={x} /></div>)}
        {lastJobReasons(r).map((x, i) => <div key={`last${i}`} className="small status-last"><LastJob r={x} /></div>)}
      </td>
      <td>{r.jobId ? <Link to={`/jobs/${r.jobId}`}>Open the job</Link> : <span className="faint">–</span>}</td>
    </tr>
  );
}

/** What the last job did, after the health now: its word and its one sentence. */
export function LastJob({ r }: { r: StatusReason }) {
  return <><span className="muted">Last job:</span> <Badge kind={STATE_BADGE[r.state]}>{r.label}</Badge> <ReasonText r={r} /></>;
}

/** A reason in one short sentence, its time, and the whole text one click away (item 60b). */
export function ReasonText({ r, quiet }: { r: StatusReason; quiet?: boolean }) {
  const [open, setOpen] = useState(false);
  const more = !!r.short && r.short !== r.text;
  return (
    <span className={`wrap-anywhere${quiet ? ' muted' : ''}`}>
      {more ? r.short : r.text}
      {r.at && <span className="faint small"> · {r.when ?? 'at'} {formatDate(r.at)}</span>}
      {more && <> <button type="button" className="link small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'less' : 'details'}</button></>}
      {more && open && <span className="reason-full small">{r.text}</span>}
    </span>
  );
}

/** The wall view: /wall, outside the app's frame. */
export function WallPage({ extra }: { extra?: ReactNode }) {
  const s = useApi<MachineStatus>('/api/v1/status/machines', { refreshMs: REFRESH_MS });
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    // The night look, whatever the owner's theme; put back when leaving.
    const root = document.documentElement;
    const before = root.getAttribute('data-theme');
    root.setAttribute('data-theme', 'dark');
    document.title = `Status · ${BRAND.name}`;
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => {
      clearInterval(id);
      if (before === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', before);
    };
  }, []);
  const rows = s.data?.rows ?? [];
  const bad = rows.filter(notHealthy);
  const fine = rows.filter((r) => !notHealthy(r));
  const managed = rows.filter((r) => r.state !== 'listed').length;
  return (
    <div className="wall">
      <DemoBanner />
      <header className="wall-head">
        <span className="wall-brand"><BrandMark />{BRAND.shortName}</span>
        <span className="wall-clock" aria-label="Time">{now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
      </header>
      {s.error && <div className="wall-error">Cannot update: {s.error}</div>}
      {s.data && (
        <>
          <h1 className={`wall-verdict ${bad.length ? 'has-bad' : 'all-fine'}`}>
            {bad.length ? `${bad.length} ${bad.length === 1 ? 'machine needs' : 'machines need'} a look` : `All ${managed} ${managed === 1 ? 'machine' : 'machines'} healthy`}
          </h1>
          <p className="wall-sub">{[countsLine(s.data.counts), `updated ${shortTime(s.data.generatedAt)}`].filter(Boolean).join(' · ')}</p>
          {bad.length > 0 && (
            <ul className="wall-cards">
              {bad.map((r) => {
                // Item 60b: one short sentence and a time; no command, no exit code, no job number.
                const main = nowReasons(r)[0];
                const last = lastJobReasons(r)[0];
                return (
                  <li key={r.key} className={`wall-card status-${r.state}`}>
                    <div className="wall-card-head"><span className="wall-name">{r.name}</span><Badge kind={STATE_BADGE[r.state]}>{r.label}</Badge></div>
                    {main && <div className="wall-reason">{main.short ?? main.text}</div>}
                    <div className="wall-meta">{r.where ?? KIND[r.kind]}{main?.at ? ` · ${main.when ?? 'at'} ${wallTime(main.at)}` : ''}</div>
                    {last && <div className="wall-meta">Last job: {last.short ?? last.text}{last.at ? ` · ${wallTime(last.at)}` : ''}</div>}
                  </li>
                );
              })}
            </ul>
          )}
          {fine.length > 0 && (
            <section aria-label="Healthy">
              {/* A guest that is only listed is not known to be healthy: the heading says so when there is one (grey dot). */}
              <h2 className="wall-h2">{fine.some((r) => r.state === 'listed') ? 'Healthy, and listed only' : 'Healthy'}</h2>
              <ul className="wall-fine">
                {fine.map((r) => {
                  // Item 60a: healthy first; what the last job did (a rollback, versions held back) after it.
                  const last = lastJobReasons(r)[0];
                  return (
                    <li key={r.key} className={`status-${r.state}`}>
                      <span className="dot" aria-hidden="true" />
                      <span>{r.name}{last && <span className="wall-last"> · {last.label.toLowerCase()}{last.at ? ` ${wallTime(last.at)}` : ''}</span>}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {(s.data.sections ?? []).map((sec) => (
            <section key={`${sec.module}:${sec.title}`} aria-label={sec.title}>
              <h2 className="wall-h2">{sec.title}</h2>
              <ul className="wall-services">
                {sec.rows.map((r, i) => (
                  <li key={`${r.name}:${i}`} className={`svc-${r.state}`}>
                    <span className="dot" aria-hidden="true" /><span className="wall-svc-name">{r.name}</span>
                    {/* A core row (it has its own label) says its state in its text; a module's row gets the word first. */}
                    <span className="wall-svc-text">{r.state === 'ok' ? (r.label ?? SECTION_BADGE.ok[1]) : r.label ? r.text : `${SECTION_BADGE[r.state][1]}: ${r.text}`}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {extra}
        </>
      )}
    </div>
  );
}
