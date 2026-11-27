// Brief continuation 6 (items 35 to 43) on the lab: owner actions are clicks in headless Edge on
// lab-app, as in scripts/lab.mjs and scripts/lab-promises.mjs (whose helpers this reuses).
//
//   node scripts/lab-c6.mjs verdict                       the overview's verdict, from the API
//   node scripts/lab-c6.mjs identity-first <name> <address> <shot>
//                                                         item 36 (1): a new Linux target's first connection, the
//                                                         identity dialog cropped; the target and its key removed after
//   node scripts/lab-c6.mjs preflight-dialog <target> <shot>   item 36 (2): the preflight dialog, cropped
//   node scripts/lab-c6.mjs page <path> <landmark> <shot> [--theme dark|light] [--width 1360]
//   node scripts/lab-c6.mjs schedule-version <schedule> <vN>   pin a version (dry run first), then Run now
//                                                         a whole page in one theme
import fs from 'node:fs';
import path from 'node:path';
import { browser, signIn, open, say, sleep, get, call, apiLogin, rowButton, dialogText, saveText, ssh, SHOTS } from './lab.mjs';

/** The open dialog (".modal"), cut out of the page at its own size. */
export async function dialogShot(page, name, note) {
  await sleep(600);
  const box = await page.evaluate('(() => { const r = document.querySelector(".modal").getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()');
  const r = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height), scale: 1 } });
  const file = path.join(SHOTS, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  if (note) saveText(name, note);
  say(`saved ${file} (${Math.round(box.width)} x ${Math.round(box.height)})`);
  return { file, width: Math.round(box.width), height: Math.round(box.height) };
}

export async function verdict() {
  await apiLogin();
  const { status } = await get('/api/v1/status');
  say(status.onPlan ? 'ON PLAN' : `${status.items.length} item(s):`);
  for (const i of status.items) say(`  [${i.severity}] ${i.title}: ${i.detail.slice(0, 220)} (${i.link})`);
  say(`facts: ${JSON.stringify(status.facts)}`);
  return status;
}

/**
 * Item 36 (1): the identity dialog of a first connection. A new Linux target through the form with
 * a new key; the test stops at "Confirm identity" because nothing is trusted for that address yet.
 * The fingerprint shown is compared with the machine's own key, read from inside; the identity is not
 * trusted, and the target and its key are deleted again, so nothing in the app changes.
 */
export async function identityFirst(name, address, shotName, note) {
  const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/machines', 'Add machine');
    await page.click('Add machine');
    await page.waitText('SSH user on the target');
    await page.fill('Type', 'linux');
    await page.fill('Name', name);
    await page.fill('Address', address);
    await page.fill('SSH key', 'New key for this target (recommended)');
    await page.fill('SSH user on the target', 'liminal');
    await page.click('Add machine', { within: '.modal' });
    await page.waitText(`Install the key for ${name}`, 30_000);
    await page.click('I installed it: test the connection');
    await page.waitText('Confirm identity', 60_000);
    const text = await dialogText(page);
    const shown = /SHA256:[A-Za-z0-9+/]{43}/.exec(text)?.[0];
    const real = ssh(name, 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub').split(/\s+/)[1];
    say(`host key shown: ${shown}; on the machine: ${real}`);
    if (shown !== real) throw new Error('the fingerprint does not match the machine');
    await dialogShot(page, shotName, `${note}\n\nThe dialog's text:\n\n${text}\n\nCompared from inside the machine (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub): ${real}. Not trusted; the target and its key were deleted again.`);
  } finally { await page.close(); }
  // Clean up through the API: the target, then the key made for it.
  await apiLogin();
  const t = (await get('/api/v1/targets')).targets.find((x) => x.name === name);
  if (t) {
    await call('DELETE', `/api/v1/targets/${t.id}`);
    const creds = (await get('/api/v1/credentials')).credentials ?? [];
    const c = creds.find((x) => x.id === t.credentialId);
    if (c) await call('DELETE', `/api/v1/credentials/${c.id}`);
    say(`deleted the target ${name}${c ? ` and its key ${c.name}` : ''}`);
  }
}

/** Item 36 (2): the preflight dialog of a target, cut out, in the night theme. */
export async function preflightDialog(name, shotName, note) {
  const page = await browser({ width: 1360, height: 1200, scheme: 'dark' });
  try {
    await signIn(page);
    await rowButton(page, name, 'Preflight');
    await page.waitFor('document.body.innerText.includes("Checked ")', 180_000);
    const text = await dialogText(page);
    const bad = text.split('\n').filter((l) => /^[✗×!⚠]/.test(l.trim()));
    if (bad.length) say(`not every line passed:\n${bad.join('\n')}`);
    return await dialogShot(page, shotName, `${note}\n\nThe dialog's text:\n\n${text}`);
  } finally { await page.close(); }
}

