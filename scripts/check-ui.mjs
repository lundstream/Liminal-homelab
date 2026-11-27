#!/usr/bin/env node
// Item 53: the app as someone sees it the first time, in a real browser (headless Edge, scripts/lib/cdp.mjs).
//
//   node scripts/check-ui.mjs pages <out dir> [--width 1360|390] [--scheme dark|light|both] [--only a,b]
//       every main page: a screenshot, sideways scroll, console errors, and how long it took until its
//       landmark showed (from the click in the menu, as a person moves; the first page from a full load)
//   node scripts/check-ui.mjs search <out dir>      the search with the keyboard alone: "/", type, arrows, Enter
//   node scripts/check-ui.mjs time <runs>           load times only (median of <runs> per page), no pictures
//
// Where: LIMINAL_UI_URL (default http://localhost:5400, the dev UI), signed in as LIMINAL_USER and
// LIMINAL_PASSWORD; the demo (LIMINAL_UI_URL=http://127.0.0.1:8080, the demo account); the lab with
// LIMINAL_UI_LAB=1 (scripts/lab.mjs's pinned certificate and the lab's owner). A machine page needs a machine:
// the first one /api/v1/targets lists.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './lib/cdp.mjs';

const LAB = process.env.LIMINAL_UI_LAB === '1';
const lab = LAB ? await import('./lab.mjs') : null;
const labCfg = LAB ? JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', '.dev', 'lab', 'lab.json'), 'utf8')) : null;
const BASE = LAB ? `https://${labCfg.appHost ?? '192.168.1.220'}` : (process.env.LIMINAL_UI_URL ?? 'http://localhost:5400');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : args[i + 1]; };
const [cmd, arg] = args;

async function browser(width, scheme) {
  const page = LAB ? await lab.browser({ width, height: 900, scheme }) : await launch({ width, height: 900, colorScheme: scheme });
  page.size = { width, height: 900 };
  return page;
}

async function signIn(page) {
  if (LAB) return lab.signIn(page);
  await page.goto(`${BASE}/`);
  await page.waitFor('document.querySelector("#u") || document.querySelector("nav")', 30_000);
  // A new installation (an empty database): the setup page, with the token the server printed.
  if (await page.evaluate('!!document.querySelector("#t")')) {
    await page.fill('Setup token', process.env.LIMINAL_SETUP_TOKEN ?? '');
    await page.fill('Username', process.env.LIMINAL_USER ?? 'owner');
    await page.fill('Password', process.env.LIMINAL_PASSWORD ?? '');
    await page.fill('Repeat password', process.env.LIMINAL_PASSWORD ?? '');
    await page.click('Create admin');
    await page.waitFor('!!document.querySelector("nav")', 20_000);
    return;
  }
  if (await page.evaluate('!!document.querySelector("#u")')) {
    if (await page.evaluate('document.body.innerText.includes("Sign in with the demo account")')) {
      await page.click('Fill it in');
    } else {
      await page.fill('Username', process.env.LIMINAL_USER ?? 'owner');
      await page.fill('Password', process.env.LIMINAL_PASSWORD ?? '');
    }
    await page.click('Sign in');
    await page.waitFor('!!document.querySelector("nav")', 20_000);
  }
}

/** The pages and what shows that each has loaded (text in the page that CSS does not uppercase). */
async function pageList(page) {
  const targets = await page.evaluate(`fetch('/api/v1/targets').then((r) => r.json()).then((d) => d.targets.map((t) => ({ id: t.id, name: t.name, kind: t.kind })))`);
  const machine = targets.find((t) => t.kind === 'linux') ?? targets[0];
  const list = [
    ['Overview', '/', 'Inventory', 'overview'],
    ['Status', '/status', 'Open the wall view', 'status'],
    ['Machines', '/machines', 'Add machine', 'machines'],
    ['Installed software', '/installed', 'Program or package', 'installed'],
    ['Findings', '/findings', 'Scan images now', 'findings'],
    ['Portals', '/portals', 'Add a link', 'portals'],
    ['Plan', '/plan', 'The next 14 days', 'plan'],
    ['Jobs', '/jobs', 'Patch jobs, container updates', 'jobs'],
    ['Schedules and scripts', '/schedules', 'New schedule', 'schedules'],
    ['Rings and windows', '/rings', 'Add ring', 'rings'],
    ['Settings', '/settings', 'Mail and notifications', 'settings'],
  ];
  if (machine) list.splice(3, 0, [null, `/machines/${machine.id}`, 'Ring and next window', `machine-${machine.name}`]);
  return list;
}

/** Opens a page the way a person does: by the menu when it has the link, else by its address. */
async function visit(page, label, p, landmark) {
  const t0 = Date.now();
  const inMenu = label && await page.evaluate(`(() => {
    const want = ${JSON.stringify(label)};
    const a = [...document.querySelectorAll('nav.subnav a, nav.nav a')].find((x) => x.textContent.trim() === want);
    if (!a) return false;
    a.click();
    return true;
  })()`);
  if (!inMenu) {
    // A group's page may sit in another group's row: open the group first, as a person would.
    await page.goto(`${BASE}${p}`);
  }
  await page.waitText(landmark, 30_000);
  const ms = Date.now() - t0;
  // Wait for the data the page asks for after its landmark (no request in flight for 300 ms).
  await sleep(600);
  return { ms, how: inMenu ? 'menu' : 'address' };
}

