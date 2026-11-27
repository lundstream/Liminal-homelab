// Item 54: the plan ahead. The next 14 days as the planner would really go through them (GET /api/v1/plan, made by
// the planner's own decision code): each maintenance window with what it would patch and why, scheduled scripts and
// installs, approvals that wait, deadlines that pass, certificates that expire. A two-week calendar first (on a wide
// screen), then the same as a list by day.
import { useApi } from '../hooks';
import { Link } from '../router';
import { Badge, ErrorNote } from '../components/ui';
import type { PageProps } from '../components/Shell';

interface PlanMachine { targetId: string; name: string; updates: number; why: string; knownExploited: string[]; dryRunFirst: boolean; approval: boolean; skip: string | null }
interface PlanEntry { at: string; until: string | null; kind: 'window' | 'schedule' | 'approval' | 'deadline' | 'certificate'; title: string; machines?: PlanMachine[]; members?: number; lines?: string[]; link: string | null; covered?: boolean }
/** A window where nothing is due: folded into one line per day. */
const idle = (e: PlanEntry) => e.kind === 'window' && !(e.machines ?? []).length;
const ringOf = (e: PlanEntry) => e.title.replace(/^Ring /, '').replace(/: maintenance window$/, '');
interface PlanAhead { from: string; to: string; timeZone: string; entries: PlanEntry[]; assumptions: string[]; errors: string[] }

const KIND: Record<PlanEntry['kind'], [string, string]> = {
  window: ['info', 'window'], schedule: ['', 'schedule'], approval: ['warn', 'approval'], deadline: ['bad', 'deadline'], certificate: ['warn', 'certificate'],
};
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const dayName = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/** What an entry does, in a few words, for the calendar's cells. */
function chip(e: PlanEntry): string {
  if (e.kind === 'window') {
    const act = (e.machines ?? []).filter((m) => !m.skip);
    return act.length ? `${time(e.at)} patch ${act.map((m) => m.name).join(', ')}` : `${time(e.at)} window, nothing due`;
  }
  return `${e.kind === 'approval' ? '' : `${time(e.at)} `}${e.title}`;
}