/** A whole page in one theme. */
export async function pageShot(p, landmark, shotName, { scheme = 'dark', width = 1360, note } = {}) {
  const page = await browser({ width, height: 900, scheme });
  try {
    await signIn(page);
    await open(page, p, landmark);
    await sleep(2500);
    const { shot } = await import('./lab.mjs');
    await shot(page, shotName);
    if (note) saveText(shotName, note);
    if (page.errors.length) say(`console errors: ${page.errors.join(' | ')}`);
  } finally { await page.close(); }
}

async function scheduleByName(name) {
  await apiLogin();
  const s = (await get('/api/v1/schedules')).schedules.find((x) => x.name === name);
  if (!s) throw new Error(`no schedule named ${name}`);
  return s;
}

/**
 * A schedule pinned to another version through its Edit form (saving a new version starts a dry
 * run first), then Run now once the dry run has passed; follows the run's job to its end.
 */
export async function scheduleVersion(name, version) {
  const { waitJob } = await import('./lab.mjs');
  const s = await scheduleByName(name);
  const before = s.lastRun?.id;
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, `/schedules/${s.id}`, 'History');
    await page.click('Edit');
    await page.waitText('Version (pinned)');
    await page.fill('Version (pinned)', version);
    await page.click('Save', { within: '.modal' });
    await page.waitFor('!document.querySelector(".modal")', 30_000);
  } finally { await page.close(); }
  let dryId;
  for (let i = 0; i < 30 && !dryId; i++) {
    const l = (await scheduleByName(name)).lastRun;
    if (l && l.id !== before) dryId = l.targets.find((t) => t.jobId)?.jobId;
    if (!dryId) await sleep(2000);
  }
  const dj = await waitJob(dryId);
  say(`dry run of ${version}: ${dj.status}`);
  if (dj.status !== 'succeeded') throw new Error(`the dry run ended ${dj.status}`);
  const page2 = await browser({ height: 1000 });
  try {
    await signIn(page2);
    await open(page2, `/schedules/${s.id}`, 'History');
    await page2.click('Run now');
    await sleep(3000);
  } finally { await page2.close(); }
  let jobId;
  for (let i = 0; i < 30 && !jobId; i++) {
    jobId = (await scheduleByName(name)).lastRun?.targets.find((t) => t.jobId && t.jobId !== dryId)?.jobId;
    if (!jobId) await sleep(2000);
  }
  const j = await waitJob(jobId);
  say(`run of ${version}: job ${jobId} ${j.status}: ${j.summary ?? ''}`);
  return j;
}

/** The Overview's update count of a target, then "Offer again" beside its one held version. */
export async function releaseOne(name) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await page.waitText(name, 20_000);
    const clicked = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.name')?.textContent.trim() === ${JSON.stringify(name)} && /(Linux|Windows) (target|machine)/.test(r.textContent));
      const b = row && [...row.querySelectorAll('button')].find((x) => /update|up to date/.test(x.textContent));
      if (!b) return false; b.click(); return true;
    })()`);
    if (!clicked) throw new Error('no update count on the overview');
    await page.waitText('Pending updates:');
    await page.evaluate('window.confirm = () => true');
    await page.waitFor('[...document.querySelectorAll(".modal button")].some((b) => b.textContent.trim() === "Offer again")', 20_000);
    await page.click('Offer again', { within: '.modal' });
    await page.waitFor('!(document.querySelector(".modal")?.innerText ?? "").includes("held back")', 120_000);
    say(`${name}: "Offer again" clicked`);
  } finally { await page.close(); }
}

/** The overview's inventory: Acknowledge on every new item, one click at a time. */
export async function acknowledgeAll() {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await sleep(1500);
    for (let i = 0; i < 20; i++) {
      const n = await page.evaluate('[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Acknowledge").length');
      if (!n) break;
      await page.click('Acknowledge');
      await sleep(1500);
    }
    say(`acknowledged; left: ${await page.evaluate('[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Acknowledge").length')}`);
  } finally { await page.close(); }
}

/** Patch now on a target's row; returns the job id at once, without waiting for it. */
export async function patchStart(name) {
  const { jobIdFromUrl } = await import('./lab.mjs');
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await rowButton(page, name, 'Patch');
    await page.click('Patch now');
    const id = await jobIdFromUrl(page);
    say(`patch job ${id} started on ${name}`);
    return id;
  } finally { await page.close(); }
}

/** Waits until a job's step with this key is running (or the job has ended). */
export async function waitStep(jobId, key, timeoutMs = 600_000) {
  await apiLogin();
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const j = await get(`/api/v1/jobs/${jobId}`);
    const step = (j.steps ?? []).find((s) => s.key === key);
    if (step?.status === 'running' || ['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(j.job?.status ?? j.status)) return j;
    await sleep(2000);
  }
  throw new Error(`step ${key} of ${jobId} never ran`);
}

/** The overview's Discover now. */
export async function discoverNow() {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await page.click('Discover now');
    await sleep(6000);
    say('discovered');
  } finally { await page.close(); }
}

/** The Status page and the wall view, night theme at 1360 px, with a note in each text file. */
export async function statusShots(prefix, note) {
  for (const [p, landmark, name] of [['/status', 'Open the wall view', 'status'], ['/wall', 'machine', 'wall']]) {
    const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
    try {
      await signIn(page);
      await open(page, p, landmark);
      await sleep(2500);
      const { shot } = await import('./lab.mjs');
      await shot(page, `${prefix}-${name}`);
      saveText(`${prefix}-${name}`, `${note}\n\nThe page's text:\n\n${await page.evaluate('document.querySelector("main, .wall")?.innerText ?? ""')}`);
      if (page.errors.length) say(`console errors: ${page.errors.join(' | ')}`);
    } finally { await page.close(); }
  }
}

