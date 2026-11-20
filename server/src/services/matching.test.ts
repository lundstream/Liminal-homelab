import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchGuest, type GuestCandidate } from './matching';

const g = (id: string, name: string, ips: string[], extra: Partial<GuestCandidate> = {}): GuestCandidate => ({
  id, name, hostname: null, ips, template: false, vanished: false, ...extra,
});

const guests = [
  g('1', 'docker01', ['192.168.1.20']),
  g('2', 'dc01', ['192.168.1.5']),
  g('3', 'pbs', ['192.168.1.11']),
  g('4', 'tmpl', ['192.168.1.99'], { template: true }),
  g('5', 'old', ['192.168.1.77'], { vanished: true }),
];

test('matches by IP first', () => {
  assert.deepEqual(matchGuest({ address: '192.168.1.20' }, guests), { guestId: '1', reason: 'ip', candidates: ['docker01'] });
});

test('matches by host name, ignoring domain and case', () => {
  assert.equal(matchGuest({ address: 'DC01.corp.lan' }, guests).guestId, '2');
  assert.equal(matchGuest({ address: 'fake:pbs' }, guests).guestId, '3');
});

test('falls back to the host name the target reported', () => {
  assert.equal(matchGuest({ address: '10.0.0.9', reportedHostname: 'pbs' }, guests).guestId, '3');
});

test('ignores templates and vanished guests', () => {
  assert.equal(matchGuest({ address: '192.168.1.99' }, guests).reason, 'none');
  assert.equal(matchGuest({ address: '192.168.1.77' }, guests).reason, 'none');
});

test('two candidates means no automatic link', () => {
  const dup = [...guests, g('6', 'docker01', ['192.168.1.21'])];
  const r = matchGuest({ address: 'docker01' }, dup);
  assert.equal(r.guestId, null);
  assert.equal(r.reason, 'ambiguous');
  assert.deepEqual(r.candidates.sort(), ['docker01', 'docker01']);
});
