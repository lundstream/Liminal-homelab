// Drives the app on the lab host (docs/lab.md) the way the owner would: every owner action
// is a click in a real browser (headless Edge through scripts/lib/cdp.mjs), and the HTTP API
// is used to follow jobs and read results. Root on the lab host (`ssh liminal-lab`) and the
// lab admin on the guests are used only to prepare and to check from outside.
//
//   node scripts/lab.mjs cert                     pin the app's self-signed certificate (.dev/lab)
//   node scripts/lab.mjs setup                    first sign-in: create the admin in the browser
//   node scripts/lab.mjs mail                     the lab mail catcher, Settings > Mail, a test mail
//   node scripts/lab.mjs proxmox                  scenario "The Proxmox token": credential, node, test, trust
//   node scripts/lab.mjs linux <name> <address>   scenario A steps 1-2 on a Linux VM (user, key, test, trust)
//   node scripts/lab.mjs preflight <name> <shot>  the Preflight dialog: screenshot and its lines as text
//   node scripts/lab.mjs dry <name> <shot>        "Next: dry run" from the preflight; the plan
//   node scripts/lab.mjs patch <name> <shot> [--frames <dir>]   "Patch now", followed to the end
//   node scripts/lab.mjs check-add <name> <exit code> <command...>   Checks > Command exit code
//   node scripts/lab.mjs check-remove <name>      Checks > Remove (every extra check)
//   node scripts/lab.mjs collect <name>           Collect now (state and pending updates)
//   node scripts/lab.mjs updates <name>           the pending updates as the API lists them
//   node scripts/lab.mjs shot <path> <landmark> <shot>   any page of the app
//   node scripts/lab.mjs job <id> <shot>          a job page and its text export
//   node scripts/lab.mjs mails [since ISO]        the mails the lab catcher received
//   node scripts/lab.mjs mailshot <subject text> <shot>   a mail in the catcher's UI
//   node scripts/lab.mjs pve <hash path> <landmark> <shot>   a page of the Proxmox UI as the read-only lab viewer
//   node scripts/lab.mjs console <vmid> <shot>    the VM's screen (QEMU screendump, read only)
//
// Shots go to docs/competition/screens/real/<shot>.png (and .txt for logs and dialog text).
// Secrets (passwords, the token secret, keys) come from .dev/lab/ and are never printed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/cdp.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const LAB = path.join(REPO, '.dev', 'lab');
const CFG_FILE = path.join(LAB, 'lab.json');
const SSH_CFG = path.join(LAB, 'ssh_config');
const CERT = path.join(LAB, 'app-cert.pem');
export const SHOTS = path.join(REPO, 'docs', 'competition', 'screens', 'real');
const cfg = fs.existsSync(CFG_FILE) ? JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) : {};
const saveCfg = () => fs.writeFileSync(CFG_FILE, `${JSON.stringify(cfg, null, 2)}\n`);
const APP_HOST = cfg.appHost ?? '192.168.1.220';
const BASE = `https://${APP_HOST}`;

// Node's fetch checks the app's certificate against the pinned copy, and the Proxmox UI's
// against the node's own CA (no "ignore errors").
const BUNDLE = path.join(LAB, 'ca-bundle.pem');
if (!process.env.NODE_EXTRA_CA_CERTS && fs.existsSync(BUNDLE) && process.argv[2] !== 'cert') {
  const r = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_EXTRA_CA_CERTS: BUNDLE } });
  process.exit(r.status ?? 1);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19);
export const say = (...a) => console.log(stamp(), ...a);

/** A command on a lab guest as the lab admin (never the app's user). */
export const ssh = (host, cmd, input) => execFileSync('ssh', ['-F', SSH_CFG, '-o', 'BatchMode=yes', host, cmd], { encoding: 'utf8', input, maxBuffer: 64e6 }).trim();
/** A command on the lab host as root: preparing and checking from outside only. */
export const root = (cmd, input) => execFileSync('ssh', ['-o', 'BatchMode=yes', 'liminal-lab', cmd], { encoding: 'utf8', input, maxBuffer: 64e6 }).trim();

