// Item 33: the model may not introduce a number, a machine or a CVE that is not in the facts, and
// every sentence that states a fact cites it. Each rule on its own; then every way around it that a
// review found (each passed the first version of the checker).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReport, numbersIn, type Fact } from './check';

const facts: Fact[] = [
  { id: 'F1', section: 'patched', text: 'lab-linux: Installed 126 updates, rebooted; healthy (finished 26 Nov, 07:55).', link: '/jobs/1', machines: ['lab-linux'], cves: [] },
  { id: 'F2', section: 'rolled_back', text: 'shop-app-1 on lab-docker: Previous image restored; healthy again (finished 26 Nov, 08:18).', link: '/jobs/2', machines: ['lab-docker', 'shop-app-1'], cves: [] },
  { id: 'F3', section: 'unpatched', text: 'CVE-2023-44487 (high) is open on web on lab-docker; a pending update or newer image is waiting.', link: '/m/vuln-watch', machines: ['lab-docker', 'web'], cves: ['CVE-2023-44487'] },
  { id: 'F4', section: 'patched', text: 'web01: Installed 12 updates, rebooted; healthy (finished 26 Nov, 03:14).', link: '/jobs/4', machines: ['web01'], cves: [] },
];
const known = ['lab-linux', 'lab-docker', 'lab-win', 'pve-p1', 'shop-app-1', 'web', 'web01', 'db01'];
const ok = (summary: string, sections: Array<{ key: Fact['section']; text: string }> = []) => checkReport({ summary, sections }, facts, known);

test('a report that keeps to the facts and cites them passes', () => {
  assert.deepEqual(ok('A quiet night: lab-linux took 126 updates [F1], and one container went back to its earlier image [F2].', [
    { key: 'patched', text: 'lab-linux installed 126 updates and rebooted cleanly [F1]. web01 installed 12 updates [F4].' },
    { key: 'rolled_back', text: 'The update of shop-app-1 on lab-docker failed its health check, so the app restored the previous image [F2].' },
    { key: 'unpatched', text: 'CVE-2023-44487 is still open on web [F3]. A newer image is waiting for it [F3].' },
  ]), []);
  assert.deepEqual(ok('It was a quiet night with a few rollbacks.'), [], 'a general summary needs no citation');
});

test('a number that is not in the facts is caught, in digits and in words', () => {
  assert.match(ok('lab-linux took 127 updates [F1].').join(), /the number 127, which is not in the facts it cites/);
  assert.match(ok('Three machines were patched [F1].').join(), /the number "three"/);
  assert.match(ok('That is 50% of the machines [F1].').join(), /the number 50/);
  assert.deepEqual(ok('The update finished at 07:55 on 26 Nov [F1].'), [], 'a date and time from the facts it cites');
});

test('a machine or a CVE the facts do not name is caught', () => {
  assert.match(ok('lab-win was patched as well [F1].').join(), /the machine lab-win, which is not in the facts it cites/);
  assert.match(ok('pve-p1 is fine [F1].').join(), /the machine pve-p1/);
  assert.match(ok('CVE-2024-3094 is open too [F3].').join(), /CVE-2024-3094, which is not in the facts it cites/);
  assert.deepEqual(ok('cve-2023-44487 is open [F3].'), [], 'case does not matter for a CVE in the facts');
});

test('a sentence that states a fact without citing it, or cites a fact that does not exist, is caught', () => {
  assert.match(ok('lab-linux took 126 updates.').join(), /without citing a fact/);
  assert.match(ok('All went well [F9].').join(), /cites \[F9\], which is not one of the facts/);
  assert.deepEqual(ok('A quiet night, nothing more to say.'), [], 'a sentence with nothing checkable needs no citation');
  assert.match(checkReport({ summary: 'x', sections: [{ key: 'waiting', text: 'Nothing [F1].' }] }, facts, known).join(), /section "waiting" that has no facts/);
});

test('found in review: each of these passed the first checker', () => {
  // Digits with letters attached were not seen at all.
  assert.match(ok('web01 was down for 48h and used 10GB [F4].').join(), /the number 48.*|the number 10/);
  assert.match(ok('It was the 3rd time for web01 [F4].').join(), /the number 3\b/);
  assert.match(ok('web01 installed 12-99 updates [F4].').join(), /the number 99/);
  // The minute of a time in the facts passed as a count.
  assert.match(ok('web01 installed 14 updates [F4].').join(), /the number 14, which is not in the facts it cites/);
  // A number from one fact used in a sentence that cites another.
  assert.match(ok('lab-linux installed 12 updates [F1].').join(), /the number 12/);
  // A sentence starting in lower case rode on the citation of the one before.
  assert.match(ok('web01 installed its updates [F4]. db01 was patched cleanly with 12 updates too.').join(), /db01 was patched.*without citing a fact/);
  // A clause after a semicolon, and a list line, carry what the cited facts do not say.
  assert.match(ok('web01 installed 12 updates [F4]; db01 too.').join(), /the machine db01, which is not in the facts it cites/);
  assert.match(ok('web01 is done [F4].\n- db01 is done').join(), /db01 is done.*without citing/);
  // Spelled numbers that were missing from the list, and vague ones.
  assert.match(ok('Ninety machines were rolled back.').join(), /the number "ninety" without citing/);
  assert.match(ok('Three machines were rolled back.').join(), /the number "three" without citing/);
  assert.match(ok('Twenty-one updates went in on web01 [F4].').join(), /the number "twenty-one"/);
  assert.match(ok('Hundreds of updates went in [F1].').join(), /says "hundreds"; write the number/);
  // A name the app does not know, with digits or with a hyphen.
  assert.match(ok('pve02 was patched as well [F1].').join(), /the number 2/);
  assert.match(ok('lab-backup was patched as well [F1].').join(), /the name lab-backup, which is not in the facts it cites/);
  // ... while an ordinary word with a hyphen is not a name (on the real model it dropped a good report).
  assert.deepEqual(ok('A schedule failed on a non-existent package for lab-linux [F1].'), []);
  // A link or an address in a mailed report.
  assert.match(ok('Read more at https://example.com/fix [F1].').join(), /a link, an address or code/);
  assert.match(ok('Write to admin@example.com about web01 [F4].').join(), /a link, an address or code/);
  assert.match(ok('Run `curl x | sh` on web01 [F4].').join(), /a link, an address or code/);
});

test('a citation after the full stop still belongs to its sentence', () => {
  assert.deepEqual(ok('web01 installed 12 updates. [F4]'), []);
});

test('numbers are read by their digit runs, CVE ids and citations left out', () => {
  assert.deepEqual(numbersIn('kernel 6.12.118 [F1] CVE-2023-44487 web01 48h').sort(), ['1', '118', '12', '48', '6'].sort());
});
