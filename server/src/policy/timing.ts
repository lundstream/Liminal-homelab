// When a schedule runs (item 16.1). Pure functions over wall-clock time in one IANA
// time zone (the installation's), so tests can fix the zone and the clock.
//
// Daylight saving (decisions D-140): a wall time that does not exist (the hour the
// clock skips in spring) runs at the moment the clock jumps; a wall time that occurs
// twice (the hour repeated in autumn) runs at its first occurrence only. A schedule
// therefore neither skips nor doubles a run at either transition.

export type Timing =
  /** No automatic runs: only "Run now". */
  | { kind: 'manual' }
  /** Once, at a local date and time ("2026-12-01T03:00"). */
  | { kind: 'once'; at: string }
  | { kind: 'daily'; time: string }
  /** Days 0 (Sunday) to 6. */
  | { kind: 'weekly'; days: number[]; time: string }
  /** Day 1 to 28, or "last" (months differ in length; 29 to 31 would skip some). */
  | { kind: 'monthly'; day: number | 'last'; time: string }
  /** Five fields: minute hour day-of-month month day-of-week. */
  | { kind: 'cron'; expr: string }
  /** The next maintenance window of each target's ring (resolved per target, not here). */
  | { kind: 'window' };

export interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function validTimeZone(tz: string): boolean {
  try {
    fmt(tz);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock time of an instant in a zone (seconds dropped). */
export function wallOf(at: Date, tz: string): Wall {
  const parts: Record<string, number> = {};
  for (const p of fmt(tz).formatToParts(at)) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  return { y: parts.year, mo: parts.month, d: parts.day, h: parts.hour === 24 ? 0 : parts.hour, mi: parts.minute };
}

/** A wall time as a sortable number (minutes in a UTC-like space). */
const wallNum = (w: Wall) => Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) / 60_000;

function offsetMinutes(at: Date, tz: string): number {
  return wallNum(wallOf(at, tz)) - Math.floor(at.getTime() / 60_000);
}

/**
 * The instant a wall time happens in a zone. Ambiguous (autumn): the first one.
 * Nonexistent (spring): the moment the clock jumps past it.
 */
export function instantOf(w: Wall, tz: string): Date {
  const target = wallNum(w);
  const guess = target * 60_000;
  const offsets = new Set([offsetMinutes(new Date(guess - 14 * 3600_000), tz), offsetMinutes(new Date(guess), tz), offsetMinutes(new Date(guess + 14 * 3600_000), tz)]);
  const valid = [...offsets].map((o) => guess - o * 60_000).filter((t) => wallNum(wallOf(new Date(t), tz)) === target).sort((a, b) => a - b);
  if (valid.length) return new Date(valid[0]);
  // In a gap: the first minute whose wall time is past the wanted one.
  let lo = guess - 14 * 3600_000;
  let hi = guess + 14 * 3600_000;
  while (hi - lo > 60_000) {
    const mid = Math.floor((lo + hi) / 2 / 60_000) * 60_000;
    if (wallNum(wallOf(new Date(mid), tz)) >= target) hi = mid;
    else lo = mid;
  }
  return new Date(hi);
}

export function parseTime(s: string): { h: number; mi: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`"${s}" is not a time like 03:00`);
  return { h: Number(m[1]), mi: Number(m[2]) };
}

export function parseLocalDateTime(s: string): Wall {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim());
  if (!m) throw new Error(`"${s}" is not a date and time like 2026-12-01T03:00`);
  const w = { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), h: Number(m[4]), mi: Number(m[5]) };
  const check = new Date(Date.UTC(w.y, w.mo - 1, w.d));
  if (check.getUTCMonth() !== w.mo - 1 || check.getUTCDate() !== w.d || w.h > 23 || w.mi > 59) throw new Error(`"${s}" is not a valid date and time`);
  return w;
}

