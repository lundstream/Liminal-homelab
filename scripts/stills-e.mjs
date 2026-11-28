// Item 52 d: the stills for the entry, night theme, 1360 px wide, names starting with E-, each with a text
// file saying what it shows, when, from which commit, and whether it is the real lab or the demo.
//
//   node scripts/stills-e.mjs lab <job id of a finished rollback> [only...]   the lab's pages (lab-app)
//   node scripts/stills-e.mjs demo <base url> [only...]                        the demo's label (a demo already running)
//
// Out: docs/competition/screens/entry/E-*.png and E-*.txt. A still that is taken again replaces the one of
// the same name (this folder is this script's own; the lab's committed shots in screens/real are never touched).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { browser, signIn, open, sleep, say } from './lab.mjs';
import { launch } from './lib/cdp.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const OUT = path.join(REPO, 'docs', 'competition', 'screens', 'entry');
fs.mkdirSync(OUT, { recursive: true });
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
const [where, arg, ...only] = process.argv.slice(2);

async function still(page, name, about, { maxHeight = 2400 } = {}) {
  if (only.length && !only.some((o) => name.includes(o))) return;
  const h = await page.evaluate(`Math.min(${maxHeight}, Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, (document.querySelector(".modal")?.scrollHeight ?? 0) + 140))`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: Math.max(900, h), deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot(file);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false });
  const wide = await page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1');
  const text = [
    `${name}.png`,
    '',
    about,
    '',
    `Tagen ${new Date().toISOString()} (UTC), nattema, 1360 px bred, med koden från incheckningen ${commit}.`,
    where === 'lab'
      ? 'Det riktiga labbet: appen på lab-app (VM 9001 på den lånade Proxmox VE noden pve-p1), riktiga maskiner, inget låtsat.'
      : 'Demon (LIMINAL_DEMO=1, docker-compose.demo.yml): ett låtsashem byggt på testernas attrapper, märkt som demo på varje sida.',
    page.errors.length ? `Fel i webbläsarens konsol medan den togs: ${page.errors.join(' | ')}` : 'Inga fel i webbläsarens konsol medan den togs.',
    wide ? 'Sidan gick att skrolla i sidled i den här bredden.' : '',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
  fs.writeFileSync(path.join(OUT, `${name}.txt`), `${text.trim()}\n`);
  say(`saved ${path.relative(REPO, file)}`);
}

