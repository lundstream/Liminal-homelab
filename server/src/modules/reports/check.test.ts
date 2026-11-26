// Item 33: the model may not introduce a number, a machine or a CVE that is not in the facts, and
// every sentence that states a fact cites it. Each rule on its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReport, numbersIn, type Fact } from './check';

const facts: Fact[] = [
  { id: 'F1', section: 'patched', text: 'lab-linux: Installed 126 updates, rebooted; healthy (finished 26 Nov, 07:55).', link: '/jobs/1', machines: ['lab-linux'], cves: [] },
  { id: 'F2', section: 'rolled_back', text: 'shop-app-1 on lab-docker: Previous image restored; healthy again (finished 26 Nov, 08:18).', link: '/jobs/2', machines: ['lab-docker', 'shop-app-1'], cves: [] },
  { id: 'F3', section: 'unpatched', text: 'CVE-2023-44487 (high) is open on web on lab-docker; a pending update or newer image is waiting.', link: '/m/vuln-watch', machines: ['lab-docker', 'web'], cves: ['CVE-2023-44487'] },
];
const known = ['lab-linux', 'lab-docker', 'lab-win', 'pve-p1', 'shop-app-1', 'web'];
const ok = (summary: string, sections: Array<{ key: Fact['section']; text: string }> = []) => checkReport({ summary, sections }, facts, known);

test('a report that keeps to the facts and cites them passes', () => {
  assert.deepEqual(ok('A quiet night: lab-linux took 126 updates [F1], and one container went back to its earlier image [F2].', [
    { key: 'patched', text: 'lab-linux installed 126 updates and rebooted cleanly [F1].' },
    { key: 'rolled_back', text: 'The update of shop-app-1 on lab-docker failed its health check, so the app restored the previous image [F2].' },
    { key: 'unpatched', text: 'CVE-2023-44487 is still open on web [F3]. A newer image is waiting for it [F3].' },
  ]), []);
});

test('a number that is not in the facts is caught, in digits and in words', () => {
  assert.match(ok('lab-linux took 127 updates [F1].').join(), /the number 127, which is not in the facts/);
  assert.match(ok('Three machines were patched [F1].').join(), /the number "three"/);
  assert.match(ok('That is 50% of the machines [F1].').join(), /the number 50/);
  assert.deepEqual(ok('The update finished at 07:55 on 26 Nov [F1].'), [], 'numbers from the facts themselves');
});

test('a machine or a CVE the facts do not name is caught', () => {
  assert.match(ok('lab-win was patched as well [F1].').join(), /names the machine lab-win/);
  assert.match(ok('pve-p1 is fine [F1].').join(), /names the machine pve-p1/);
  assert.match(ok('CVE-2024-3094 is open too [F3].').join(), /names CVE-2024-3094/);
  assert.deepEqual(ok('cve-2023-44487 is open [F3].'), [], 'case does not matter for a CVE in the facts');
});

test('a sentence that states a fact without citing it, or cites a fact that does not exist, is caught', () => {
  assert.match(ok('lab-linux took 126 updates.').join(), /states a fact without citing it/);
  assert.match(ok('All went well [F9].').join(), /cites \[F9\], which is not one of the facts/);
  assert.deepEqual(ok('A quiet night, nothing more to say.'), [], 'a sentence with nothing checkable needs no citation');
  assert.match(checkReport({ summary: 'x', sections: [{ key: 'waiting', text: 'Nothing [F1].' }] }, facts, known).join(), /section "waiting" that has no facts/);
});

test('numbers are read whole and by their parts, CVE ids and citations left out', () => {
  assert.deepEqual(numbersIn('kernel 6.12.118 [F1] CVE-2023-44487').sort(), ['118', '12', '6', '6.12.118'].sort());
});