/**
 * Item 31's check for the pages given ("<path>|<landmark>|<name>"): both themes at 1360 and 390 px,
 * a screenshot each into outDir, and a problem for any horizontal page scroll or console error.
 */
export async function pagesCheck(outDir, specs) {
  const { shot } = await import('./lab.mjs');
  fs.mkdirSync(outDir, { recursive: true });
  const problems = [];
  for (const scheme of ['light', 'dark']) {
    for (const width of [1360, 390]) {
      const page = await browser({ width, height: 900, scheme });
      try {
        await signIn(page);
        for (const spec of specs) {
          const [p, landmark, name] = spec.split('|');
          await open(page, p, landmark);
          await sleep(1500);
          if (await page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1')) problems.push(`${name} ${scheme} ${width}: horizontal page scroll`);
          await shot(page, `${name}-${scheme}-${width}`, { dir: outDir });
        }
        if (page.errors.length) problems.push(`${scheme} ${width}: console errors: ${page.errors.join(' | ')}`);
      } finally { await page.close(); }
    }
  }
  say(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : `${specs.length} page(s), both themes, 1360 and 390 px: no console errors, no horizontal scroll`);
  return problems;
}

/** Item 38: Settings, This app, Scan now; waits for the scan, then the page in the night theme. */
export async function selfScan(shotName, note) {
  const { shot } = await import('./lab.mjs');
  const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/settings#self', 'Scan now');
    const t0 = Date.now();
    await page.click('Scan now');
    await page.waitFor('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Scanning…")', 20_000).catch(() => {});
    await page.waitFor('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Scan now" && !b.disabled)', 25 * 60_000);
    say(`scan finished in ${Math.round((Date.now() - t0) / 1000)} s`);
    await sleep(1500);
    await shot(page, shotName);
    saveText(shotName, `${note}\n\nThe page's text:\n\n${await page.evaluate('document.querySelector("main")?.innerText ?? ""')}`);
  } finally { await page.close(); }
}

/**
 * Item 39: Settings, Backups with lab-pbs. The token secret comes from .dev/lab and is typed into the
 * form, never printed. The certificate the app shows is compared with what lab-pbs reports from inside
 * before it is trusted. Then the preflight and Read the backups now; shots in the night theme.
 */
