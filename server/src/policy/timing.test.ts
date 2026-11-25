import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeTiming, formatWall, instantOf, nextRun, parseCron, runsBetween, validateTiming, wallOf, type Timing } from './timing';

const STO = 'Europe/Stockholm';
const iso = (d: Date | null) => d?.toISOString() ?? null;

test('wall time and instant round-trip in a zone', () => {
  const at = new Date('2026-07-01T10:15:00Z');
  assert.deepEqual(wallOf(at, STO), { y: 2026, mo: 7, d: 1, h: 12, mi: 15 });
  assert.equal(iso(instantOf({ y: 2026, mo: 7, d: 1, h: 12, mi: 15 }, STO)), '2026-07-01T10:15:00.000Z');
  assert.equal(iso(instantOf({ y: 2026, mo: 1, d: 10, h: 3, mi: 0 }, STO)), '2026-01-10T02:00:00.000Z');
});

test('spring forward: 02:30 does not exist, so it runs once, when the clock jumps', () => {
  // Stockholm, Sunday 29 March 2026: 02:00 CET becomes 03:00 CEST (01:00 UTC).
  assert.equal(iso(instantOf({ y: 2026, mo: 3, d: 29, h: 2, mi: 30 }, STO)), '2026-03-29T01:00:00.000Z');
  const daily: Timing = { kind: 'daily', time: '02:30' };
  const runs = runsBetween(daily, new Date('2026-03-27T00:00:00Z'), new Date('2026-03-31T00:00:00Z'), STO);
  assert.deepEqual(runs.map(iso), [
    '2026-03-27T01:30:00.000Z', // 02:30 CET
    '2026-03-28T01:30:00.000Z',
    '2026-03-29T01:00:00.000Z', // the jump: not skipped
    '2026-03-30T00:30:00.000Z', // 02:30 CEST
  ]);
  // One run per local day, none skipped.
  assert.deepEqual(runs.map((r) => wallOf(r, STO).d), [27, 28, 29, 30]);
});

test('fall back: 02:30 happens twice, and runs only the first time', () => {
  // Stockholm, Sunday 25 October 2026: 03:00 CEST becomes 02:00 CET (01:00 UTC).
  const daily: Timing = { kind: 'daily', time: '02:30' };
  const runs = runsBetween(daily, new Date('2026-10-24T00:00:00Z'), new Date('2026-10-27T00:00:00Z'), STO);
  assert.deepEqual(runs.map(iso), [
    '2026-10-24T00:30:00.000Z', // 02:30 CEST
    '2026-10-25T00:30:00.000Z', // the first 02:30 (CEST)
    '2026-10-26T01:30:00.000Z', // 02:30 CET; the second 02:30 on the 25th (01:30 UTC) did not run
  ]);
  // Asked from inside the repeated hour, the next run is the next day, not the second 02:30.
  assert.equal(iso(nextRun(daily, new Date('2026-10-25T01:10:00Z'), STO)), '2026-10-26T01:30:00.000Z');
});

test('cron every 30 minutes across spring forward: no duplicate at the jump', () => {
  const t: Timing = { kind: 'cron', expr: '*/30 * * * *' };
  const runs = runsBetween(t, new Date('2026-03-29T00:00:00Z'), new Date('2026-03-29T02:00:00Z'), STO);
  assert.deepEqual(runs.map(iso), ['2026-03-29T00:30:00.000Z', '2026-03-29T01:00:00.000Z', '2026-03-29T01:30:00.000Z', '2026-03-29T02:00:00.000Z']);
});

test('cron every hour across fall back: the repeated hour runs once', () => {
  const t: Timing = { kind: 'cron', expr: '0 * * * *' };
  const runs = runsBetween(t, new Date('2026-10-24T23:00:00Z'), new Date('2026-10-25T03:00:00Z'), STO);
  // 02:00 CEST (00:00 UTC), then 03:00 CET (02:00 UTC); 02:00 CET (01:00 UTC) is the same wall time again.
  assert.deepEqual(runs.map(iso), ['2026-10-25T00:00:00.000Z', '2026-10-25T02:00:00.000Z', '2026-10-25T03:00:00.000Z']);
});

test('the same rules in another zone (New York)', () => {
  const ny = 'America/New_York';
  // 8 March 2026: 02:00 EST becomes 03:00 EDT (07:00 UTC).
  assert.equal(iso(nextRun({ kind: 'daily', time: '02:15' }, new Date('2026-03-08T05:00:00Z'), ny)), '2026-03-08T07:00:00.000Z');
  // 1 November 2026: 02:00 EDT becomes 01:00 EST; 01:30 happens twice, first at 05:30 UTC.
  const runs = runsBetween({ kind: 'daily', time: '01:30' }, new Date('2026-10-31T12:00:00Z'), new Date('2026-11-02T12:00:00Z'), ny);
  assert.deepEqual(runs.map(iso), ['2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z']);
});