// ---------------------------------------------------------------------------
// HTTP API (reads, and following jobs)
// ---------------------------------------------------------------------------
let cookie = '';
export async function call(method, p, body) {
  const headers = { cookie };
  if (method !== 'GET') headers['X-Liminal'] = '1';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${typeof data === 'object' ? data?.error : data}`);
  return data;
}
export const get = (p) => call('GET', p);
export async function apiLogin() {
  if (!cookie) await call('POST', '/api/v1/auth/login', { username: cfg.user, password: cfg.password });
}
export async function targetByName(name) {
  await apiLogin();
  const t = (await get('/api/v1/targets')).targets.find((x) => x.name === name);
  if (!t) throw new Error(`no target named ${name}`);
  return t;
}
export async function logText(jobId) {
  await apiLogin();
  return (await fetch(`${BASE}/api/v1/jobs/${jobId}/log.txt`, { headers: { cookie } })).text();
}

const TERMINAL = ['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'];
/** Follows a job through the API, printing each step change; returns the finished job. */
export async function waitJob(jobId, { timeoutMs = 120 * 60_000, quiet = false } = {}) {
  await apiLogin();
  const seen = new Map();
  const end = Date.now() + timeoutMs;
  for (;;) {
    const d = await get(`/api/v1/jobs/${jobId}?afterLogId=999999999`);
    for (const s of d.steps) {
      const key = `${s.status}:${s.attempt}`;
      if (seen.get(s.seq) !== key) {
        seen.set(s.seq, key);
        if (s.status !== 'pending' && !quiet) say(`   step ${s.seq + 1} ${s.title}: ${s.status}${s.attempt > 1 ? ` (attempt ${s.attempt})` : ''}${s.error ? ` | ${s.error.split('\n')[0].slice(0, 200)}` : ''}`);
      }
    }
    if (TERMINAL.includes(d.job.status)) {
      say(`job ${jobId}: ${d.job.status}: ${d.job.summary}`);
      return d.job;
    }
    if (Date.now() > end) throw new Error(`timed out following job ${jobId}`);
    await sleep(3000);
  }
}

// ---------------------------------------------------------------------------
// The browser
// ---------------------------------------------------------------------------
export async function browser({ width = 1360, height = 900, scheme = 'light' } = {}) {
  if (!cfg.spki) throw new Error('run "node scripts/lab.mjs cert" first');
  const args = [`--ignore-certificate-errors-spki-list=${[cfg.spki, cfg.pveSpki].filter(Boolean).join(',')}`];
  const page = await launch({ width, height, colorScheme: scheme, args });
  page.size = { width, height };
  return page;
}
export async function signIn(page) {
  await page.goto(`${BASE}/`);
  await page.waitFor('document.querySelector("#u") || document.querySelector("nav")', 20_000);
  if (await page.evaluate('!!document.querySelector("#u")')) {
    await page.fill('Username', cfg.user);
    await page.fill('Password', cfg.password);
    await page.click('Sign in');
    await page.waitFor('!!document.querySelector("nav")', 20_000);
  }
}
/** Opens a page of the app inside the single-page app (no reload) and waits for a landmark. */
export async function open(page, p, landmark) {
  await page.goto(`${BASE}${p}`);
  if (landmark) await page.waitText(landmark, 30_000);
}
/** Saves the whole page (or the open dialog) as docs/competition/screens/real/<name>.png. */
export async function shot(page, name, { full = true, dir = SHOTS } = {}) {
  const { width, height } = page.size;
  if (full) {
    const h = await page.evaluate('Math.min(7000, Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, (document.querySelector(".modal")?.scrollHeight ?? 0) + 140))');
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: Math.max(height, h), deviceScaleFactor: 1, mobile: false });
    await sleep(300);
  }
  const file = path.join(dir, `${name}.png`);
  await page.screenshot(file);
  if (full) await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  say(`saved ${path.relative(REPO, file)}`);
  return file;
}
export function saveText(name, text) {
  const file = path.join(SHOTS, `${name}.txt`);
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
  say(`saved ${path.relative(REPO, file)}`);
}
/** Clicks a button in the Targets table row of a target. */
export async function rowButton(page, targetName, button) {
  await open(page, '/targets', 'Add target');
  await page.waitText(targetName, 20_000);
  const ok = await page.evaluate(`(() => {
    const row = [...document.querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent.trim().startsWith(${JSON.stringify(targetName)}));
    const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(button)});
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!ok) throw new Error(`no ${button} button on the row of ${targetName}`);
  await sleep(400);
}
/** The text of the open dialog. */
export const dialogText = (page) => page.evaluate('document.querySelector(".modal")?.innerText ?? ""');
export const jobIdFromUrl = async (page) => {
  await page.waitFor('/^\\/jobs\\/[0-9a-f-]{36}$/.test(location.pathname)', 30_000);
  return (await page.evaluate('location.pathname')).split('/').pop();
};
async function waitJobPage(page) {
  await page.waitText('Copy log as text', 30_000);
  await sleep(800);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------
async function cert() {
  const pem = ssh('lab-app', 'sudo cat /etc/liminal/tls/cert.pem');
  const x = new crypto.X509Certificate(pem);
  fs.writeFileSync(CERT, `${pem}\n`);
  cfg.appHost = APP_HOST;
  cfg.spki = crypto.createHash('sha256').update(x.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  const pve = root('cat /etc/pve/nodes/pve-p1/pve-ssl.pem');
  const px = new crypto.X509Certificate(pve);
  cfg.pveSpki = crypto.createHash('sha256').update(px.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  fs.writeFileSync(BUNDLE, `${pem}\n${root('cat /etc/pve/pve-root-ca.pem')}\n`);
  saveCfg();
  say(`app certificate pinned: ${x.subject.replace(/\n/g, ', ')}; SHA-256 ${x.fingerprint256}; valid to ${x.validTo}; names ${x.subjectAltName}`);
  say(`Proxmox certificate pinned for the read-only viewer: SHA-256 ${px.fingerprint256}`);
}

async function setup() {
  const token = ssh('lab-app', 'cd /opt/liminal-homelab && sudo docker compose exec -T app node server/dist/cli.js setup-token').split('\n').pop().trim();
  cfg.user = cfg.user ?? 'owner';
  cfg.password = cfg.password ?? crypto.randomBytes(18).toString('base64url');
  saveCfg();
  const page = await browser();
  try {
    await page.goto(`${BASE}/`);
    await page.waitFor('document.querySelector("#t") || document.querySelector("#u")', 20_000);
    if (!(await page.evaluate('!!document.querySelector("#t")'))) { say('setup was done already'); return; }
    await page.fill('Setup token', token);
    await page.fill('Username', cfg.user);
    await page.fill('Password', cfg.password);
    await page.fill('Repeat password', cfg.password);
    await page.click('Create admin');
    await page.waitFor('!!document.querySelector("nav")', 20_000);
    say(`admin "${cfg.user}" created through the setup page (password in .dev/lab/lab.json)`);
    await shot(page, '00-first-sign-in-overview');
    if (page.errors.length) say('console errors:', page.errors.join(' | '));
  } finally { await page.close(); }
}

async function mail() {
  const net = ssh('lab-app', 'sudo docker network ls --format "{{.Name}}" | grep liminal');
  const running = ssh('lab-app', 'sudo docker ps -a --format "{{.Names}}" | grep -x lab-mailcatcher || true');
  if (!running) {
    ssh('lab-app', `sudo docker run -d --name lab-mailcatcher --restart unless-stopped --network ${net} -p 127.0.0.1:8025:8025 axllent/mailpit:v1.33.0`);
    say(`mail catcher lab-mailcatcher (mailpit v1.33.0) started on ${net}; its inbox only on 127.0.0.1:8025 of lab-app`);
  }
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/settings', 'Mail and notifications');
    await page.click('Mail and notifications');
    await page.waitText('SMTP server');
    const on = await page.evaluate('[...document.querySelectorAll("label")].find((l) => l.textContent.trim() === "Send mail")?.querySelector("input")?.checked');
    if (!on) await page.click('Send mail');
    await page.fill('SMTP server', 'lab-mailcatcher');
    await page.fill('Security', 'none');
    await page.fill('Port', '1025');
    await page.fill('Sender', 'Homelab lab <homelab@lab.invalid>');
    await page.fill('Recipients (comma separated)', 'owner@lab.invalid');
    await page.fill('App address for links in mails', `${BASE}`);
    await page.click('Save');
    await page.waitText('Saved.');
    await page.click('Send a test mail');
    await page.waitFor('document.body.innerText.includes("The server answered") || document.querySelector(".alert.bad")', 30_000);
    const t = await page.evaluate('[...document.querySelectorAll(".alert")].map((a) => a.innerText).join(" | ")');
    say(`test mail: ${t}`);
  } finally { await page.close(); }
  say(mails());
}

async function proxmox() {
  const secret = JSON.parse(fs.readFileSync(path.join(LAB, 'proxmox-token.json'), 'utf8'));
  const page = await browser();
  try {
    await signIn(page);
    await apiLogin();
    const have = (await get('/api/v1/credentials')).credentials.some((c) => c.name === 'proxmox token');
    await open(page, '/targets', 'Add target');
    if (!have) {
      await page.click('Credentials');
      await page.click('Add credential');
      await page.waitText('Token secret');
      await page.fill('Type', 'proxmox_token');
      await page.fill('Name', 'proxmox token');
      await page.fill('Token id', secret['full-tokenid']);
      await page.fill('Token secret', secret.value);
      await page.click('Save', { within: '.modal' });
      await page.waitText('liminal@pve!patch');
      say('credential "proxmox token" saved through the form');
      await page.click('Targets');
    }
    await page.goto(`${BASE}/targets`);
    await page.waitText('Add target');
    await page.click('Add target');
    await page.waitText('Type');
    await page.fill('Type', 'proxmox');
    await page.fill('Name', 'pve-p1');
    await page.fill('Address', '192.168.1.12');
    await page.fill('API token', 'proxmox token');
    await page.fill('SSH key for the node', 'None (inventory only');
    await shot(page, 'proxmox-0-add-target');
    await page.click('Add target', { within: '.modal' });
    await page.waitText('Confirm identity', 30_000);
    const shown = (await dialogText(page)).match(/[0-9A-F]{2}(?::[0-9A-F]{2}){31}/)?.[0];
    const real = root('openssl x509 -in /etc/pve/nodes/pve-p1/pve-ssl.pem -noout -fingerprint -sha256').split('=').pop().trim();
    say(`TLS fingerprint shown: ${shown}\n          on the node (pve-ssl.pem): ${real}`);
    if (!shown || shown !== real) throw new Error('the fingerprint does not match the node: not trusting it');
    await shot(page, 'proxmox-1-confirm-identity');
    await page.click('Trust and continue');
    await page.waitFor('document.querySelector(".modal")?.innerText.includes("Connected.") || document.querySelector(".modal .alert.bad")', 60_000);
    saveText('proxmox-2-connected', await dialogText(page));
    await shot(page, 'proxmox-2-connected');
  } finally { await page.close(); }
}

/** Scenario A steps 2 and the key: add the target with a new key, install the key on the VM as the guide says, test and trust. */
async function linux(name, address) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/targets', 'Add target');
    await page.click('Add target');
    await page.waitText('SSH user on the target');
    await page.fill('Type', 'linux');
    await page.fill('Name', name);
    await page.fill('Address', address);
    await page.fill('SSH key', 'New key for this target (recommended)');
    await page.fill('SSH user on the target', 'liminal');
    await page.click('Add target', { within: '.modal' });
    await page.waitText(`Install the key for ${name}`, 30_000);
    const pub = await page.evaluate('document.querySelector(".modal pre.log")?.textContent.trim()');
    if (!pub?.startsWith('ssh-ed25519 ')) throw new Error('no public key in the dialog');
    await shot(page, `${name}-1-install-the-key`);
    // The guide's three commands, run on the VM by a user with sudo (the lab admin).
    ssh(name, `echo '${pub}' | sudo tee /home/liminal/.ssh/authorized_keys >/dev/null && sudo chown liminal:liminal /home/liminal/.ssh/authorized_keys && sudo chmod 600 /home/liminal/.ssh/authorized_keys`);
    say('public key installed on the VM with the guide\'s commands');
    await page.click('I installed it: test the connection');
    await page.waitText('Confirm identity', 30_000);
    const shown = (await dialogText(page)).match(/SHA256:[A-Za-z0-9+/=]+/)?.[0];
    const real = ssh(name, 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub').split(/\s+/)[1];
    say(`host key shown: ${shown}; on the VM: ${real}`);
    if (!shown || shown !== real) throw new Error('the host key does not match the VM: not trusting it');
    await page.click('Trust and continue');
    await page.waitFor('document.querySelector(".modal")?.innerText.includes("Connected.") || document.querySelector(".modal .alert.bad")', 60_000);
    saveText(`${name}-2-connected`, await dialogText(page));
    await shot(page, `${name}-2-connected`);
  } finally { await page.close(); }
  const t = await targetByName(name);
  say(`linked to guest: ${t.guestItemId ? 'yes' : 'NO'} (${t.guestLinkManual ? 'by hand' : 'automatically'})`);
}

/** Targets > the row's Test: the connection test dialog. */
async function testRow(name, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await rowButton(page, name, 'Test');
    await page.waitFor('/Connected\\.|Failed\\.|Confirm identity/.test(document.querySelector(".modal")?.innerText ?? "")', 120_000);
    const text = await dialogText(page);
    say(text.split('\n').slice(0, 4).join(' | '));
    if (shotName) { saveText(shotName, text); await shot(page, shotName); }
  } finally { await page.close(); }
}

