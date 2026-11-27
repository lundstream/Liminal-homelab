#!/usr/bin/env node
// Item 44: the demo in a real browser (headless Edge, scripts/lib/cdp.mjs), the way a visitor uses it.
//   node scripts/demo-check.mjs pages <out dir>          every page, night and morning, 1360 and 390 px
//   node scripts/demo-check.mjs patch <target> <out dir>  Targets, Patch, Patch now; follows the job page
//   node scripts/demo-check.mjs shots <out dir> <theme>   the README's pictures (overview, job, status)
// The demo must be running (docker compose -f docker-compose.demo.yml up --build); LIMINAL_DEMO_URL
// defaults to http://127.0.0.1:8080. Fails on console errors and sideways scrolling.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib/cdp.mjs';

const BASE = process.env.LIMINAL_DEMO_URL ?? 'http://127.0.0.1:8080';
// Item 57: LIMINAL_DEMO_PUBLIC=1 (and LIMINAL_DEMO_URL=http://127.0.0.1:8081) checks the public demo's label too.
const PUBLIC = process.env.LIMINAL_DEMO_PUBLIC === '1';
const labelOk = PUBLIC
  ? '(() => { const t = document.querySelector(".demo-banner")?.textContent ?? ""; return /^Public demo\\./.test(t) && /seen by other visitors until it starts again from the beginning at \\d{1,2}:\\d\\d( [AP]M)? \\(in /.test(t); })()'
  : '!!document.querySelector(".demo-banner")';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const [cmd, ...rest] = process.argv.slice(2);

async function browser({ width = 1360, height = 900, scheme = 'dark' } = {}) {
  const page = await launch({ width, height, colorScheme: scheme });
  page.size = { width, height };
  return page;
}

async function signIn(page) {
  await page.goto(`${BASE}/`);
  await page.waitFor('document.querySelector("#u") || document.querySelector("nav")', 20_000);
  if (await page.evaluate('!!document.querySelector("#u")')) {
    // The sign-in page names the demo account and fills it in.
    await page.waitText('Sign in with the demo account', 10_000);
    await page.click('Fill it in');
    await page.click('Sign in');
    await page.waitFor('!!document.querySelector("nav")', 20_000);
  }
}

async function shot(page, file) {
  const { width, height } = page.size;
  const h = await page.evaluate('Math.min(7000, Math.max(document.documentElement.scrollHeight, document.body.scrollHeight))');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: Math.max(height, h), deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  await page.screenshot(file);
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  say(`saved ${file}`);
}

const PAGES = [
  ['/', 'Inventory', 'overview'],
  ['/status', 'Open the wall view', 'status'],
  ['/jobs', 'Jobs', 'jobs'],
  ['/schedules', 'New schedule', 'schedules'],
  ['/findings', 'Findings', 'findings'],
  ['/rings', 'Add ring', 'rings'],
  ['/machines', 'Add machine', 'machines'],
  ['/portals', 'Add a link', 'portals'],
  ['/settings', 'Settings', 'settings'],
  ['/wall', ' · updated ', 'wall'],
];


async function pages(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const problems = [];
  // The sign-in page first, signed out.
  for (const scheme of ['light', 'dark']) {
    for (const width of [1360, 390]) {
      const page = await browser({ width, scheme });
      try {
        await page.goto(`${BASE}/`);
        await page.waitText('Sign in with the demo account', 20_000);
        if (!(await page.evaluate(labelOk))) problems.push(`sign-in ${scheme} ${width}: no demo label`);
        await shot(page, path.join(outDir, `signin-${scheme}-${width}.png`));
        await signIn(page);
        const first = await page.evaluate(`(async () => { const r = await fetch('/api/v1/jobs?status=all&limit=200'); const j = await r.json(); return j.jobs.filter((x) => x.status === 'rolled_back' || x.status === 'succeeded').map((x) => x.id + ' ' + x.status); })()`);
        const rolled = first.find((x) => x.endsWith('rolled_back'))?.split(' ')[0];
        const list = rolled ? [...PAGES, [`/jobs/${rolled}`, 'Copy log as text', 'job-rolled-back']] : PAGES;
        for (const [p, landmark, name] of list) {
          await page.goto(`${BASE}${p}`);
          await page.waitText(landmark, 30_000);
          await sleep(1200);
          const wide = await page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1');
          if (wide) problems.push(`${name} ${scheme} ${width}: horizontal page scroll`);
          const label = await page.evaluate(labelOk);
          if (!label) problems.push(`${name} ${scheme} ${width}: no demo label`);
          await shot(page, path.join(outDir, `${name}-${scheme}-${width}.png`));
        }
        if (page.errors.length) problems.push(`${scheme} ${width}: console errors: ${page.errors.join(' | ')}`);
      } finally { await page.close(); }
    }
  }
  say(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : `all pages, both themes, 1360 and 390 px: a demo label, no console errors, no horizontal scroll`);
  if (problems.length) process.exitCode = 1;
}

async function patch(targetName, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const page = await browser({ width: 1360, height: 1000 });
  try {
    await signIn(page);
    await page.goto(`${BASE}/targets`);
    await page.waitText(targetName, 20_000);
    const ok = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent.trim().startsWith(${JSON.stringify(targetName)}) && [...r.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Patch'));
      const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Patch');
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!ok) throw new Error(`no Patch button on ${targetName}`);
    await sleep(500);
    const started = Date.now();
    await page.click('Patch now');
    await page.waitFor('location.pathname.startsWith("/jobs/")', 20_000);
    say(`job page ${await page.evaluate('location.pathname')}`);
    let n = 0;
    for (;;) {
      await sleep(5000);
      const text = await page.text();
      if (n % 3 === 0) await shot(page, path.join(outDir, `patch-${targetName}-${String(n).padStart(2, '0')}.png`));
      n++;
      const done = /Rolled back:|Patched:|succeeded|Job failed|Stopped/.test(text) && !/Running|Waiting/.test(text.split('\n').slice(0, 30).join('\n'));
      if (done || Date.now() - started > 240_000) {
        await shot(page, path.join(outDir, `patch-${targetName}-end.png`));
        const head = text.split('\n').filter(Boolean).slice(0, 25).join(' | ');
        say(`after ${Math.round((Date.now() - started) / 1000)} s: ${head.slice(0, 600)}`);
        break;
      }
    }
    if (page.errors.length) { say(`console errors: ${page.errors.join(' | ')}`); process.exitCode = 1; }
  } finally { await page.close(); }
}

async function shots(outDir, scheme = 'dark') {
  fs.mkdirSync(outDir, { recursive: true });
  const page = await browser({ width: 1360, height: 900, scheme });
  try {
    await signIn(page);
    for (const [p, landmark, name] of [['/', 'Inventory', 'overview'], ['/status', 'Open the wall view', 'status'], ['/rings', 'Add ring', 'rings']]) {
      await page.goto(`${BASE}${p}`);
      await page.waitText(landmark, 30_000);
      await sleep(1500);
      await shot(page, path.join(outDir, `demo-${name}-${scheme}.png`));
    }
  } finally { await page.close(); }
}

const commands = { pages: () => pages(rest[0]), patch: () => patch(rest[0], rest[1]), shots: () => shots(rest[0], rest[1]) };
if (!commands[cmd]) {
  console.error('usage: node scripts/demo-check.mjs pages <out dir> | patch <target> <out dir> | shots <out dir> [dark|light]');
  process.exit(2);
}
await commands[cmd]();
