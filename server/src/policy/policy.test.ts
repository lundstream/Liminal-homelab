import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RINGS, evaluate, nextWindowStart, validateWindow, windowContaining, type RingPolicy } from './policy';

// All times are local, like the scheduler's.
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m); // November 2026; the 15th is a Sunday
const ring = (name: string): RingPolicy => {
  const r = DEFAULT_RINGS.find((x) => x.name === name)!;
  return { id: name, ...r };
};
const upd = (name: string, firstSeen: Date, security = false) => ({ id: name, name, security, firstSeenAt: firstSeen });

test('daily window: inside, outside, and across midnight', () => {
  const w = { days: [], start: '23:00', durationMinutes: 120 };
  assert.ok(windowContaining(w, at(16, 23, 30)));
  assert.ok(windowContaining(w, at(17, 0, 30)), 'still inside after midnight');
  assert.equal(windowContaining(w, at(17, 1, 0)), null);
  assert.deepEqual(nextWindowStart(w, at(17, 12)), at(17, 23));
});

test('weekly window on Sunday', () => {
  const w = { days: [0], start: '03:00', durationMinutes: 240 };
  assert.deepEqual(nextWindowStart(w, at(16, 12)), at(22, 3), 'from Monday 16th to Sunday 22nd');
  assert.deepEqual(nextWindowStart(w, at(15, 4)), at(15, 3), 'inside the window: its own start');
  assert.deepEqual(nextWindowStart(w, at(15, 8)), at(22, 3));
});

test('window validation', () => {
  assert.equal(validateWindow({ days: [], start: '25:00', durationMinutes: 60 }), 'Invalid time "25:00"');
  assert.equal(validateWindow({ days: [7], start: '02:00', durationMinutes: 60 }), 'Days must be 0 (Sunday) to 6');
  assert.equal(validateWindow({ days: [1, 3], start: '02:00', durationMinutes: 60 }), null);
});

test('Test ring patches on release; Standard waits 3 days', () => {
  const u = [upd('openssl', at(16, 10), true)];
  const t = evaluate({ ring: ring('Test'), excluded: false, updates: u, now: at(16, 11) });
  assert.equal(t.status, 'due');
  assert.deepEqual(t.nextWindowStart, at(17, 2));

  const s = evaluate({ ring: ring('Standard'), excluded: false, updates: u, now: at(16, 11) });
  assert.equal(s.status, 'waiting');
  assert.deepEqual(s.nextDueAt, at(19, 10));
  assert.deepEqual(s.nextWindowStart, at(20, 3), 'first window after the delay');

  const later = evaluate({ ring: ring('Standard'), excluded: false, updates: u, now: at(19, 10) });
  assert.equal(later.status, 'due');
});

test('deadlines: overdue after deadlineDays from first seen', () => {
  const u = [upd('libc6', at(1, 10))];
  const r = evaluate({ ring: ring('Standard'), excluded: false, updates: u, now: at(16, 10) });
  assert.equal(r.status, 'overdue');
  assert.deepEqual(r.deadline, at(11, 10));
  assert.equal(r.overdue.length, 1);
});

test('no ring, excluded, up to date, approve mode', () => {
  const u = [upd('x', at(1, 0))];
  assert.equal(evaluate({ ring: null, excluded: false, updates: u, now: at(16, 0) }).status, 'no_ring');
  assert.equal(evaluate({ ring: ring('Test'), excluded: true, updates: u, now: at(16, 0) }).status, 'excluded');
  assert.equal(evaluate({ ring: ring('Test'), excluded: false, updates: [], now: at(16, 0) }).status, 'up_to_date');
  assert.equal(evaluate({ ring: ring('Hypervisor'), excluded: false, updates: u, now: at(16, 0) }).approvalRequired, true);
});

test('default rings: automatic except Hypervisor, which comes last', () => {
  assert.deepEqual(DEFAULT_RINGS.map((r) => [r.name, r.mode]), [
    ['Test', 'automatic'], ['Standard', 'automatic'], ['Critical', 'automatic'], ['Hypervisor', 'approve'],
  ]);
  const order = [...DEFAULT_RINGS].sort((a, b) => a.sortOrder - b.sortOrder).map((r) => r.name);
  assert.equal(order.at(-1), 'Hypervisor');
  assert.equal(DEFAULT_RINGS.find((r) => r.name === 'Standard')!.delayDays, 3);
  assert.equal(DEFAULT_RINGS.find((r) => r.name === 'Critical')!.delayDays, 7);
});
