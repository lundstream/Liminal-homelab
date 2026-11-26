// New CVEs per week by severity, drawn by the app itself as SVG (item 32). Severity is ordinal, so
// it is one hue from light to dark (--sev-*), never the status colours; "no v3 rating at the
// NVD" is a neutral hatched segment. A legend names every segment, each bar has a tooltip with
// its numbers, and the same numbers are in a table: nothing is told by colour alone. The CVEs
// added to CISA's catalogue are a different measure, so they get their own small chart, not a
// second axis.
import { useState } from 'react';

export interface WorldWeek {
  start: string;
  end: string;
  total: number | null;
  counts: Record<'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW', number> | null;
  unscored: number | null;
  kev: number;
}

const SEGMENTS = [
  { key: 'CRITICAL', label: 'Critical', fill: 'var(--sev-critical)' },
  { key: 'HIGH', label: 'High', fill: 'var(--sev-high)' },
  { key: 'MEDIUM', label: 'Medium', fill: 'var(--sev-medium)' },
  { key: 'LOW', label: 'Low', fill: 'var(--sev-low)' },
  { key: 'NONE', label: 'No v3 rating at the NVD', fill: 'url(#vw-hatch)' },
] as const;

const fmtWeek = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const nice = (n: number) => { const p = 10 ** Math.floor(Math.log10(Math.max(1, n))); return Math.ceil(n / p) * p; };

/** A bar segment; the top one gets 4 px rounded corners, the others square, 2 px apart. */
function segmentPath(x: number, y: number, w: number, h: number, top: boolean) {
  if (h <= 0) return '';
  const r = top ? Math.min(4, h, w / 2) : 0;
  return `M${x},${y + h}V${y + r}${r ? `Q${x},${y} ${x + r},${y}` : ''}H${x + w - r}${r ? `Q${x + w},${y} ${x + w},${y + r}` : ''}V${y + h}Z`;
}

