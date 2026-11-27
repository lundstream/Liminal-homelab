// Ring policy (item 6). Pure functions: given a ring, the pending updates of a
// subject (target or container) and the time, decide what is due, what waits for
// its delay, what is overdue, and when the next maintenance window opens. The job
// engine (item 7) turns "due" into jobs; nothing here talks to a target.

export type RingMode = 'automatic' | 'approve';

export interface MaintenanceWindow {
  /** Days of the week, 0 = Sunday. Empty = every day. */
  days: number[];
  /** Local time "HH:MM" (the server's TZ). */
  start: string;
  durationMinutes: number;
}

export interface RingPolicy {
  id: string;
  name: string;
  delayDays: number;
  deadlineDays: number;
  mode: RingMode;
  window: MaintenanceWindow;
  sortOrder: number;
  /** Item 47: updates that fix a known exploited vulnerability skip the waiting days. */
  fastKev?: boolean;
}

export interface PendingForPolicy {
  id: string;
  name: string;
  security: boolean;
  firstSeenAt: Date;
  /** Item 47: it fixes a CVE in CISA's catalogue of known exploited vulnerabilities. */
  kev?: boolean;
}

export type PolicyStatus =
  | 'no_ring'        // not patched automatically until the owner assigns a ring
  | 'excluded'       // excluded with a reason
  | 'up_to_date'
  | 'waiting'        // updates exist but their ring delay has not passed
  | 'due'            // updates are due; they run in the next window
  | 'overdue'        // at least one update is past its deadline
  | 'held';          // the only pending updates are held back after a rollback

export interface PolicyEvaluation {
  status: PolicyStatus;
  due: PendingForPolicy[];
  waiting: PendingForPolicy[];
  overdue: PendingForPolicy[];
  /** Exact versions held back after a rollback; never due until the owner releases them. */
  held: PendingForPolicy[];
  /** When the earliest waiting update becomes due. */
  nextDueAt: Date | null;
  /** The earliest deadline among pending updates. */
  deadline: Date | null;
  /** The window in which due updates will run (now if inside one). */
  nextWindowStart: Date | null;
  inWindow: boolean;
  approvalRequired: boolean;
}

const DAY = 86400_000;

function parseHm(s: string): { h: number; m: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error(`Invalid time "${s}"`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`Invalid time "${s}"`);
  return { h, m: min };
}

export function validateWindow(w: MaintenanceWindow): string | null {
  try {
    parseHm(w.start);
  } catch (e) {
    return (e as Error).message;
  }
  if (!Array.isArray(w.days) || w.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return 'Days must be 0 (Sunday) to 6';
  if (!Number.isInteger(w.durationMinutes) || w.durationMinutes < 15 || w.durationMinutes > 24 * 60) return 'Duration must be 15 minutes to 24 hours';
  return null;
}

/** Start of the window that contains `at`, or null when `at` is outside every window. */
export function windowContaining(w: MaintenanceWindow, at: Date): Date | null {
  const { h, m } = parseHm(w.start);
  // A window can start the day before and run past midnight.
  for (const back of [0, 1]) {
    const start = new Date(at.getFullYear(), at.getMonth(), at.getDate() - back, h, m, 0, 0);
    if (w.days.length && !w.days.includes(start.getDay())) continue;
    const end = start.getTime() + w.durationMinutes * 60_000;
    if (at.getTime() >= start.getTime() && at.getTime() < end) return start;
  }
  return null;
}

/** The next window start at or after `after` (or the window `after` is inside). */
export function nextWindowStart(w: MaintenanceWindow, after: Date): Date {
  const inside = windowContaining(w, after);
  if (inside) return inside;
  const { h, m } = parseHm(w.start);
  for (let i = 0; i < 8; i++) {
    const d = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i, h, m, 0, 0);
    if (d.getTime() < after.getTime()) continue;
    if (w.days.length && !w.days.includes(d.getDay())) continue;
    return d;
  }
  throw new Error('No window in the next week: check the window days');
}

export function dueAt(u: PendingForPolicy, ring: RingPolicy): Date {
  // Item 47 (D-209): with the ring's setting on, a known exploited fix goes in the next window; the
  // deadline, the window, the safety net and an approval the ring asks for all stay.
  return new Date(u.firstSeenAt.getTime() + (ring.fastKev && u.kev ? 0 : ring.delayDays) * DAY);
}

export function deadlineOf(u: PendingForPolicy, ring: RingPolicy): Date {
  return new Date(u.firstSeenAt.getTime() + ring.deadlineDays * DAY);
}

export function evaluate(input: {
  ring: RingPolicy | null;
  excluded: boolean;
  updates: PendingForPolicy[];
  /** Updates held back after a rollback (item 18b); reported, never due. */
  held?: PendingForPolicy[];
  now: Date;
}): PolicyEvaluation {
  const { ring, updates, now } = input;
  const held = input.held ?? [];
  const empty: PolicyEvaluation = {
    status: 'up_to_date', due: [], waiting: [], overdue: [], held, nextDueAt: null, deadline: null,
    nextWindowStart: null, inWindow: false, approvalRequired: false,
  };
  if (input.excluded) return { ...empty, status: 'excluded' };
  if (!ring) return { ...empty, status: 'no_ring' };
  if (!updates.length) return { ...empty, status: held.length ? 'held' : 'up_to_date' };

  const due = updates.filter((u) => dueAt(u, ring) <= now);
  const waiting = updates.filter((u) => dueAt(u, ring) > now);
  const overdue = updates.filter((u) => deadlineOf(u, ring) <= now);
  const nextDueAt = waiting.length ? new Date(Math.min(...waiting.map((u) => dueAt(u, ring).getTime()))) : null;
  const deadline = new Date(Math.min(...updates.map((u) => deadlineOf(u, ring).getTime())));
  const inWindow = windowContaining(ring.window, now) !== null;
  const windowFrom = due.length ? now : (nextDueAt ?? now);
  return {
    status: overdue.length ? 'overdue' : due.length ? 'due' : 'waiting',
    due,
    waiting,
    overdue,
    held,
    nextDueAt,
    deadline,
    nextWindowStart: nextWindowStart(ring.window, windowFrom),
    inWindow,
    approvalRequired: ring.mode === 'approve',
  };
}

/** The default rings of a new installation (decisions D-059). */
export const DEFAULT_RINGS: Array<Omit<RingPolicy, 'id'> & { kind: string; description: string }> = [
  {
    kind: 'test', name: 'Test', sortOrder: 10, delayDays: 0, deadlineDays: 3, mode: 'automatic',
    window: { days: [], start: '02:00', durationMinutes: 180 },
    description: 'Patched as soon as updates appear. Put machines here whose breakage you notice and do not mind.',
  },
  {
    kind: 'standard', name: 'Standard', sortOrder: 20, delayDays: 3, deadlineDays: 10, mode: 'automatic',
    window: { days: [], start: '03:00', durationMinutes: 180 },
    description: 'Patched once updates have been out for 3 days without trouble in the Test ring.',
  },
  {
    kind: 'critical', name: 'Critical', sortOrder: 30, delayDays: 7, deadlineDays: 14, mode: 'automatic',
    window: { days: [0], start: '03:00', durationMinutes: 240 },
    description: 'Machines the household depends on. A week of delay, Sunday night window.',
  },
  {
    kind: 'hypervisor', name: 'Hypervisor', sortOrder: 90, delayDays: 7, deadlineDays: 30, mode: 'approve',
    window: { days: [0], start: '05:00', durationMinutes: 180 },
    description: 'Proxmox hosts, patched last and with approval by default. A restore plan, not a rollback (item 10).',
  },
];
