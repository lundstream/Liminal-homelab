// Item 32: the vulnerability watch's parsing, against answers recorded from the real NVD and
// CISA on 26 November 2026 (fixtures/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { countPath, cvePath, firstSentence, lastWeeks, parseCount, parseCve, parseKev } from './sources';

const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');

test('weeks run Monday to Sunday in UTC, oldest first, the current one last', () => {
  const w = lastWeeks(new Date('2026-11-26T08:00:00Z'), 3);
  assert.deepEqual(w, [
    { start: '2026-11-09', end: '2026-11-15' },
    { start: '2026-11-16', end: '2026-11-22' },
    { start: '2026-11-23', end: '2026-11-29' },
  ]);
  // A Monday is the start of its own week.
  assert.equal(lastWeeks(new Date('2026-11-23T00:30:00Z'), 1)[0].start, '2026-11-23');
});

test('count queries ask for one result of one week, by CVSS v3 severity', () => {
  const w = { start: '2026-11-09', end: '2026-11-15' };
  assert.equal(countPath(w), '/rest/json/cves/2.0?pubStartDate=2026-11-09T00:00:00.000&pubEndDate=2026-11-15T23:59:59.999&resultsPerPage=1&startIndex=0');
  assert.match(countPath(w, 'CRITICAL'), /&cvssV3Severity=CRITICAL$/);
  assert.equal(parseCount(fixture('nvd-count-week.json')), 4601);
  assert.equal(parseCount(fixture('nvd-count-week-critical.json')), 5);
  assert.throws(() => parseCount('{"message":"x"}'), /without totalResults/);
  assert.equal(cvePath('CVE-2024-3094'), '/rest/json/cves/2.0?cveId=CVE-2024-3094');
});

test('a CVE: the newest CVSS version, NVD\'s own score first, its date and one line', () => {
  const xz = parseCve(fixture('nvd-cve-2024-3094.json'))!;
  assert.equal(xz.id, 'CVE-2024-3094');
  assert.equal(xz.severity, 'CRITICAL');
  assert.equal(xz.score, 10);
  assert.equal(xz.cvssVersion, '3.1');
  assert.equal(xz.published, '2024-03-29T17:15:21Z');
  assert.equal(xz.rejected, false);
  assert.match(xz.summary, /^Malicious code was discovered in the upstream tarballs of xz/);
  assert.ok(xz.summary.length <= 200);
  const reset = parseCve(fixture('nvd-cve-2023-44487.json'))!;
  assert.equal(reset.severity, 'HIGH');
  assert.equal(reset.score, 7.5);
  assert.equal(parseCve('{"resultsPerPage":0,"startIndex":0,"totalResults":0,"vulnerabilities":[]}'), null, 'unknown to the NVD');
  const rejected = parseCve(JSON.stringify({ vulnerabilities: [{ cve: { id: 'CVE-2026-0001', vulnStatus: 'Rejected', descriptions: [{ lang: 'en', value: '** REJECT ** Not a vulnerability.' }] } }] }))!;
  assert.equal(rejected.rejected, true);
  assert.equal(rejected.severity, null, 'no score: no severity, never an invented one');
});

test('first sentences stay short and whole', () => {
  assert.equal(firstSentence('A buffer overflow in foo allows remote code execution. Fixed in 1.2.'), 'A buffer overflow in foo allows remote code execution.');
  assert.equal(firstSentence('x'.repeat(300)).length, 200);
  assert.equal(firstSentence('In foo, a bar.  It happens.'), 'In foo, a bar.  It happens.'.replace(/\s+/g, ' '), 'too short to be a sentence of its own');
});

test('CISA\'s catalogue becomes a map from CVE to the day it was added', () => {
  const kev = parseKev(fixture('kev-excerpt.json'));
  assert.equal(kev.version, '2026.11.25');
  assert.equal(kev.entries['CVE-2023-44487'].dateAdded, '2023-10-10');
  assert.equal(Object.keys(kev.entries).length, 8);
  assert.throws(() => parseKev('{"title":"x"}'), /no vulnerabilities list/);
});