async function preflight(name, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await rowButton(page, name, 'Preflight');
    await page.waitFor('document.body.innerText.includes("Checked ")', 120_000);
    saveText(shotName, await dialogText(page));
    await shot(page, shotName);
    return page.errors;
  } finally { await page.close(); }
}

async function dry(name, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await rowButton(page, name, 'Preflight');
    await page.waitFor('document.body.innerText.includes("Checked ")', 120_000);
    await page.click('Next: dry run');
    const id = await jobIdFromUrl(page);
    say(`dry run ${id}`);
    const job = await waitJob(id);
    await open(page, `/jobs/${id}`);
    await waitJobPage(page);
    await shot(page, shotName);
    saveText(shotName, await logText(id));
    return job;
  } finally { await page.close(); }
}

async function patch(name, shotName, framesDir) {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await rowButton(page, name, 'Patch');
    await page.click('Patch now');
    const id = await jobIdFromUrl(page);
    say(`patch job ${id}`);
    await waitJobPage(page);
    let job;
    if (framesDir) {
      fs.mkdirSync(framesDir, { recursive: true });
      let n = 0;
      const follower = waitJob(id).then((j) => { job = j; });
      while (!job) {
        const t0 = Date.now();
        await page.screenshot(path.join(framesDir, `frame-${String(++n).padStart(4, '0')}.png`));
        await sleep(Math.max(0, 2000 - (Date.now() - t0)));
      }
      await follower;
      for (let i = 0; i < 3; i++) { await sleep(2000); await page.screenshot(path.join(framesDir, `frame-${String(++n).padStart(4, '0')}.png`)); }
      say(`${n} frames, one every 2 s, in ${path.relative(REPO, framesDir)}`);
    } else {
      job = await waitJob(id);
    }
    await open(page, `/jobs/${id}`);
    await waitJobPage(page);
    await shot(page, shotName);
    saveText(shotName, await logText(id));
    if (page.errors.length) say('console errors:', page.errors.join(' | '));
    return job;
  } finally { await page.close(); }
}