export function PlanPage(_props: PageProps) {
  const p = useApi<{ plan: PlanAhead }>('/api/v1/plan', { refreshMs: 120_000 });
  const plan = p.data?.plan;
  const start = plan ? new Date(plan.from) : new Date();
  const days = Array.from({ length: 14 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const byDay = new Map<string, PlanEntry[]>();
  for (const e of plan?.entries ?? []) byDay.set(dayKey(new Date(e.at)), [...(byDay.get(dayKey(new Date(e.at))) ?? []), e]);
  const busy = (plan?.entries ?? []).filter((e) => e.kind !== 'window' || (e.machines ?? []).length > 0);
  return (
    <>
      <h1>Plan</h1>
      <p className="muted small">
        The next 14 days, as the planner would go through them: each maintenance window with what it would patch and why, scheduled
        scripts and installs, approvals that wait, deadlines that pass and certificates that expire. Made by the same code that makes the
        jobs, from what the app knows now; it changes nothing. Times in your browser&apos;s time zone{plan ? `; the app plans in ${plan.timeZone}` : ''}.
      </p>
      <ErrorNote error={p.error} />
      {plan?.errors.length ? <div className="alert warn small">Part of the plan could not be read: {plan.errors.join('; ')}</div> : null}
      {plan && (
        <>
          <div className="plan-cal" aria-hidden="true">
            {days.map((d, i) => {
              const all = byDay.get(dayKey(d)) ?? [];
              const list = all.filter((e) => !idle(e));
              const quiet = all.filter(idle);
              return (
                <div key={i} className={`plan-day${i === 0 ? ' today' : ''}`}>
                  <div className="plan-day-head">{dayName(d)}</div>
                  {list.slice(0, 4).map((e, j) => (
                    <div key={j} className={`plan-chip plan-${e.kind}${e.kind === 'window' && !(e.machines ?? []).some((m) => !m.skip) ? ' idle' : ''}${e.covered ? ' covered' : ''}`} title={e.title}>{chip(e)}</div>
                  ))}
                  {list.length > 4 && <div className="faint small">+{list.length - 4} more</div>}
                  {quiet.length > 0 && <div className="plan-chip plan-window idle">{quiet.length === 1 ? '1 window' : `${quiet.length} windows`}, nothing due</div>}
                </div>
              );
            })}
          </div>
          {!busy.length && (
            <div className="card pad section">
              <p style={{ margin: 0 }}>Nothing is planned in the next 14 days.</p>
              <p className="muted small" style={{ margin: '6px 0 0' }}>
                Machines are patched in the maintenance windows of their ring. Put a machine in a ring under <Link to="/rings">Rings and windows</Link>;
                its pending updates then show here in the window that would patch them. Scripts and installs on a schedule show here too.
              </p>
            </div>
          )}
          <ol className="plan-list">
            {quietRuns(days, byDay).map((run) => {
              if (run.quiet) {
                // Item 60e: days on which nothing is planned take one short line together, not a block each.
                const first = run.days[0];
                const last = run.days[run.days.length - 1];
                const from = first.i === 0 ? (run.days.length === 1 ? `Today, ${dayName(first.d)}` : 'Today') : dayName(first.d);
                const span = run.days.length === 1 ? from : `${from} to ${dayName(last.d)}`;
                const rings = [...new Set(run.days.flatMap((x) => x.idle.map((e) => `${ringOf(e)} at ${time(e.at)}`)))];
                return (
                  <li key={first.i} className="plan-quiet-days small muted">
                    {span}: nothing planned{rings.length > 0 && <> (windows with nothing due: {rings.join(', ')})</>}.
                  </li>
                );
              }
              const { d, i, list, idle: quiet } = run.days[0];
              return (
                <li key={i}>
                  <h2>{i === 0 ? `Today, ${dayName(d)}` : dayName(d)}</h2>
                  <ul className="plain-list">
                    {list.map((e, j) => <Entry key={j} e={e} />)}
                  </ul>
                  {quiet.length > 0 && <p className="small muted plan-quiet">Windows with nothing due: {quiet.map((e) => `${ringOf(e)} at ${time(e.at)}`).join(', ')}.</p>}
                </li>
              );
            })}
          </ol>
          <div className="small faint section">
            <p style={{ marginBottom: 4 }}>The plan assumes:</p>
            <ul style={{ margin: 0 }}>{plan.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
          </div>
        </>
      )}
    </>
  );
}

interface PlanDay { d: Date; i: number; list: PlanEntry[]; idle: PlanEntry[] }
/** The 14 days as runs: each day with something planned on its own, and days in a row with nothing planned together. */
export function quietRuns(days: Date[], byDay: Map<string, PlanEntry[]>): Array<{ quiet: boolean; days: PlanDay[] }> {
  const runs: Array<{ quiet: boolean; days: PlanDay[] }> = [];
  days.forEach((d, i) => {
    const all = byDay.get(dayKey(d)) ?? [];
    const day = { d, i, list: all.filter((e) => !idle(e)), idle: all.filter(idle) };
    const quiet = day.list.length === 0;
    const last = runs[runs.length - 1];
    if (quiet && last?.quiet) last.days.push(day);
    else runs.push({ quiet, days: [day] });
  });
  return runs;
}

function Entry({ e }: { e: PlanEntry }) {
  const [kind, word] = e.covered ? ['', 'deadline'] : KIND[e.kind];
  const act = (e.machines ?? []).filter((m) => !m.skip);
  const skipped = (e.machines ?? []).filter((m) => m.skip);
  return (
    <li className="card pad plan-entry">
      <div className="row between">
        <span>
          <Badge kind={kind}>{word}</Badge>{' '}
          <span className="mono small">{e.kind === 'approval' ? 'now' : `${time(e.at)}${e.until ? `–${time(e.until)}` : ''}`}</span>{' '}
          <strong>{e.link ? <Link to={e.link}>{e.title}</Link> : e.title}</strong>
        </span>
      </div>
      {e.kind === 'window' && !act.length && !skipped.length && <p className="muted small" style={{ margin: '4px 0 0' }}>Nothing is due for its {e.members} machine{e.members === 1 ? '' : 's'} by then.</p>}
      {act.length > 0 && (
        <ul className="plan-machines">
          {act.map((m) => (
            <li key={m.targetId}>
              <Link to={`/machines/${m.targetId}`}><b>{m.name}</b></Link>: {m.updates} update{m.updates === 1 ? '' : 's'}, because {m.why}.
              {m.knownExploited.length > 0 && <> <Badge kind="bad">known exploited</Badge></>}
              {m.dryRunFirst && <span className="muted"> A dry run first, then the patch in the same window.</span>}
              {m.approval && <span className="muted"> It waits for your approval before it runs.</span>}
            </li>
          ))}
        </ul>
      )}
      {skipped.length > 0 && (
        <ul className="plan-machines">
          {skipped.map((m) => <li key={m.targetId} className="muted"><Link to={`/machines/${m.targetId}`}>{m.name}</Link>: due, but no job here: {m.skip}.</li>)}
        </ul>
      )}
      {e.lines?.map((l) => <p key={l} className="muted small" style={{ margin: '4px 0 0' }}>{l}</p>)}
    </li>
  );
}