export async function backupsSetup(host, tokenId, prefix) {
  const { shot } = await import('./lab.mjs');
  const LABDIR = path.resolve(import.meta.dirname, '..', '.dev', 'lab');
  const secret = /"value"\s*:\s*"([^"]+)"/.exec(fs.readFileSync(path.join(LABDIR, 'pbs-token-liminal.json'), 'utf8'))?.[1];
  if (!secret) throw new Error('no token secret in .dev/lab/pbs-token-liminal.json');
  const real = fs.readFileSync(path.join(LABDIR, 'pbs-fingerprint.txt'), 'utf8').trim().toUpperCase();
  const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/settings#backups', 'Backup server address');
    await page.fill('Backup server address', host);
    await page.fill('Port', '8007');
    await page.fill('Token id', tokenId);
    await page.fill('Token secret', secret);
    await page.fill('A guest needs a backup newer than (days)', '7');
    await page.click('Save');
    await sleep(1500);
    await page.click('Test the server');
    await page.waitText('Certificate', 30_000);
    await sleep(1000);
    const text = await page.evaluate('document.querySelector("main")?.innerText ?? ""');
    const shown = /Certificate ([0-9A-Fa-f:]{95})/.exec(text)?.[1]?.toUpperCase();
    say(`certificate shown: ${shown}; lab-pbs from inside: ${real}`);
    if (!shown || shown !== real) throw new Error('the certificate does not match lab-pbs: not trusting it');
    await shot(page, `${prefix}-1-new-certificate`);
    await page.click('Trust and continue');
    await page.waitText('Backups readable', 30_000);
    await sleep(1000);
    await shot(page, `${prefix}-2-preflight`);
    saveText(`${prefix}-2-preflight`, await page.evaluate('document.querySelector("main")?.innerText ?? ""'));
  } finally { await page.close(); }
  await backupsRead(`${prefix}-3-what-it-holds`);
}

/** Settings, Backups: Read the backups now, then the page (headings are uppercased by CSS: wait on body text). */
export async function backupsRead(shotName) {
  const { shot } = await import('./lab.mjs');
  const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/settings#backups', 'Backup server address');
    await page.click('Read the backups now');
    await page.waitFor('/no backup newer than|has a backup newer than/.test(document.body.innerText)', 60_000);
    await sleep(1500);
    await shot(page, shotName);
    saveText(shotName, await page.evaluate('document.querySelector("main")?.innerText ?? ""'));
  } finally { await page.close(); }
}

/** Settings, Backups: Test the server again; a shot of the result. */
export async function backupsTest(shotName, note) {
  const { shot } = await import('./lab.mjs');
  const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/settings#backups', 'Backup server address');
    await page.click('Test the server');
    await page.waitText('Token rights', 30_000);
    await sleep(1000);
    await shot(page, shotName);
    saveText(shotName, `${note}\n\n${await page.evaluate('document.querySelector("main")?.innerText ?? ""')}`);
  } finally { await page.close(); }
}

/** Item 40: the Outside services page: Confirm this address on each service, Check now, a shot. */
export async function outsideConfirm(shotName) {
  const { shot } = await import('./lab.mjs');
  const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/m/outside-status', 'Add a service');
    for (let i = 0; i < 5; i++) {
      const n = await page.evaluate('[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Confirm this address").length');
      if (!n) break;
      await page.click('Confirm this address');
      await sleep(1500);
    }
    await page.click('Check now');
    await page.waitFor('!/not checked yet|Checking…/.test(document.querySelector("main").innerText)', 60_000);
    await sleep(1500);
    await shot(page, shotName);
    saveText(shotName, await page.evaluate('document.querySelector("main")?.innerText ?? ""'));
  } finally { await page.close(); }
}

/** Item 40: Stop checking every confirmed service (its address unconfirmed again). */
export async function outsideUnconfirm() {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/m/outside-status', 'Add a service');
    await page.evaluate('window.confirm = () => true');
    for (let i = 0; i < 10; i++) {
      const n = await page.evaluate('[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Stop checking").length');
      if (!n) break;
      await page.click('Stop checking');
      await sleep(1500);
    }
    say(`unconfirmed; confirmed left: ${await page.evaluate('[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Stop checking").length')}`);
  } finally { await page.close(); }
}

/** Item 41: Portals: every suggestion added through its form, the wall display on; the rel of each link read back. */
export async function portalsDemo(shotName) {
  const { shot } = await import('./lab.mjs');
  const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/portals', 'Add a link');
    for (let i = 0; i < 6; i++) {
      const n = await page.evaluate('[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Add…").length');
      if (!n) break;
      await page.click('Add…');
      await page.waitText('Save', 10_000);
      await page.click('Save');
      await sleep(1500);
    }
    if (!(await page.evaluate('document.querySelector(\'input[type="checkbox"]\').checked'))) {
      await page.evaluate('document.querySelector(\'input[type="checkbox"]\').click()');
      await sleep(1500);
    }
    const rels = await page.evaluate('[...document.querySelectorAll(".portal-list a")].map((a) => a.getAttribute("target") + " " + a.getAttribute("rel") + " " + a.getAttribute("href"))');
    say(`links: ${JSON.stringify(rels)}`);
    await shot(page, shotName);
    saveText(shotName, `${await page.evaluate('document.querySelector("main")?.innerText ?? ""')}\n\nEach link's target, rel and address, read from the page: ${JSON.stringify(rels)}`);
  } finally { await page.close(); }
}