test('weekly, monthly, last day of the month and once', () => {
  const sunday = new Date('2026-11-22T12:00:00Z');
  assert.equal(formatWall(nextRun({ kind: 'weekly', days: [1, 3], time: '06:00' }, sunday, STO)!, STO), '2026-11-23 06:00');
  assert.equal(formatWall(nextRun({ kind: 'weekly', days: [1, 3], time: '06:00' }, new Date('2026-11-23T06:00:00Z'), STO)!, STO), '2026-11-25 06:00');
  assert.equal(formatWall(nextRun({ kind: 'monthly', day: 15, time: '04:00' }, sunday, STO)!, STO), '2026-12-15 04:00');
  assert.equal(formatWall(nextRun({ kind: 'monthly', day: 'last', time: '23:00' }, sunday, STO)!, STO), '2026-11-30 23:00');
  assert.equal(formatWall(nextRun({ kind: 'monthly', day: 'last', time: '23:00' }, new Date('2027-02-01T00:00:00Z'), STO)!, STO), '2027-02-28 23:00');
  assert.equal(formatWall(nextRun({ kind: 'once', at: '2026-12-01T03:00' }, sunday, STO)!, STO), '2026-12-01 03:00');
  assert.equal(nextRun({ kind: 'once', at: '2026-11-01T03:00' }, sunday, STO), null);
  assert.equal(nextRun({ kind: 'manual' }, sunday, STO), null);
  assert.equal(nextRun({ kind: 'window' }, sunday, STO), null);
});

test('cron syntax: ranges, steps, lists, names, both day fields', () => {
  const c = parseCron('5,35 2-4/2 * jan-mar mon-fri');
  assert.deepEqual(c.minutes, [5, 35]);
  assert.deepEqual(c.hours, [2, 4]);
  assert.deepEqual([...c.months], [1, 2, 3]);
  assert.deepEqual([...c.dow], [1, 2, 3, 4, 5]);
  // Day 13 of the month OR a Friday (Vixie cron): Friday 4 December 2026, then Sunday 13 December.
  const t: Timing = { kind: 'cron', expr: '0 9 13 * 5' };
  assert.equal(formatWall(nextRun(t, new Date('2026-12-01T00:00:00Z'), 'UTC')!, 'UTC'), '2026-12-04 09:00');
  assert.equal(formatWall(nextRun(t, new Date('2026-12-11T10:00:00Z'), 'UTC')!, 'UTC'), '2026-12-13 09:00');
  // 7 means Sunday as well.
  assert.deepEqual([...parseCron('0 0 * * 7').dow], [0]);
  // 29 February: the next one is in 2028.
  assert.equal(formatWall(nextRun({ kind: 'cron', expr: '0 0 29 2 *' }, new Date('2026-11-25T00:00:00Z'), 'UTC')!, 'UTC'), '2028-02-29 00:00');
});

test('readable refusals', () => {
  assert.match(validateTiming({ kind: 'cron', expr: '* * *' }) ?? '', /five fields/);
  assert.match(validateTiming({ kind: 'cron', expr: '61 * * * *' }) ?? '', /Minute: 61 is outside 0-59/);
  assert.match(validateTiming({ kind: 'cron', expr: '0 0 * foo *' }) ?? '', /Month: "foo" is not a number/);
  assert.match(validateTiming({ kind: 'daily', time: '25:00' }) ?? '', /not a time/);
  assert.match(validateTiming({ kind: 'weekly', days: [], time: '03:00' }) ?? '', /at least one day/);
  assert.match(validateTiming({ kind: 'monthly', day: 31, time: '03:00' }) ?? '', /1 to 28/);
  assert.match(validateTiming({ kind: 'once', at: '2026-02-30T03:00' }) ?? '', /not a valid date/);
  assert.equal(validateTiming({ kind: 'weekly', days: [1, 2, 3, 4, 5], time: '06:30' }), null);
});

test('descriptions', () => {
  assert.equal(describeTiming({ kind: 'weekly', days: [1, 2, 3, 4, 5], time: '06:30' }), 'Weekdays at 06:30');
  assert.equal(describeTiming({ kind: 'monthly', day: 2, time: '04:00' }), 'Monthly on the 2nd at 04:00');
  assert.equal(describeTiming({ kind: 'monthly', day: 11, time: '04:00' }), 'Monthly on the 11th at 04:00');
  assert.equal(describeTiming({ kind: 'monthly', day: 'last', time: '04:00' }), 'Monthly on the last day at 04:00');
  assert.equal(describeTiming({ kind: 'daily', time: '03:00' }), 'Every day at 03:00');
});