async function checkAdd(name, exit, command) {
  const page = await browser();
  try {
    await signIn(page);
    await rowButton(page, name, 'Checks');
    await page.waitText('Health checks');
    await page.fill('Kind', 'command');
    await page.fill('Command (runs on the target)', command);
    await page.fill('Expected exit code', exit);
    await page.click('Add check');
    await page.waitText(`"${command}" exits ${exit}`);
    await shot(page, `${name}-check-added`);
    await page.click('Done');
  } finally { await page.close(); }
}

async function checkRemove(name) {
  const page = await browser();
  try {
    await signIn(page);
    await rowButton(page, name, 'Checks');
    await page.waitText('Health checks');
    while (await page.evaluate('[...document.querySelectorAll(".modal button")].some((b) => b.textContent.trim() === "Remove")')) {
      await page.click('Remove', { within: '.modal' });
      await sleep(800);
    }
    await page.waitText('No extra checks.');
    say(`${name}: no extra checks left`);
    await page.click('Done');
  } finally { await page.close(); }
}

/** The guide's path: the Overview, the target's update count, "Collect now" (D-159). */
async function collect(name, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await page.waitText(name, 20_000);
    const clicked = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.name')?.textContent.trim() === ${JSON.stringify(name)} && /(Linux|Windows) target/.test(r.textContent));
      const b = row && [...row.querySelectorAll('button')].find((x) => /update|up to date|Collect now/.test(x.textContent));
      if (!b) return row ? 'no button in: ' + row.innerText.replace(/\\n/g, ' ') : 'no row';
      b.click();
      return b.textContent.trim();
    })()`);
    say(`overview: clicked "${clicked}"`);
    if (clicked.startsWith('no ')) throw new Error(`the overview offers no way to collect: ${clicked}`);
    if (clicked === 'Collect now') {
      await page.waitFor(`![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Collecting…')`, 300_000);
    } else {
      await page.waitText('Pending updates:');
      await page.click('Collect now', { within: '.modal' });
      await page.waitFor('!(document.querySelector(".modal")?.innerText ?? "").includes("Collecting…")', 300_000);
      await sleep(1500);
      if (shotName) { saveText(shotName, await dialogText(page)); await shot(page, shotName); }
    }
  } finally { await page.close(); }
  await updates(name);
}