/** Item 42: Settings, Mail and notifications: an ntfy channel through the form, then Send a test. */
export async function channelNtfy(url, shotName) {
  const { shot } = await import('./lab.mjs');
  const page = await browser({ width: 1360, height: 1000, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/settings#notifications', 'Add the channel');
    await page.fill('Name', 'Lab phone');
    await page.fill('Topic address', url);
    await page.click('Add the channel');
    await page.waitText('Send a test', 20_000);
    await sleep(1000);
    await page.click('Send a test');
    await page.waitText('A test was sent to Lab phone', 30_000);
    await sleep(1000);
    await shot(page, shotName);
    const text = await page.evaluate('document.querySelector("main")?.innerText ?? ""');
    say(text.includes(url) ? 'THE ADDRESS IS SHOWN ON THE PAGE' : 'the address is not shown on the page');
    saveText(shotName, text);
  } finally { await page.close(); }
}

/** Item 42: Settings: remove every channel. */
export async function channelsRemove() {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/settings#notifications', 'Add the channel');
    await page.evaluate('window.confirm = () => true');
    for (let i = 0; i < 10; i++) {
      const n = await page.evaluate('[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Remove").length');
      if (!n) break;
      await page.click('Remove');
      await sleep(1500);
    }
    say('channels removed');
  } finally { await page.close(); }
}

/**
 * Item 43: the app tidied for the owner through its UI: the backup server removed (lab-pbs goes),
 * its portal link removed, the portals off the wall view.
 */
export async function closeTidy() {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await page.evaluate('window.confirm = () => true');
    await open(page, '/settings#backups', 'Backup server address');
    if (await page.evaluate('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Remove")')) {
      await page.evaluate('window.confirm = () => true');
      await page.click('Remove');
      await sleep(1500);
      say('backup server removed from Settings, Backups');
    }
    await open(page, '/portals', 'Add a link');
    await page.evaluate('window.confirm = () => true');
    const removed = await page.evaluate(`(() => { const li = [...document.querySelectorAll('.portal-list li')].find((l) => l.textContent.includes('Proxmox Backup Server') && l.querySelector('button.danger')); if (!li) return false; li.querySelector('button.danger').click(); return true; })()`);
    await sleep(1500);
    if (removed) say('the backup server portal removed');
    if (await page.evaluate('document.querySelector(\'input[type="checkbox"]\')?.checked === true')) {
      await page.evaluate('document.querySelector(\'input[type="checkbox"]\').click()');
      await sleep(1500);
      say('portals off the wall view');
    }
  } finally { await page.close(); }
}

const [cmd, ...rest] = process.argv.slice(2);
const opt = (k, d) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : d; };
const run = {
  verdict: () => verdict(),
  'identity-first': () => identityFirst(rest[0], rest[1], rest[2], opt('note', '')),
  'preflight-dialog': () => preflightDialog(rest[0], rest[1], opt('note', '')),
  page: () => pageShot(rest[0], rest[1], rest[2], { scheme: opt('theme', 'dark'), width: Number(opt('width', 1360)), note: opt('note') }),
  'schedule-version': () => scheduleVersion(rest[0], rest[1]),
  'release-one': () => releaseOne(rest[0]),
  'acknowledge-all': () => acknowledgeAll(),
  'patch-start': () => patchStart(rest[0]),
  'wait-step': () => waitStep(rest[0], rest[1]),
  'discover-now': () => discoverNow(),
  'status-shots': () => statusShots(rest[0], opt('note', '')),
  'pages-check': () => pagesCheck(rest[0], rest.slice(1)),
  'self-scan': () => selfScan(rest[0], opt('note', '')),
  'backups-setup': () => backupsSetup(rest[0], rest[1], rest[2]),
  'backups-test': () => backupsTest(rest[0], opt('note', '')),
  'backups-read': () => backupsRead(rest[0]),
  'outside-confirm': () => outsideConfirm(rest[0]),
  'outside-unconfirm': () => outsideUnconfirm(),
  'portals-demo': () => portalsDemo(rest[0]),
  'channel-ntfy': () => channelNtfy(rest[0], rest[1]),
  'channels-remove': () => channelsRemove(),
  'close-tidy': () => closeTidy(),
}[cmd];
if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')}` || process.argv[1]?.endsWith('lab-c6.mjs')) {
  if (!run) { console.error('unknown command'); process.exit(2); }
  run().catch((e) => { console.error(e.stack ?? e); process.exit(1); });
}