// ---------------------------------------------------------------------------
// Cron (five fields, the usual syntax: *, a, a-b, */n, a-b/n, lists, names).
// ---------------------------------------------------------------------------
export interface Cron {
  minutes: number[];
  hours: number[];
  dom: Set<number>;
  months: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function field(src: string, name: string, min: number, max: number, names: string[] = [], nameBase = 0): { values: number[]; any: boolean } {
  const out = new Set<number>();
  const num = (t: string) => {
    const i = names.indexOf(t.toLowerCase());
    if (i >= 0) return i + nameBase;
    if (!/^\d+$/.test(t)) throw new Error(`${name}: "${t}" is not a number`);
    return Number(t);
  };
  for (const part of src.split(',')) {
    const m = /^([^/]+)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`${name}: "${part}" is not valid`);
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) throw new Error(`${name}: a step must be 1 or more`);
    let lo: number;
    let hi: number;
    if (m[1] === '*') {
      lo = min;
      hi = max;
    } else if (m[1].includes('-')) {
      const [a, b] = m[1].split('-');
      lo = num(a);
      hi = num(b);
    } else {
      lo = num(m[1]);
      hi = m[2] ? max : lo;
    }
    if (lo < min || hi > max || lo > hi) throw new Error(`${name}: ${part} is outside ${min}-${max}`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return { values: [...out].sort((a, b) => a - b), any: src === '*' };
}

export function parseCron(expr: string): Cron {
  const parts = String(expr ?? '').trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('A cron expression has five fields: minute hour day-of-month month day-of-week (for example "30 2 * * 1-5")');
  const minutes = field(parts[0], 'Minute', 0, 59);
  const hours = field(parts[1], 'Hour', 0, 23);
  const dom = field(parts[2], 'Day of month', 1, 31);
  const months = field(parts[3], 'Month', 1, 12, MONTHS, 1);
  const dowRaw = field(parts[4], 'Day of week', 0, 7, DAYS, 0);
  return {
    minutes: minutes.values, hours: hours.values, dom: new Set(dom.values), months: new Set(months.values),
    dow: new Set(dowRaw.values.map((d) => d % 7)), domAny: dom.any, dowAny: dowRaw.any,
  };
}

function cronDayMatches(c: Cron, y: number, mo: number, d: number): boolean {
  if (!c.months.has(mo)) return false;
  const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  // Vixie cron: with both day fields restricted, either may match.
  if (!c.domAny && !c.dowAny) return c.dom.has(d) || c.dow.has(dow);
  if (!c.domAny) return c.dom.has(d);
  if (!c.dowAny) return c.dow.has(dow);
  return true;
}

// ---------------------------------------------------------------------------
// Validation, next run, description.
// ---------------------------------------------------------------------------

/** A readable problem with a timing, or null. */
export function validateTiming(t: Timing): string | null {
  try {
    switch (t?.kind) {
      case 'manual':
      case 'window':
        return null;
      case 'once':
        parseLocalDateTime(t.at);
        return null;
      case 'daily':
        parseTime(t.time);
        return null;
      case 'weekly':
        parseTime(t.time);
        if (!Array.isArray(t.days) || !t.days.length || t.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return 'Pick at least one day of the week';
        return null;
      case 'monthly':
        parseTime(t.time);
        if (t.day !== 'last' && !(Number.isInteger(t.day) && t.day >= 1 && t.day <= 28)) return 'The day of the month must be 1 to 28, or the last day';
        return null;
      case 'cron':
        parseCron(t.expr);
        return null;
      default:
        return 'Unknown kind of schedule';
    }
  } catch (err) {
    return (err as Error).message;
  }
}

const lastDay = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

/** Wall times of the timing on one local date, in order. */
function wallsOnDay(t: Timing, y: number, mo: number, d: number, cron: Cron | null): Wall[] {
  const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  const at = (time: string) => {
    const { h, mi } = parseTime(time);
    return [{ y, mo, d, h, mi }];
  };
  switch (t.kind) {
    case 'daily':
      return at(t.time);
    case 'weekly':
      return t.days.includes(dow) ? at(t.time) : [];
    case 'monthly':
      return (t.day === 'last' ? d === lastDay(y, mo) : d === t.day) ? at(t.time) : [];
    case 'cron': {
      if (!cron || !cronDayMatches(cron, y, mo, d)) return [];
      const out: Wall[] = [];
      for (const h of cron.hours) for (const mi of cron.minutes) out.push({ y, mo, d, h, mi });
      return out;
    }
    default:
      return [];
  }
}

/**
 * The first run strictly after `after`, or null (manual, window, or a single time
 * already past). Searches up to about five years ahead (a cron for 29 February).
 */
export function nextRun(t: Timing, after: Date, tz: string): Date | null {
  if (t.kind === 'manual' || t.kind === 'window') return null;
  if (t.kind === 'once') {
    const at = instantOf(parseLocalDateTime(t.at), tz);
    return at.getTime() > after.getTime() ? at : null;
  }
  const cron = t.kind === 'cron' ? parseCron(t.expr) : null;
  const start = wallOf(after, tz);
  for (let i = 0; i < 1900; i++) {
    const day = new Date(Date.UTC(start.y, start.mo - 1, start.d + i));
    const y = day.getUTCFullYear();
    const mo = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    for (const w of wallsOnDay(t, y, mo, d, cron)) {
      const at = instantOf(w, tz);
      if (at.getTime() > after.getTime()) return at;
    }
  }
  return null;
}

/** Every run in (from, to], oldest first, at most `max` (for counting missed runs). */
export function runsBetween(t: Timing, from: Date, to: Date, tz: string, max = 500): Date[] {
  const out: Date[] = [];
  let cur = from;
  while (out.length < max) {
    const n = nextRun(t, cur, tz);
    if (!n || n.getTime() > to.getTime()) break;
    out.push(n);
    cur = n;
  }
  return out;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function dayList(days: number[]): string {
  const s = [...days].sort((a, b) => a - b);
  if (s.length === 7) return 'every day';
  if (s.join() === '1,2,3,4,5') return 'weekdays';
  if (s.join() === '0,6') return 'weekends';
  return s.map((d) => DAY_NAMES[d]).join(', ');
}

function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}

/** One line for lists and the schedule form. */
export function describeTiming(t: Timing): string {
  switch (t.kind) {
    case 'manual': return 'Only when you click Run now';
    case 'once': return `Once, ${t.at.replace('T', ' ')}`;
    case 'daily': return `Every day at ${t.time}`;
    case 'weekly': return `${dayList(t.days)[0].toUpperCase()}${dayList(t.days).slice(1)} at ${t.time}`;
    case 'monthly': return `Monthly on the ${t.day === 'last' ? 'last day' : ordinal(t.day)} at ${t.time}`;
    case 'cron': return `Cron "${t.expr.trim()}"`;
    case 'window': return "In the next maintenance window of each machine's ring";
    default: return 'Unknown';
  }
}

/** The installation's time zone: TZ, else the system's. */
export function systemTimeZone(env: NodeJS.ProcessEnv = process.env): string {
  const tz = env.TZ && validTimeZone(env.TZ) ? env.TZ : Intl.DateTimeFormat().resolvedOptions().timeZone;
  return tz || 'UTC';
}

/** "2026-12-01 03:00" in the zone, for lines a person reads. */
export function formatWall(at: Date, tz: string): string {
  const w = wallOf(at, tz);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${w.y}-${p(w.mo)}-${p(w.d)} ${p(w.h)}:${p(w.mi)}`;
}
