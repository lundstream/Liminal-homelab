// Takes screenshots of the running dev UI in a real (headless Edge) browser, through
// scripts/lib/cdp.mjs: signs in, opens a page or dialog, waits for a landmark,
// captures the whole page. Also the browser check for items 20 to 23.
//
//   node scripts/shoot.mjs <out dir> <shot>[ <shot>...] [--theme light|dark|both] [--width 1360]
//
// Shots: overview, jobs, job:<job id>[:<name>], findings, rings, targets, logs,
// preflight:<target name>, settings, schedules, schedule:<id>, scripts, software,
// path:<url-encoded path>:<landmark text>. With LIMINAL_UI (default http://localhost:5400),
// LIMINAL_USER and LIMINAL_PASSWORD. Errors in the page's console fail the run.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib/cdp.mjs';

const UI = process.env.LIMINAL_UI ?? 'http://localhost:5400';
const USER = process.env.LIMINAL_USER ?? 'owner';
const PASSWORD = process.env.LIMINAL_PASSWORD ?? 'a long dev password 123';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const theme = opt('theme', 'light');
const width = Number(opt('width', '1360'));
const [outDir, ...shots] = args;
if (!outDir || !shots.length) {
  console.error('usage: node scripts/shoot.mjs <out dir> <shot>... [--theme light|dark|both] [--width 1360]');
  process.exit(2);
}

/** Where each shot goes and what must be on the page before it is taken. */
function plan(shot) {
  const [kind, a, b] = shot.split(':');
  switch (kind) {
    case 'overview': return { url: '/', wait: 'Activity', name: 'overview' };
    case 'jobs': return { url: '/jobs', wait: 'Jobs', name: 'jobs' };
    case 'job': return { url: `/jobs/${a}`, wait: 'Copy log', name: b ?? `job-${a.slice(0, 8)}` };
    case 'findings': return { url: '/findings', wait: 'Findings', name: 'findings' };
    case 'rings': return { url: '/rings', wait: 'Rings', name: 'rings' };
    case 'targets': return { url: '/machines', wait: 'Add machine', name: 'targets' };
    case 'settings': return { url: '/settings', wait: 'Settings', name: 'settings' };
    case 'logs': return { url: '/m/log-analysis', wait: 'Machines', name: 'log-analysis' };
    case 'preflight': return { url: '/machines', wait: 'Add machine', name: `preflight-${a}`, preflight: a };
    // Item 16: schedules, one schedule, the script library, the software page, and any path.
    case 'schedules': return { url: '/schedules', wait: 'New schedule', name: 'schedules' };
    case 'schedule': return { url: `/schedules/${a}`, wait: 'History', name: b ?? `schedule-${a.slice(0, 8)}` };
    case 'scripts': return { url: '/schedules?tab=scripts', wait: 'New script', name: 'scripts' };
    case 'software': return { url: '/m/software', wait: 'Add a package', name: 'software' };
    case 'path': return { url: decodeURIComponent(a), wait: decodeURIComponent(b ?? 'Overview'), name: `path-${a.replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}` };
    // Dialogs (item 16.5): the schedule form, the script editor and the package form.
    case 'schedule-new': return { url: '/schedules', wait: 'New schedule', name: 'schedule-new', click: 'New schedule', after: 'Version (pinned)' };
    case 'script-new': return { url: '/schedules?tab=scripts', wait: 'New script', name: 'script-new', click: 'New script', after: 'Expected exit codes' };
    case 'package-new': return { url: '/m/software', wait: 'Add a package', name: 'package-new', click: 'Add a package', after: 'Where it comes from' };
    default: throw new Error(`unknown shot ${shot}`);
  }
}

async function signIn(page) {
  await page.goto(`${UI}/`);
  await page.waitFor('document.querySelector("#u") || document.querySelector("nav")', 15_000);
  if (await page.evaluate('!!document.querySelector("#u")')) {
    await page.fill('Username', USER);
    await page.fill('Password', PASSWORD);
    await page.click('Sign in');
    await page.waitFor('!!document.querySelector("nav")', 15_000);
  }
}

/** Grows the viewport to the page's height, so one capture holds the whole page without the capture tricks. */
async function fullHeight(page) {
  const h = await page.evaluate('Math.min(6000, Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, (document.querySelector(".modal")?.scrollHeight ?? 0) + 120))');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: Math.max(900, h), deviceScaleFactor: 1, mobile: width < 600 });
  await sleep(250);
}

async function run(scheme) {
  const page = await launch({ width, height: 900, colorScheme: scheme });
  try {
    await signIn(page);
    for (const shot of shots) {
      const p = plan(shot);
      await page.goto(`${UI}${p.url}`);
      await page.waitText(p.wait, 20_000);
      if (p.preflight) {
        const clicked = await page.evaluate(`(() => {
          const row = [...document.querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent.trim().startsWith(${JSON.stringify(p.preflight)}));
          const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Preflight');
          if (!b) return false;
          b.click();
          return true;
        })()`);
        if (!clicked) throw new Error(`no Preflight button for ${p.preflight}`);
        await page.waitFor('document.body.innerText.includes("Checked ")', 60_000);
      }
      if (p.click) {
        await page.click(p.click);
        await page.waitText(p.after, 20_000);
      }
      await sleep(600);
      await fullHeight(page);
      const file = path.join(outDir, `${p.name}-${scheme}.png`);
      await page.screenshot(file);
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      const overflow = await page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1');
      console.log(`${file}${overflow ? '  (WARNING: horizontal page scroll)' : ''}`);
    }
    if (page.errors.length) throw new Error(`console errors:\n${page.errors.join('\n')}`);
  } finally {
    await page.close();
  }
}

fs.mkdirSync(outDir, { recursive: true });
for (const scheme of theme === 'both' ? ['light', 'dark'] : [theme]) await run(scheme);
