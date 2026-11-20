// Reduction before any model sees the data (item 13b): every line becomes a
// pattern (timestamps, ids, addresses and counters stripped), identical patterns
// are grouped with their count, first and last time and two raw examples, regular
// intervals are detected, and each pattern is compared with the previous days.
import crypto from 'node:crypto';
import type { LogLine } from '../api';
import type { Pattern, Trend } from './types';

const RULES: Array<[RegExp, string]> = [
  // Leading timestamps in the common formats.
  [/^\s*\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?\s*/, ''],
  [/^\s*[A-Z][a-z]{2}\s+\d{1,2}\s\d\d:\d\d:\d\d\s*/, ''],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  [/\b(?:[0-9a-f]{2}:){5}[0-9a-f]{2}\b/gi, '<mac>'],
  [/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, '<ip>'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<ip>'],
  [/\b0x[0-9a-f]+\b/gi, '<hex>'],
  [/\b[0-9a-f]{12,}\b/gi, '<hex>'],
  [/\b\d\d:\d\d:\d\d(?:\.\d+)?\b/g, '<time>'],
  [/\b\d+(?:\.\d+)?\b/g, '<n>'],
  [/\s+/g, ' '],
];

export function normalise(text: string): string {
  let t = text;
  for (const [re, rep] of RULES) t = t.replace(re, rep);
  return t.trim().slice(0, 500);
}

export const patternId = (source: string, pattern: string) =>
  crypto.createHash('sha256').update(`${source}\u0000${pattern}`).digest('hex').slice(0, 12);

const LEVEL_RANK: Record<string, number> = { critical: 3, error: 2, warning: 1 };
const worse = (a: string, b: string) => ((LEVEL_RANK[b] ?? 0) > (LEVEL_RANK[a] ?? 0) ? b : a);

/** "every 5 minutes" for regular intervals: at least 4 lines, 80 % of gaps within 15 % of the median. */
export function detectInterval(times: number[]): { seconds: number; text: string } | null {
  if (times.length < 4) return null;
  const sorted = [...times].sort((a, b) => a - b);
  const gaps = sorted.slice(1).map((t, i) => (t - sorted[i]) / 1000).filter((g) => g > 0);
  if (gaps.length < 3) return null;
  const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  if (median < 30) return null;
  const close = gaps.filter((g) => Math.abs(g - median) <= median * 0.15).length;
  if (close / gaps.length < 0.8) return null;
  return { seconds: Math.round(median), text: describeSeconds(median) };
}

function describeSeconds(s: number): string {
  const nice = (n: number, unit: string) => `every ${n === 1 ? '' : `${n} `}${unit}${n === 1 ? '' : 's'}`;
  if (s >= 3600 * 0.95) return nice(Math.round(s / 3600), 'hour');
  if (s >= 60 * 0.95) return nice(Math.round(s / 60), 'minute');
  return nice(Math.round(s), 'second');
}

/** Counts of the previous days, newest first: patternId -> count per day. */
export type History = Array<Map<string, number>>;

export function trendOf(id: string, count: number, history: History): { trend: Trend; previousAverage: number | null } {
  const seen = history.map((d) => d.get(id)).filter((c): c is number => c !== undefined && c > 0);
  if (!seen.length) return { trend: count > 0 ? 'new' : 'stopped', previousAverage: null };
  const avg = seen.reduce((a, b) => a + b, 0) / seen.length;
  if (count === 0) return { trend: 'stopped', previousAverage: avg };
  return { trend: count > Math.max(avg * 2, avg + 10) ? 'increased' : 'unchanged', previousAverage: Math.round(avg * 10) / 10 };
}

/** Lines to patterns, compared with the previous days. Stopped patterns of the day before are included with count 0. */
export function reduce(lines: LogLine[], history: History, previousDay?: Pattern[]): Pattern[] {
  const groups = new Map<string, { source: string; pattern: string; level: string; count: number; times: number[]; first: string | null; last: string | null; examples: string[] }>();
  for (const l of lines) {
    const pattern = normalise(l.text);
    if (!pattern) continue;
    const id = patternId(l.source, pattern);
    let g = groups.get(id);
    if (!g) {
      g = { source: l.source, pattern, level: l.level ?? 'warning', count: 0, times: [], first: null, last: null, examples: [] };
      groups.set(id, g);
    }
    g.count++;
    g.level = worse(g.level, l.level ?? 'warning');
    if (l.ts) {
      const t = Date.parse(l.ts);
      if (Number.isFinite(t)) g.times.push(t);
      if (!g.first || l.ts < g.first) g.first = l.ts;
      if (!g.last || l.ts > g.last) g.last = l.ts;
    }
    const example = l.text.slice(0, 500);
    if (g.examples.length < 2 && !g.examples.includes(example)) g.examples.push(example);
  }

  const out: Pattern[] = [];
  for (const [id, g] of groups) {
    const iv = detectInterval(g.times);
    const t = trendOf(id, g.count, history);
    out.push({
      id, source: g.source, pattern: g.pattern, level: g.level, count: g.count, firstSeen: g.first, lastSeen: g.last,
      examples: g.examples, interval: iv?.text ?? null, intervalSeconds: iv?.seconds ?? null, trend: t.trend, previousAverage: t.previousAverage,
    });
  }
  for (const p of previousDay ?? []) {
    if (p.count === 0 || groups.has(p.id)) continue;
    const t = trendOf(p.id, 0, history);
    out.push({ ...p, count: 0, firstSeen: null, lastSeen: null, interval: null, intervalSeconds: null, trend: 'stopped', previousAverage: t.previousAverage });
  }
  return sortPatterns(out);
}

const TREND_RANK: Record<Trend, number> = { new: 3, increased: 2, unchanged: 1, stopped: 0 };

/** Most important first: level, then new and increased, then count. */
export function sortPatterns(ps: Pattern[]): Pattern[] {
  return ps.sort((a, b) => (LEVEL_RANK[b.level] ?? 0) - (LEVEL_RANK[a.level] ?? 0)
    || TREND_RANK[b.trend] - TREND_RANK[a.trend]
    || b.count - a.count
    || a.id.localeCompare(b.id));
}