async function updates(name) {
  const t = await targetByName(name);
  const ups = (await get(`/api/v1/targets/${t.id}/updates`)).updates;
  const held = ups.filter((u) => u.heldAt);
  say(`${name}: ${ups.length} pending, ${ups.filter((u) => u.security).length} security, ${held.length} held`);
  return ups;
}

async function shotPage(p, landmark, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, decodeURIComponent(p), landmark);
    await sleep(1200);
    await shot(page, shotName);
    if (page.errors.length) say('console errors:', page.errors.join(' | '));
  } finally { await page.close(); }
}

async function job(id, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, `/jobs/${id}`);
    await waitJobPage(page);
    await shot(page, shotName);
    saveText(shotName, await logText(id));
  } finally { await page.close(); }
}

/** The mails the lab catcher received (mailpit's API, read on lab-app). */
export function mails(since) {
  const list = JSON.parse(ssh('lab-app', 'curl -s http://127.0.0.1:8025/api/v1/messages?limit=200'));
  const msgs = list.messages.filter((m) => !since || m.Created >= since);
  return msgs.map((m) => `${m.Created}  ${m.Subject}  (id ${m.ID})`).join('\n') || 'no mail';
}
export function mailText(id) {
  return JSON.parse(ssh('lab-app', `curl -s http://127.0.0.1:8025/api/v1/message/${id}`));
}