async function full(page, file) {
  const { width, height } = page.size;
  const h = await page.evaluate('Math.min(6000, Math.max(document.documentElement.scrollHeight, document.body.scrollHeight))');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: Math.max(height, h), deviceScaleFactor: 1, mobile: width < 600 });
  await sleep(300);
  await page.screenshot(file);
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
}

async function pages(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const widths = flag('width') ? [Number(flag('width'))] : [1360, 390];
  const schemes = flag('scheme', 'both') === 'both' ? ['dark', 'light'] : [flag('scheme')];
  const only = flag('only')?.split(',');
  const problems = [];
  for (const width of widths) {
    for (const scheme of schemes) {
      const page = await browser(width, scheme);
      try {
        await signIn(page);
        for (const [label, p, landmark, name] of await pageList(page)) {
          if (only && !only.some((o) => name.includes(o))) continue;
          let r;
          try {
            r = await visit(page, width < 600 ? null : label, p, landmark);
          } catch (e) {
            problems.push(`${name} ${width} ${scheme}: ${e.message}`);
            continue;
          }
          const wide = await page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1');
          if (wide) problems.push(`${name} ${width} ${scheme}: scrolls sideways (${await page.evaluate('document.documentElement.scrollWidth')} px)`);
          await full(page, path.join(outDir, `${name}-${width}-${scheme}.png`));
          say(`${name} ${width} ${scheme}: ${r.ms} ms by ${r.how}${wide ? ' SIDEWAYS' : ''}`);
        }
        if (page.errors.length) problems.push(`${width} ${scheme}: console errors: ${page.errors.join(' | ')}`);
      } finally { await page.close(); }
    }
  }
  say(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'no sideways scroll, no console errors');
  if (problems.length) process.exitCode = 1;
}

async function search(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const page = await browser(1360, 'dark');
  try {
    await signIn(page);
    await sleep(800);
    const key = (k, code, text) => page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, text, windowsVirtualKeyCode: code === 'Slash' ? 191 : code === 'ArrowDown' ? 40 : code === 'Enter' ? 13 : code === 'Escape' ? 27 : 0 })
      .then(() => page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code }));
    // "/" from the overview opens it, and the field has the focus.
    await key('/', 'Slash', '/');
    await page.waitFor('document.activeElement?.id === "search-q"', 5000);
    const term = arg2 ?? 'lab';
    await page.send('Input.insertText', { text: term });
    await page.waitFor('document.querySelectorAll(".search-hit").length > 0', 10_000);
    await sleep(600);
    const hits = await page.evaluate('[...document.querySelectorAll(".search-results li")].map((l) => l.innerText.replace(/\\n/g, " | "))');
    say(`"${term}": ${hits.length} rows\n  ${hits.join('\n  ')}`);
    await page.screenshot(path.join(outDir, `search-${term}.png`));
    await key('ArrowDown', 'ArrowDown');
    await key('ArrowDown', 'ArrowDown');
    const chosen = await page.evaluate('document.querySelector(".search-hit.selected")?.innerText.replace(/\\n/g, " | ")');
    await key('Enter', 'Enter', '\r');
    await sleep(1500);
    say(`ArrowDown twice, Enter: "${chosen}" -> ${await page.evaluate('location.pathname + location.search + location.hash')}`);
    if (page.errors.length) say(`console errors: ${page.errors.join(' | ')}`);
  } finally { await page.close(); }
}
const arg2 = args[2] && !args[2].startsWith('--') ? args[2] : undefined;

async function time(runs) {
  const page = await browser(1360, 'dark');
  const out = [];
  try {
    await signIn(page);
    for (const [label, p, landmark, name] of await pageList(page)) {
      const ms = [];
      for (let i = 0; i < runs; i++) {
        await page.goto(`${BASE}/`);
        await page.waitText('Inventory', 30_000);
        const t0 = Date.now();
        await page.goto(`${BASE}${p}`);
        try { await page.waitText(landmark, 30_000); } catch { ms.push(NaN); continue; }
        ms.push(Date.now() - t0);
      }
      const sorted = ms.filter(Number.isFinite).sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      // The slowest API call the page made, as the browser measured it.
      const api = await page.evaluate(`performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/')).map((e) => [new URL(e.name).pathname, Math.round(e.duration)]).sort((a, b) => b[1] - a[1]).slice(0, 2)`);
      out.push(`${name.padEnd(22)} ${String(median).padStart(5)} ms (median of ${sorted.length}, a full load)  slowest calls: ${api.map(([u, d]) => `${u} ${d} ms`).join(', ')}`);
      void label;
    }
  } finally { await page.close(); }
  say(`\n${out.join('\n')}`);
}

const commands = { pages: () => pages(arg), search: () => search(arg), time: () => time(Number(arg ?? 3)) };
if (!commands[cmd]) {
  console.error('usage: node scripts/check-ui.mjs pages <out dir> | search <out dir> [term] | time <runs>');
  process.exit(2);
}
commands[cmd]().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error('FAILED:', e.message); process.exit(1); });
