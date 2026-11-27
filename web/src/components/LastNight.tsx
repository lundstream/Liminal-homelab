// Item 54: last night on the overview, in sentences made by the server's code from the job history.
import { useApi } from '../hooks';
import { Link } from '../router';
import { Badge, formatDate } from './ui';

interface NightLine { kind: string; tone: 'ok' | 'warn' | 'bad' | 'info'; text: string; link: string | null }
interface NightSummary { from: string; to: string; lines: NightLine[]; quiet: boolean; headline: string }

const WORD: Record<string, string> = { patched: 'patched', rolled_back: 'rolled back', stopped: 'stopped', held: 'held back', ran: 'ran', decision: 'for you' };

export function LastNightCard() {
  const n = useApi<{ night: NightSummary }>('/api/v1/last-night', { refreshMs: 120_000 });
  const s = n.data?.night;
  if (!s) return null;
  return (
    <section className="card pad section last-night" aria-labelledby="last-night-h">
      <div className="row between">
        <h2 id="last-night-h" style={{ margin: 0 }}>Since yesterday evening</h2>
        <span className="small muted">from {formatDate(s.from)} · <Link to="/plan">the plan ahead</Link></span>
      </div>
      {s.quiet ? (
        <p className="muted" style={{ margin: '8px 0 0' }}>A quiet night: nothing was patched, rolled back or stopped, and nothing waits for you.</p>
      ) : (
        <ul className="plain-list" style={{ marginTop: 8 }}>
          {s.lines.map((l, i) => (
            <li key={i}>
              <Badge kind={l.tone === 'info' ? '' : l.tone}>{WORD[l.kind] ?? l.kind}</Badge>{' '}
              <span className="wrap-anywhere">{l.text}</span>
              {l.link && <> <Link to={l.link} className="small">open</Link></>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