/** A mail in mailpit's own UI, through an SSH tunnel to lab-app (its inbox listens on 127.0.0.1 only). */
async function mailShot(subjectText, shotName) {
  const list = JSON.parse(ssh('lab-app', 'curl -s http://127.0.0.1:8025/api/v1/messages?limit=200')).messages;
  const m = list.find((x) => x.Subject.includes(subjectText));
  if (!m) throw new Error(`no mail with "${subjectText}"`);
  const msg = mailText(m.ID);
  saveText(shotName, `From: ${msg.From.Address}\nTo: ${msg.To.map((t) => t.Address).join(', ')}\nDate: ${msg.Date}\nSubject: ${msg.Subject}\n\n${msg.Text}`);
  const tunnel = spawn('ssh', ['-F', SSH_CFG, '-o', 'BatchMode=yes', '-N', '-L', '18025:127.0.0.1:8025', 'lab-app'], { stdio: 'ignore' });
  try {
    await sleep(2500);
    const page = await browser({ height: 1000 });
    try {
      await page.goto(`http://127.0.0.1:18025/view/${m.ID}`);
      await sleep(2500);
      await shot(page, shotName, { full: false });
    } finally { await page.close(); }
  } finally { tunnel.kill(); }
}

/** A page of the Proxmox UI, signed in as the read-only lab viewer (PVEAuditor), for the "Capture" points in Proxmox. */
async function pve(hashPath, landmark, shotName, clickTexts) {
  const viewer = JSON.parse(fs.readFileSync(path.join(LAB, 'pve-viewer.json'), 'utf8'));
  const res = await fetch('https://192.168.1.12:8006/api2/json/access/ticket', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: viewer.user, password: viewer.password }),
  }).catch((e) => { throw new Error(`Proxmox ticket: ${e.message}`); });
  const ticket = (await res.json()).data?.ticket;
  if (!ticket) throw new Error('no Proxmox ticket for the viewer');
  const page = await browser({ width: 1440, height: 900 });
  try {
    await page.send('Network.enable');
    await page.send('Network.setCookie', { name: 'PVEAuthCookie', value: ticket, domain: '192.168.1.12', path: '/', secure: true });
    await page.goto(`https://192.168.1.12:8006/#${decodeURIComponent(hashPath)}`);
    await sleep(3000);
    for (const text of (clickTexts ?? [])) {
      // ExtJS panels are not buttons: click the innermost visible element with exactly this text.
      const ok = await page.evaluate(`(() => {
        const els = [...document.querySelectorAll('span, div, a')].filter((e) => e.textContent.trim() === ${JSON.stringify(text)} && e.offsetParent !== null);
        const el = els.find((e) => ![...e.children].some((c) => c.textContent.trim() === ${JSON.stringify(text)})) ?? els[0];
        if (!el) return false;
        for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, view: window }));
        return true;
      })()`);
      if (!ok) throw new Error(`Proxmox UI: nothing to click named ${text}`);
      await sleep(2000);
    }
    await page.waitText(decodeURIComponent(landmark), 30_000);
    await sleep(2500);
    await shot(page, shotName, { full: false });
  } finally { await page.close(); }
}

