// Reports written with a language model (item 33). A report on demand, a schedule for mail, the
// list, and one report: the model's paragraphs with each cited fact linked to where it is checked,
// and the app's own lists under them. Always marked as written by a language model.
import { useState } from 'react';
import { api } from '../../api';
import { useAction, useApi } from '../../hooks';
import { Badge, ErrorNote, formatDate, TimeAgo } from '../../components/ui';
import { Link } from '../../router';
import type { ModulePageProps } from '../index';

type SectionKey = 'patched' | 'rolled_back' | 'waiting' | 'unpatched';
interface Fact { id: string; section: SectionKey; text: string; link: string }
interface Report {
  id: string; createdAt: string; from: string; to: string; trigger: string; state: 'done' | 'dropped' | 'failed'; model: string | null; kind: string | null;
  summary: string; sections: Array<{ key: SectionKey; title: string; text: string }>; facts: Fact[]; problems: string[]; attempts: number; mailed: boolean;
}
interface Overview {
  settings: { schedule: 'off' | 'daily' | 'weekly'; day: number; hour: number };
  model: { kind: string; model: string; local: boolean } | null;
  vulnWatch: boolean;
  writing: boolean;
  reports: Array<{ id: string; createdAt: string; from: string; to: string; trigger: string; state: string; model: string | null; mailed: boolean; problems: number }>;
}

const BASE = '/api/v1/modules/reports';
const TITLES: Record<SectionKey, string> = { patched: 'What was patched', rolled_back: 'What was rolled back, and why', waiting: 'What waits for you', unpatched: 'What is unpatched' };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STATE_KIND: Record<string, string> = { done: 'ok', dropped: 'warn', failed: 'bad' };

/** The model's text with each [F3] as a link to where that fact is checked. */
function Cited({ text, facts }: { text: string; facts: Map<string, Fact> }) {
  const parts = text.split(/(\[F\d+\])/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\[(F\d+)\]$/.exec(p);
        const f = m ? facts.get(m[1]) : undefined;
        return f ? <Link key={i} to={f.link} className="report-cite" title={f.text}>{f.id}</Link> : <span key={i}>{p}</span>;
      })}
    </>
  );
}

