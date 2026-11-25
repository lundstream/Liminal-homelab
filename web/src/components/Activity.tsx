// The overview's history (item 22): a 14-day activity strip, and the cards that
// loaded modules contribute. Every mark has a shape and a word, never colour alone;
// each leads to its job or its findings.
import { Link } from '../router';
import { Badge, formatDate } from './ui';

export type ActivityKind = 'patched' | 'ran' | 'installed' | 'rolled_back' | 'failed' | 'held' | 'findings' | 'approval';
export interface ActivityMark { key: string; kind: ActivityKind; at: string; label: string; link: string; count?: number; severity?: string }
export interface ActivityData { from: string; to: string; days: Array<{ day: string; marks: ActivityMark[] }>; totals: Record<ActivityKind, number> }

const KINDS: Array<{ kind: ActivityKind; glyph: string; word: string; plural: string }> = [
  { kind: 'patched', glyph: '✓', word: 'patched', plural: 'patched' },
  // Item 16.5: scheduled scripts and software installs, each with its own shape.
  { kind: 'ran', glyph: '▶', word: 'script ran', plural: 'scripts ran' },
  { kind: 'installed', glyph: '⇩', word: 'installed or removed', plural: 'installed or removed' },
  { kind: 'rolled_back', glyph: '↺', word: 'rolled back', plural: 'rolled back' },
  { kind: 'failed', glyph: '✕', word: 'failed or stopped', plural: 'failed or stopped' },
  { kind: 'held', glyph: '‖', word: 'held back', plural: 'held back' },
  { kind: 'findings', glyph: '◆', word: 'new findings', plural: 'new findings' },
  { kind: 'approval', glyph: '?', word: 'approval', plural: 'approvals' },
];
const GLYPH = Object.fromEntries(KINDS.map((k) => [k.kind, k.glyph])) as Record<ActivityKind, string>;
const MAX_PER_DAY = 5;

function dayLabel(day: string) {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return { weekday: date.toLocaleDateString(undefined, { weekday: 'short' }), num: d, full: date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }) };
}

export function ActivityStrip({ data }: { data: ActivityData }) {
  const today = data.days[data.days.length - 1]?.day;
  const summary = KINDS.filter((k) => data.totals[k.kind]).map((k) => `${data.totals[k.kind]} ${data.totals[k.kind] === 1 && k.kind === 'approval' ? k.word : k.plural}`);
  return (
    <section className="card pad section activity" aria-labelledby="activity-title">
      <div className="row between">
        <h2 id="activity-title" style={{ margin: 0 }}>Activity</h2>
        <span className="small muted">{summary.length ? `Last ${data.days.length} days: ${summary.join(', ')}` : `Nothing happened in the last ${data.days.length} days`}</span>
      </div>
      <ol className="activity-strip">
        {data.days.map((d) => {
          const l = dayLabel(d.day);
          const shown = d.marks.slice(0, MAX_PER_DAY);
          const rest = d.marks.length - shown.length;
          return (
            <li key={d.day} className={`activity-day${d.day === today ? ' today' : ''}`} aria-label={`${l.full}: ${d.marks.length ? d.marks.map((m) => m.label).join('; ') : 'nothing'}`}>
              <div className="activity-date" aria-hidden="true"><span>{l.weekday}</span><strong>{l.num}</strong></div>
              <div className="activity-marks">
                {shown.map((m) => (
                  <Link key={m.key} to={m.link} className={`activity-mark mark-${m.kind}${m.severity ? ` sev-${m.severity.toLowerCase()}` : ''}`} title={m.label}>
                    <span aria-hidden="true">{GLYPH[m.kind]}</span>
                    {m.count && m.count > 1 ? <span className="activity-count">{m.count}</span> : null}
                    <span className="sr-only">{m.label}</span>
                  </Link>
                ))}
                {rest > 0 && <Link to="/jobs" className="activity-more" title={`${rest} more on ${l.full}`}>+{rest}</Link>}
              </div>
            </li>
          );
        })}
      </ol>
      <ul className="activity-legend small muted" aria-label="What the marks mean">
        {KINDS.map((k) => <li key={k.kind}><span className={`activity-mark static mark-${k.kind}`} aria-hidden="true">{k.glyph}</span> {k.word}</li>)}
      </ul>
    </section>
  );
}

export interface OverviewCardView {
  module: string; moduleName: string; title: string; tone: 'ok' | 'info' | 'warning' | 'critical';
  headline: string; detail: string | null; action: string | null; link: { label: string; to: string } | null; at: string | null;
}

const TONE: Record<OverviewCardView['tone'], { badge: string; word: string }> = {
  ok: { badge: 'ok', word: 'all clear' },
  info: { badge: 'info', word: 'note' },
  warning: { badge: 'warn', word: 'needs a look' },
  critical: { badge: 'bad', word: 'urgent' },
};

/** Cards from modules that are switched on; nothing at all when none is. */
export function ModuleCards({ cards }: { cards: OverviewCardView[] }) {
  if (!cards.length) return null;
  return (
    <div className="stack section">
      {cards.map((c) => (
        <section key={`${c.module}:${c.title}`} className={`card pad module-card tone-${c.tone}`} aria-label={`${c.title} (${c.moduleName})`}>
          <div className="row between">
            <div className="row" style={{ gap: 8 }}>
              <h2 style={{ margin: 0 }}>{c.title}</h2>
              <Badge kind={TONE[c.tone].badge}>{TONE[c.tone].word}</Badge>
            </div>
            {c.at && <span className="small muted">{formatDate(c.at)}</span>}
          </div>
          <p className="module-card-headline">{c.headline}</p>
          {c.detail && <p className="muted">{c.detail}</p>}
          {c.action && <p><strong>Suggested:</strong> {c.action}</p>}
          <div className="row between small">
            {c.link ? <Link to={c.link.to}>{c.link.label}</Link> : <span />}
            <span className="faint">from the {c.moduleName} module</span>
          </div>
        </section>
      ))}
    </div>
  );
}