/** The VM's screen through QEMU's screendump (read only), as PNG. */
async function consoleShot(vmid, shotName) {
  if (Number(vmid) < 9000 || Number(vmid) > 9099) throw new Error('lab VMs only');
  root(`rm -f /tmp/lab-screen.png; echo "screendump /tmp/lab-screen.png -f png" | qm monitor ${Number(vmid)} >/dev/null`);
  const png = execFileSync('ssh', ['-o', 'BatchMode=yes', 'liminal-lab', 'cat /tmp/lab-screen.png'], { maxBuffer: 64e6 });
  const file = path.join(SHOTS, `${shotName}.png`);
  fs.writeFileSync(file, png);
  say(`saved ${path.relative(REPO, file)}`);
}

/**
 * Moves the committed branches to lab-app as a git bundle over SSH (no GitHub credentials in
 * the lab), into the local bare repository that is the clone's origin, then updates the app
 * exactly as the README says: `git pull`, then `./deploy/update.sh`.
 */
async function deploy() {
  const bundle = path.join(LAB, 'liminal-homelab.bundle');
  execFileSync('git', ['bundle', 'create', '-q', bundle, 'main', 'item-16'], { cwd: REPO });
  execFileSync('scp', ['-F', SSH_CFG, '-q', bundle, 'lab-app:/tmp/liminal-homelab.bundle']);
  ssh('lab-app', 'sudo git -C /srv/git/liminal-homelab.git fetch -q /tmp/liminal-homelab.bundle "+refs/heads/*:refs/heads/*" && rm /tmp/liminal-homelab.bundle');
  say(ssh('lab-app', 'cd /opt/liminal-homelab && sudo git pull -q && sudo git log --oneline -1'));
  say(ssh('lab-app', 'cd /opt/liminal-homelab && sudo ./deploy/update.sh > /tmp/update.log 2>&1; echo "update.sh exit $?"; tail -2 /tmp/update.log'));
}

const [cmd, ...rest] = process.argv.slice(2);
const flag = (n) => { const i = rest.indexOf(`--${n}`); if (i < 0) return undefined; const v = rest[i + 1]; rest.splice(i, 2); return v; };
const commands = {
  cert, setup, mail, proxmox, deploy,
  linux: () => linux(rest[0], rest[1]),
  test: () => testRow(rest[0], rest[1]),
  preflight: () => preflight(rest[0], rest[1]),
  dry: () => dry(rest[0], rest[1]),
  patch: () => { const f = flag('frames'); return patch(rest[0], rest[1], f && path.resolve(f)); },
  'check-add': () => checkAdd(rest[0], rest[1], rest.slice(2).join(' ')),
  'check-remove': () => checkRemove(rest[0]),
  collect: () => collect(rest[0], rest[1]),
  updates: () => updates(rest[0]),
  shot: () => shotPage(rest[0], rest[1], rest[2]),
  job: () => job(rest[0], rest[1]),
  mails: () => say(`\n${mails(rest[0])}`),
  mailshot: () => mailShot(rest[0], rest[1]),
  pve: () => pve(rest[0], rest[1], rest[2], rest.slice(3)),
  console: () => consoleShot(rest[0], rest[1]),
  log: async () => process.stdout.write(await logText(rest[0])),
};
if (path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1] ?? '')) {
  const run = commands[cmd];
  if (!run) {
    console.error(`usage: node scripts/lab.mjs ${Object.keys(commands).join('|')} ...`);
    process.exit(2);
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  run().then(() => process.exit(0), (e) => { console.error(stamp(), 'FAILED:', e.message); process.exit(1); });
}