if (where === 'lab') {
  const jobId = arg;
  if (!/^[0-9a-f-]{36}$/.test(jobId ?? '')) throw new Error('usage: node scripts/stills-e.mjs lab <job id of a finished rollback> [only...]');
  const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await sleep(2500);
    await still(page, 'E-01-overview', 'Översikten i labbet: först omdömet (det som behöver ägaren), sedan vad som hänt sedan i går kväll, nästa steg för den som börjar, de senaste 14 dagarnas händelser, appens eget läge och varje maskin i inventariet med sina väntande uppdateringar.');

    await open(page, `/jobs/${jobId}`, 'Copy log as text');
    await sleep(1500);
    await still(page, 'E-02-rollback', `En avslutad återställning: scenario B på lab-linux (jobbet ${jobId}). 126 uppdateringar installerades, hälsokontrollen misslyckades tre gånger, appen rullade tillbaka maskinen till ögonblicksbilden i Proxmox som den tog först och kontrollerade igen: frisk. Berättelsen i tre steg: vad som gick fel, vad appen gjorde, kontrollerad igen.`);

    await open(page, '/status', 'Open the wall view');
    await sleep(2000);
    await still(page, 'E-03-status', 'Statussidan: ett läge per maskin och varför, i en kort mening med hela texten ett klick bort och en länk till jobbet som förklarar det; problemen först. Hur maskinen mår nu sägs först, vad dess senaste jobb gjorde efter det: för lab-linux att en väntande uppdatering rättar sju sårbarheter som utnyttjas, och under det, som senaste jobb, att en uppdatering rullades tillbaka och klarade kontrollen igen (grinden hade efteråt erbjudit de spärrade versionerna igen, så inga hålls inne på bilden). Inget undersöks på nytt för sidan: den visar det appen redan vet.');

    await open(page, '/wall', 'lab-linux');
    await sleep(2000);
    await still(page, 'E-04-wall', 'Väggvyn: statussidan för en skärm på väggen, i helskärm, med stor text i nattutseende, som uppdaterar sig själv. Bara korta meningar och klockslag, inga kommandon och inga jobbnummer: på varje kort först hur maskinen mår nu, under det vad dess senaste jobb gjorde. Här behöver lab-linux och lab-win en titt för att en väntande uppdatering rättar sårbarheter som utnyttjas, och deras senaste jobb rullades tillbaka och klarade kontrollen igen.', { maxHeight: 900 });

    await open(page, '/', 'Inventory');
    await page.waitText('lab-linux', 20_000);
    const clicked = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.name')?.textContent.trim() === 'lab-linux' && /Linux (target|machine)/.test(r.textContent));
      const b = row && [...row.querySelectorAll('button')].find((x) => /update/.test(x.textContent));
      if (!b) return false; b.click(); return true;
    })()`);
    if (!clicked) throw new Error('no update count for lab-linux on the overview');
    await page.waitText('Pending updates:');
    await sleep(1500);
    await still(page, 'E-05-updates-cves', 'De väntande uppdateringarna för lab-linux och de CVE:er de rättar: de som utnyttjas enligt CISA:s katalog först, varje uppgift med sin källa (Debians säkerhetsspårare) och när den hämtades. Sårbarhetsbevakningen läste dem i labbet i punkt 47 från adresser som ägaren godkänt; den är avstängd igen, och uppgifterna står kvar med sin hämtningstid.', { maxHeight: 1300 });

    await open(page, '/installed?name=libssl3t64', 'libssl3t64');
    await sleep(2000);
    await still(page, 'E-06-installed', 'Programinventariet: ett paket (libssl3t64) på varje maskin som har det, versionerna sida vid sida, den väntande uppdateringen och de CVE:er den rättar. Läst vid tillståndsinsamlingen (dpkg, rpm, Windows register), bara läsning.');

    await open(page, '/settings#certificates', 'Check now');
    await sleep(2000);
    await still(page, 'E-07-certificates', 'Inställningar, Certifikat: certifikaten som appen bevakar (varje Proxmox nods API, backupservern, appens egen fil och adresser som ägaren lagt till) med dagar kvar, utgångsdatum, namn och utfärdare först; adressen, fingeravtrycket och de andra tekniska detaljerna ligger under en rubrik man öppnar. Lästa med ett TLS handslag som inte skickar något annat.');
  } finally { await page.close(); }
} else if (where === 'demo') {
  const base = arg ?? 'http://localhost:8080';
  const page = await launch({ width: 1360, height: 900, colorScheme: 'dark' });
  try {
    await page.goto(`${base}/`);
    await page.waitFor('document.querySelector("#u") || document.querySelector("nav")', 30_000);
    if (await page.evaluate('!!document.querySelector("#u")')) {
      await page.fill('Username', 'demo');
      await page.fill('Password', 'demo');
      await page.click('Sign in');
      await page.waitFor('!!document.querySelector("nav")', 20_000);
    }
    await page.waitText('Inventory', 30_000);
    await sleep(2500);
    await still(page, 'E-09-demo-label', 'Demons märkning: ett fast band ovanför menyn på varje sida som säger att detta är en demo med påhittade maskiner och att inget riktigt nås eller ändras. Demon startas med ett kommando (docker compose -f docker-compose.demo.yml up --build) och kan aldrig nå en riktig maskin.', { maxHeight: 900 });
  } finally { await page.close(); }
} else {
  throw new Error('usage: node scripts/stills-e.mjs lab <job id> | demo <base url>');
}