export function WeekChart({ weeks }: { weeks: WorldWeek[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720;
  const H = 220;
  const left = 46;
  const bottom = 22;
  const plotH = H - bottom - 8;
  const max = nice(Math.max(1, ...weeks.map((w) => w.total ?? 0)));
  const slot = (W - left) / weeks.length;
  const bw = Math.max(8, Math.min(34, slot * 0.6));
  const y = (v: number) => 8 + plotH - (v / max) * plotH;
  const values = (w: WorldWeek) => w.counts ? [w.counts.CRITICAL, w.counts.HIGH, w.counts.MEDIUM, w.counts.LOW, w.unscored ?? 0] : null;
  const tip = (w: WorldWeek) => w.counts
    ? `Week of ${fmtWeek(w.start)}: ${w.total} new CVEs. Critical ${w.counts.CRITICAL}, high ${w.counts.HIGH}, medium ${w.counts.MEDIUM}, low ${w.counts.LOW}, no v3 rating at the NVD ${w.unscored}.`
    : `Week of ${fmtWeek(w.start)}: not fetched yet.`;
  const kevMax = Math.max(1, ...weeks.map((w) => w.kev));

  return (
    <div className="vw-chart">
      {/* The order is a cue of its own, beside the colour: the legend reads in the bars' order. */}
      <ul className="vw-legend small" aria-label="Severity, from the bottom of each bar">
        <li className="muted">From the bottom:</li>
        {SEGMENTS.map((s) => (
          <li key={s.key}>
            <svg width="14" height="14" aria-hidden="true"><rect width="14" height="14" rx="3" fill={s.fill} stroke={s.key === 'NONE' ? 'var(--border-strong)' : 'none'} /></svg>
            {s.label}
          </li>
        ))}
      </ul>
      <svg viewBox={`0 0 ${W} ${H}`} className="vw-svg" role="img" aria-label={`New CVEs per week for the last ${weeks.length} weeks, by severity. The same numbers are in the table below.`}>
        <defs>
          <pattern id="vw-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="var(--sev-none)" opacity="0.35" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--sev-none)" strokeWidth="3" />
          </pattern>
        </defs>
        {[0, max / 2, max].map((t) => (
          <g key={t}>
            <line x1={left} x2={W} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth="1" />
            <text x={left - 6} y={y(t) + 4} textAnchor="end" className="vw-axis">{t.toLocaleString('en-GB')}</text>
          </g>
        ))}
        {weeks.map((w, i) => {
          const x = left + i * slot + (slot - bw) / 2;
          const v = values(w);
          let acc = 0;
          const topIndex = v ? v.reduce((last, n, k) => (n > 0 ? k : last), -1) : -1;
          return (
            <g key={w.start} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0} aria-label={tip(w)}>
              <title>{tip(w)}</title>
              <rect x={left + i * slot} y={0} width={slot} height={H - bottom} fill="transparent" />
              {hover === i && <rect x={left + i * slot + 1} y={4} width={slot - 2} height={H - bottom - 4} rx="4" fill="var(--surface-2)" />}
              {v ? v.map((n, k) => {
                if (n <= 0) return null;
                const y0 = y(acc + n);
                const h = y(acc) - y0 - (acc > 0 ? 2 : 0);
                acc += n;
                return <path key={k} d={segmentPath(x, y0, bw, h, k === topIndex)} fill={SEGMENTS[k].fill} stroke={k === 4 ? 'var(--border-strong)' : 'none'} strokeWidth={k === 4 ? 1 : 0} />;
              }) : <text x={x + bw / 2} y={y(0) - 6} textAnchor="middle" className="vw-axis">–</text>}
              {(i % (weeks.length > 8 ? 2 : 1) === 0 || i === weeks.length - 1) && (
                <text x={x + bw / 2} y={H - 6} textAnchor="middle" className="vw-axis">{fmtWeek(w.start)}</text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && <p className="small vw-hover" aria-live="polite">{tip(weeks[hover])}</p>}

      <h3>Added to CISA's catalogue of known exploited vulnerabilities</h3>
      <svg viewBox={`0 0 ${W} 74`} className="vw-svg" role="img" aria-label="CVEs added to the known-exploited catalogue each week. The same numbers are in the table below.">
        <line x1={left} x2={W} y1={60} y2={60} stroke="var(--border)" />
        {weeks.map((w, i) => {
          const x = left + i * slot + (slot - bw) / 2;
          const h = (w.kev / kevMax) * 40;
          return (
            <g key={w.start}>
              <title>{`Week of ${fmtWeek(w.start)}: ${w.kev} added to the catalogue`}</title>
              {w.kev > 0 && <path d={segmentPath(x, 60 - h, bw, h, true)} fill="var(--mark)" />}
              {w.kev > 0 && <text x={x + bw / 2} y={60 - h - 4} textAnchor="middle" className="vw-axis">{w.kev}</text>}
            </g>
          );
        })}
      </svg>

      <details className="small">
        <summary>The same numbers as a table</summary>
        <div className="table-wrap">
          <table className="small">
            <thead><tr><th>Week of</th><th className="right">All</th><th className="right">Critical</th><th className="right">High</th><th className="right">Medium</th><th className="right">Low</th><th className="right">No v3 rating</th><th className="right">Known exploited, added</th></tr></thead>
            <tbody>
              {[...weeks].reverse().map((w) => (
                <tr key={w.start}>
                  <td className="nowrap">{fmtWeek(w.start)} to {fmtWeek(w.end)}</td>
                  <td className="right">{w.total ?? '–'}</td>
                  <td className="right">{w.counts?.CRITICAL ?? '–'}</td>
                  <td className="right">{w.counts?.HIGH ?? '–'}</td>
                  <td className="right">{w.counts?.MEDIUM ?? '–'}</td>
                  <td className="right">{w.counts?.LOW ?? '–'}</td>
                  <td className="right">{w.unscored ?? '–'}</td>
                  <td className="right">{w.kev}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