function ReportView({ id }: { id: string }) {
  const r = useApi<{ report: Report }>(`${BASE}/reports/${id}`);
  if (!r.data) return <ErrorNote error={r.error} />;
  const rep = r.data.report;
  const facts = new Map(rep.facts.map((f) => [f.id, f]));
  return (
    <div className="card pad section report">
      <div className="row between">
        <h2 style={{ margin: 0 }}>{formatDate(rep.from)} to {formatDate(rep.to)}</h2>
        <Badge kind={STATE_KIND[rep.state]}>{rep.state === 'done' ? (rep.mailed ? 'kept, mailed' : 'kept') : rep.state}</Badge>
      </div>
      {rep.state === 'done' ? (
        <>
          <div className="alert info small report-mark">
            <strong>Written by a language model: {rep.model}</strong> ({rep.kind}). The facts under each paragraph come from the app; the model wrote only
            the paragraphs, and the app checked that they name no number, machine or CVE that is not in the facts. Each reference links to where it can be
            checked.{rep.attempts > 1 ? ' The model\'s first answer broke that rule and was corrected once.' : ''}
          </div>
          <p className="report-summary"><Cited text={rep.summary} facts={facts} /></p>
        </>
      ) : (
        <div className="alert warn small">
          {rep.state === 'dropped' ? 'Dropped: the model brought in something that is not in the app\'s facts, also after one correction, so nothing of it is shown or mailed.' : 'Not written.'}
          <ul style={{ margin: '6px 0 0' }}>{rep.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </div>
      )}
      {(Object.keys(TITLES) as SectionKey[]).map((key) => {
        const list = rep.facts.filter((f) => f.section === key);
        if (!list.length) return null;
        const prose = rep.state === 'done' ? rep.sections.find((s) => s.key === key)?.text : undefined;
        return (
          <section key={key} className="report-section">
            <h3>{TITLES[key]}</h3>
            {prose && <p><Cited text={prose} facts={facts} /></p>}
            <ul className="small report-facts">
              {list.map((f) => <li key={f.id}><span className="mono faint">{f.id}</span> <Link to={f.link}>{f.text}</Link></li>)}
            </ul>
          </section>
        );
      })}
      {!rep.facts.length && <p className="muted">Nothing happened in this period and nothing waits for you.</p>}
    </div>
  );
}

export function ReportsPage(_props: ModulePageProps) {
  const o = useApi<Overview>(`${BASE}/overview`, { refreshMs: 5_000 });
  const [open, setOpen] = useState<string | null>(null);
  const act = useAction();
  const [schedule, setSchedule] = useState<Overview['settings'] | null>(null);
  if (!o.data) return <ErrorNote error={o.error} />;
  const d = o.data;
  const s = schedule ?? d.settings;
  const write = async (days: number) => { if (await act.run(() => api.post(`${BASE}/write`, { days }))) o.reload(); };
  const saveSchedule = async () => { if (await act.run(() => api.put(`${BASE}/settings`, s))) { setSchedule(null); o.reload(); } };
  const shown = open ?? (d.reports[0]?.id ?? null);

  return (
    <>
      <h1>Reports</h1>
      <ErrorNote error={act.error} />
      <div className="card pad section">
        <p className="small" style={{ marginTop: 0 }}>
          A report says what was patched, what was rolled back and why, what waits for you{d.vulnWatch ? ', and what is unpatched' : ''}. The app gathers the facts;
          a language model writes the paragraphs around them; the app checks every number, machine and CVE in them against the facts and drops a report that
          brings in anything else.{!d.vulnWatch && ' With the vulnerability watch on, it also says what is unpatched.'}
        </p>
        {d.model
          ? <p className="small muted">Model: <strong>{d.model.model}</strong> ({d.model.kind}){d.model.local ? ', on your own network' : ', outside your network'}. Set in <Link to="/settings#llm">Settings, Language model</Link>.</p>
          : <div className="alert warn small">No language model yet: set one in <Link to="/settings#llm">Settings, Language model</Link>.</div>}
        <div className="row" style={{ gap: 8 }}>
          <button className="primary" onClick={() => write(7)} disabled={!d.model || d.writing || act.busy}>{d.writing ? 'Writing…' : 'Write a report of the last 7 days'}</button>
          <button onClick={() => write(1)} disabled={!d.model || d.writing || act.busy}>Of the last day</button>
        </div>
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <label className="small" htmlFor="report-schedule" style={{ margin: 0 }}>By mail</label>
          <select id="report-schedule" aria-label="Schedule" value={s.schedule} onChange={(e) => setSchedule({ ...s, schedule: e.target.value as Overview['settings']['schedule'] })} style={{ width: 'auto' }}>
            <option value="off">never</option><option value="daily">every day</option><option value="weekly">every week</option>
          </select>
          {s.schedule === 'weekly' && (
            <select aria-label="Day" value={s.day} onChange={(e) => setSchedule({ ...s, day: Number(e.target.value) })} style={{ width: 'auto' }}>
              {DAYS.map((x, i) => <option key={x} value={i}>{x}</option>)}
            </select>
          )}
          {s.schedule !== 'off' && (
            <select aria-label="Hour" value={s.hour} onChange={(e) => setSchedule({ ...s, hour: Number(e.target.value) })} style={{ width: 'auto' }}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
            </select>
          )}
          {schedule && <button className="small" onClick={saveSchedule} disabled={act.busy}>Save</button>}
        </div>
      </div>

      {shown && <ReportView key={shown} id={shown} />}

      <div className="card table-wrap section">
        <table>
          <thead><tr><th>Period</th><th>Written</th><th>By</th><th>State</th><th /></tr></thead>
          <tbody>
            {d.reports.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{formatDate(r.from)} to {formatDate(r.to)}</td>
                <td className="nowrap"><TimeAgo value={r.createdAt} /> ({r.trigger === 'schedule' ? 'scheduled' : 'by you'})</td>
                <td className="mono small">{r.model ?? '–'}</td>
                <td><Badge kind={STATE_KIND[r.state]}>{r.state}{r.mailed ? ', mailed' : ''}</Badge></td>
                <td className="right"><button className="small" onClick={() => setOpen(r.id)} disabled={shown === r.id}>Show</button></td>
              </tr>
            ))}
            {!d.reports.length && <tr><td colSpan={5} className="empty">No report yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
