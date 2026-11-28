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
// Item 46: LIMINAL_LAB_APP=lab-fresh (and LIMINAL_LAB_HOST) drives a second app VM with a config of its own.
const APP = process.env.LIMINAL_LAB_APP ?? 'lab-app';
const CFG_FILE = path.join(LAB, APP === 'lab-app' ? 'lab.json' : `${APP}.json`);
const SSH_CFG = path.join(LAB, 'ssh_config');
const CERT = path.join(LAB, APP === 'lab-app' ? 'app-cert.pem' : `${APP}-cert.pem`);
export const SHOTS = path.join(REPO, 'docs', 'competition', 'screens', 'real');
const cfg = fs.existsSync(CFG_FILE) ? JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) : {};
const saveCfg = () => fs.writeFileSync(CFG_FILE, `${JSON.stringify(cfg, null, 2)}\n`);
const APP_HOST = cfg.appHost ?? process.env.LIMINAL_LAB_HOST ?? '192.168.1.220';
const BASE = `https://${APP_HOST}`;

// Node's fetch checks the app's certificate against the pinned copy, and the Proxmox UI's
// against the node's own CA (no "ignore errors").
const BUNDLE = path.join(LAB, APP === 'lab-app' ? 'ca-bundle.pem' : `${APP}-ca-bundle.pem`);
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
/** Shots and texts of a second app VM (item 46) carry its name: a real shot of the first is never overwritten. */
const TAG = process.env.LIMINAL_LAB_TAG ? `${process.env.LIMINAL_LAB_TAG}-` : '';
const ownName0 = (name) => (APP === 'lab-app' || name.startsWith(`${APP}-`) ? name : `${APP}-${TAG}${name}`);
// A shot already committed is never overwritten (item 48: lab-nosnap's shots of item 29 were, once): a new name instead.
const committed = (file) => spawnSync('git', ['ls-files', '--error-unmatch', file], { cwd: REPO, stdio: 'ignore' }).status === 0;
const ownName = (name) => {
  const n = ownName0(name);
  if (!['png', 'txt'].some((ext) => committed(path.join(SHOTS, `${n}.${ext}`)))) return n;
  say(`${n} is a committed shot: saving as ${n}-c7`);
  return `${n}-c7`;
};
export async function shot(page, name, { full = true, dir = SHOTS } = {}) {
  name = ownName(name);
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
  name = ownName(name);
  const file = path.join(SHOTS, `${name}.txt`);
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
  say(`saved ${path.relative(REPO, file)}`);
}
/** Clicks a button in the Targets table row of a target. */
export async function rowButton(page, targetName, button) {
  await open(page, '/machines', 'Add machine');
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
/** The host key the machine presents now, from the connection test dialog (not the "expected" one of a changed key). */
const presentedKey = (text) => (text.match(/SSH host key of [^\n]*:\s*(SHA256:[A-Za-z0-9+/=]+)/) ?? text.match(/SHA256:[A-Za-z0-9+/=]+/))?.slice(-1)[0];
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
  const pem = ssh(APP, 'sudo cat /etc/liminal/tls/cert.pem');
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
  const token = ssh(APP, 'cd /opt/liminal-homelab && sudo docker compose exec -T app node server/dist/cli.js setup-token').split('\n').pop().trim();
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
    // A second app VM (item 46) must not overwrite the first one's real shot.
    await shot(page, APP === 'lab-app' ? '00-first-sign-in-overview' : `${APP}-first-sign-in-overview`);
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
    await open(page, '/machines', 'Add machine');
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
      await page.click('Machines', { within: '.tabs' });
    }
    await page.goto(`${BASE}/targets`);
    await page.waitText('Add machine');
    await page.click('Add machine');
    await page.waitText('Type');
    await page.fill('Type', 'proxmox');
    await page.fill('Name', 'pve-p1');
    await page.fill('Address', '192.168.1.12');
    await page.fill('API token', 'proxmox token');
    await page.fill('SSH key for the node', 'None (inventory only');
    await shot(page, 'proxmox-0-add-target');
    await page.click('Add machine', { within: '.modal' });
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
    const pub = await page.evaluate('document.querySelector(".modal pre.log")?.textContent.trim()');
    if (!pub?.startsWith('ssh-ed25519 ')) throw new Error('no public key in the dialog');
    await shot(page, `${name}-1-install-the-key`);
    const from = process.env.LIMINAL_LAB_FROM;
    if (from) {
      // Item 46: docs/setup-linux.md step 2 line by line, as root, the key limited to the app VM. A
      // line that fails (a user that exists already) is shown, and the next line still runs, as when typed.
      const lines = [
        'useradd -m -s /bin/bash liminal',
        'install -d -m 700 -o liminal -g liminal /home/liminal/.ssh',
        `echo 'from="${from}" ${pub}' > /home/liminal/.ssh/authorized_keys`,
        'chown liminal:liminal /home/liminal/.ssh/authorized_keys',
        'chmod 600 /home/liminal/.ssh/authorized_keys',
        "echo 'liminal ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/liminal",
        'chmod 440 /etc/sudoers.d/liminal',
      ];
      const out = ssh(name, 'sudo bash -s 2>&1; true', `${lines.map((l) => `${l} || echo "exit $? from: ${l.split(' ')[0]}"`).join('\n')}\n`);
      say(`setup-linux.md step 2 on ${name}:${out ? `\n${out}` : ' no output'}`);
    } else {
      // The guide's three commands, run on the VM by a user with sudo (the lab admin).
      ssh(name, `echo '${pub}' | sudo tee /home/liminal/.ssh/authorized_keys >/dev/null && sudo chown liminal:liminal /home/liminal/.ssh/authorized_keys && sudo chmod 600 /home/liminal/.ssh/authorized_keys`);
    }
    say('public key installed on the VM with the guide\'s commands');
    await page.click('I installed it: test the connection');
    await page.waitText('Confirm identity', 30_000);
    const shown = presentedKey(await dialogText(page));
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
export async function testRow(name, shotName) {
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

export async function preflight(name, shotName) {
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

export async function dry(name, shotName) {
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

export async function patch(name, shotName, framesDir, scheme = 'light') {
  const page = await browser({ height: 1000, scheme });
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
      // JPEG at quality 90: a clip needs many frames, and the repository should stay small.
      const frame = async () => {
        const r = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
        fs.writeFileSync(path.join(framesDir, `frame-${String(++n).padStart(4, '0')}.jpg`), Buffer.from(r.data, 'base64'));
      };
      const follower = waitJob(id).then((j) => { job = j; });
      while (!job) {
        const t0 = Date.now();
        await frame();
        await sleep(Math.max(0, 2000 - (Date.now() - t0)));
      }
      await follower;
      for (let i = 0; i < 3; i++) { await sleep(2000); await frame(); }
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

export async function checkAdd(name, exit, command, shotName = `${name}-check-added`) {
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
    await shot(page, shotName);
    await page.click('Done');
  } finally { await page.close(); }
}

export async function checkRemove(name) {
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
export async function collect(name, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await page.waitText(name, 20_000);
    const clicked = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.name')?.textContent.trim() === ${JSON.stringify(name)} && /(Linux|Windows) (target|machine)/.test(r.textContent));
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

/** The Overview's update count of a target, opened (read only: nothing is collected). */
export async function updatesShot(name, shotName, scheme = 'light', width = 1360) {
  const page = await browser({ scheme, width: Number(width) });
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await page.waitText(name, 20_000);
    const clicked = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.name')?.textContent.trim() === ${JSON.stringify(name)} && /(Linux|Windows) (target|machine)/.test(r.textContent));
      const b = row && [...row.querySelectorAll('button')].find((x) => /update|up to date/.test(x.textContent));
      if (!b) return null; b.click(); return b.textContent.trim();
    })()`);
    if (!clicked) throw new Error('no update count on the overview');
    await page.waitText('Pending updates:');
    await sleep(1500);
    // Item 47: a phone must not scroll sideways (CVE lists have no space to break at).
    if (await page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1')) say(`${shotName}: HORIZONTAL SCROLL`);
    if (page.errors.length) say(`${shotName}: console errors: ${page.errors.join(' | ')}`);
    saveText(shotName, await dialogText(page));
    await shot(page, shotName);
  } finally { await page.close(); }
}

/** The Overview's update count, "Offer all N again" (D-170): every held version offered again. */
export async function releaseAll(name) {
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
    await page.waitFor('[...document.querySelectorAll(".modal button")].some((b) => /^Offer all \\d+ again$/.test(b.textContent.trim()))', 20_000)
      .catch(() => { throw new Error('no "Offer all N again" in the dialog'); });
    await page.evaluate('window.confirm = () => true'); // the owner answers the browser's question with OK
    const label = await page.evaluate('[...document.querySelectorAll(".modal button")].find((b) => /^Offer all \\d+ again$/.test(b.textContent.trim())).textContent.trim()');
    await page.click(label, { within: '.modal' });
    await page.waitFor('!(document.querySelector(".modal")?.innerText ?? "").includes("held back")', 300_000);
    say(`${name}: "${label}" clicked; nothing is held back any more`);
  } finally { await page.close(); }
  await updates(name);
}

export async function updates(name) {
  const t = await targetByName(name);
  const ups = (await get(`/api/v1/targets/${t.id}/updates`)).updates;
  const held = ups.filter((u) => u.heldAt);
  say(`${name}: ${ups.length} pending, ${ups.filter((u) => u.security).length} security, ${held.length} held`);
  return ups;
}

export async function shotPage(p, landmark, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, decodeURIComponent(p), landmark);
    await sleep(1200);
    await shot(page, shotName);
    if (page.errors.length) say('console errors:', page.errors.join(' | '));
  } finally { await page.close(); }
}

export async function job(id, shotName) {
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
export async function mailShot(subjectText, shotName) {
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
export async function pve(hashPath, landmark, shotName, clickTexts) {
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
export async function consoleShot(vmid, shotName) {
  if (Number(vmid) < 9000 || Number(vmid) > 9099) throw new Error('lab VMs only');
  root(`rm -f /tmp/lab-screen.png; echo "screendump /tmp/lab-screen.png -f png" | qm monitor ${Number(vmid)} >/dev/null`);
  const png = execFileSync('ssh', ['-o', 'BatchMode=yes', 'liminal-lab', 'cat /tmp/lab-screen.png'], { maxBuffer: 64e6 });
  const file = path.join(SHOTS, `${shotName}.png`);
  fs.writeFileSync(file, png);
  say(`saved ${path.relative(REPO, file)}`);
}

// ---------------------------------------------------------------------------
// Windows (scenarios C and E): lab-win is reached from outside only through the guest agent
// ---------------------------------------------------------------------------
const WIN_VMID = 9003;
/**
 * Runs PowerShell on lab-win as SYSTEM through the QEMU guest agent (root on the host: the way
 * the owner would type into an administrator PowerShell on the VM). Returns stdout; throws with
 * stderr on a non-zero exit.
 */
export function winPs(script, { timeoutS = 600, allowFail = false } = {}) {
  const b64 = Buffer.from(script, 'utf16le').toString('base64');
  const out = JSON.parse(root(`qm guest exec ${WIN_VMID} --timeout ${timeoutS} -- powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${b64}`));
  const stdout = (out['out-data'] ?? '').replace(/\r\n/g, '\n').trim();
  if (out.exitcode !== 0 && !allowFail) throw new Error(`PowerShell on lab-win exited ${out.exitcode}: ${(out['err-data'] ?? '').slice(0, 1500)}\n${stdout.slice(0, 500)}`);
  return stdout;
}

/** Scenario C step 1, the guide's commands, with the app VM's address. */
async function winSsh() {
  const out = winPs([
    "Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 | Format-List | Out-String",
    'Set-Service -Name sshd -StartupType Automatic',
    'Start-Service sshd',
    // docs/first-real-test.md after D-161.
    "if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) { New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null }",
    `Set-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -Profile Any -RemoteAddress ${APP_HOST}`,
    "Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' | Get-NetFirewallAddressFilter | Select-Object RemoteAddress | Format-Table | Out-String",
    'Get-Service sshd | Format-Table -AutoSize | Out-String',
    "'firewall rules for port 22:'",
    "Get-NetFirewallPortFilter -Protocol TCP | Where-Object LocalPort -eq 22 | Get-NetFirewallRule | ForEach-Object { $_.Name + ' enabled=' + $_.Enabled + ' remote=' + (($_ | Get-NetFirewallAddressFilter).RemoteAddress -join ',') }",
  ].join('\n'), { timeoutS: 1200 });
  saveText('C-1-openssh', `The guide's step 1 in an administrator PowerShell on lab-win (run through the guest agent):\n\n${out}`);
  say(out);
}

/** Scenario C step 2: the Windows target with a new key, the guide's key commands, test and trust. */
async function windows(name, address) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/machines', 'Add machine');
    await page.click('Add machine');
    await page.waitText('SSH user on the target');
    await page.fill('Type', 'windows');
    await page.fill('Name', name);
    await page.fill('Address', address);
    await page.fill('SSH key', 'New key for this target (recommended)');
    await page.fill('SSH user on the target', 'Administrator');
    await page.click('Add machine', { within: '.modal' });
    await page.waitText(`Install the key for ${name}`, 30_000);
    const pub = await page.evaluate('document.querySelector(".modal pre.log")?.textContent.trim()');
    if (!pub?.startsWith('ssh-ed25519 ')) throw new Error('no public key in the dialog');
    await shot(page, `C-2-${name}-install-the-key`);
    const acl = winPs([
      `$key = '${pub}'`,
      'Add-Content -Path C:\\ProgramData\\ssh\\administrators_authorized_keys -Value $key',
      "icacls.exe C:\\ProgramData\\ssh\\administrators_authorized_keys /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' | Out-Null",
      'icacls.exe C:\\ProgramData\\ssh\\administrators_authorized_keys',
    ].join('\n'));
    say(`the key installed with the guide's commands; icacls:\n${acl}`);
    await page.click('I installed it: test the connection');
    await page.waitText('Confirm identity', 60_000);
    const shown = presentedKey(await dialogText(page));
    const real = winPs('& "$env:WINDIR\\System32\\OpenSSH\\ssh-keygen.exe" -lf C:\\ProgramData\\ssh\\ssh_host_ed25519_key.pub').split(/\s+/)[1];
    say(`host key shown: ${shown}; on the VM: ${real}`);
    if (!shown || shown !== real) throw new Error('the host key does not match the VM: not trusting it');
    if ((await dialogText(page)).includes('different from the one trusted before')) {
      say('the app says the host key changed (the VM was rolled back past the first start of sshd); compared above, replacing it');
      await shot(page, `C-2-${name}-changed-identity`);
      await page.click('Replace the trusted identity');
    } else {
      await page.click('Trust and continue');
    }
    // The result line of the new test, not the red "changed" notice that is already there.
    await page.waitFor('/(^|\\n)(Connected|Failed)\\. /.test(document.querySelector(".modal")?.innerText ?? "")', 120_000);
    saveText(`C-2-${name}-connected`, await dialogText(page));
    await shot(page, `C-2-${name}-connected`);
  } finally { await page.close(); }
  const t = await targetByName(name);
  say(`linked to guest: ${t.guestItemId ? 'yes' : 'NO'}`);
}

/** Targets > the row's Edit > Delete (the owner answers the browser's question with OK). */
export async function deleteTarget(name) {
  const page = await browser();
  try {
    await signIn(page);
    await rowButton(page, name, 'Edit');
    await page.waitText(`Edit ${name}`);
    await page.evaluate('window.confirm = () => true');
    await page.click('Delete', { within: '.modal' });
    await page.waitFor('!document.querySelector(".modal")', 20_000);
    say(`target ${name} deleted in the app`);
  } finally { await page.close(); }
}

/** Targets > Test on a Windows target that waits for its host key: compare on the VM, trust, connected. */
export async function winTrust(name) {
  const page = await browser();
  try {
    await signIn(page);
    await rowButton(page, name, 'Test');
    await page.waitText('Confirm identity', 120_000);
    const shown = presentedKey(await dialogText(page));
    const real = winPs('& "$env:WINDIR\\System32\\OpenSSH\\ssh-keygen.exe" -lf C:\\ProgramData\\ssh\\ssh_host_ed25519_key.pub').split(/\s+/)[1];
    say(`host key shown: ${shown}; on the VM: ${real}`);
    if (!shown || shown !== real) throw new Error('the host key does not match the VM: not trusting it');
    if ((await dialogText(page)).includes('different from the one trusted before')) {
      say('the app says the host key changed (the VM was rolled back past the first start of sshd); compared above, replacing it');
      await shot(page, `C-2-${name}-changed-identity`);
      await page.click('Replace the trusted identity');
    } else {
      await page.click('Trust and continue');
    }
    // The result line of the new test, not the red "changed" notice that is already there.
    await page.waitFor('/(^|\\n)(Connected|Failed)\\. /.test(document.querySelector(".modal")?.innerText ?? "")', 120_000);
    saveText(`C-2-${name}-connected`, await dialogText(page));
    await shot(page, `C-2-${name}-connected`);
  } finally { await page.close(); }
}

/**
 * Scenario C step 5's captures beside the running job: the job page during "Apply updates" once
 * the helper has logged a few lines, and the VM's screen every 5 s while "Reboot" runs.
 */
async function cWatch(jobId) {
  await apiLogin();
  let appliedShot = false;
  let screens = 0;
  for (;;) {
    const d = await get(`/api/v1/jobs/${jobId}?afterLogId=999999999`);
    if (TERMINAL.includes(d.job.status)) break;
    const step = d.steps.find((s) => s.status === 'running' || s.status === 'waiting');
    if (step?.key === 'apply' && !appliedShot) {
      // The helper's lines arrive as one log entry per poll: shoot once it is installing.
      if ((await get(`/api/v1/jobs/${jobId}`)).logs.some((l) => /\[info\] Installing \d+ update/.test(l.message))) {
        await job(jobId, 'C-5-apply-running');
        appliedShot = true;
      }
    }
    if (step?.key === 'reboot' && screens < 12) {
      await consoleShot(WIN_VMID, `C-5-console-reboot-${String(++screens).padStart(2, '0')}`);
      await sleep(5000);
      continue;
    }
    await sleep(10_000);
  }
  say(`watch done: apply shot ${appliedShot}, ${screens} reboot screens`);
}

/** Scenario C step 3: Helper, Install; the job page. */
export async function helper(name, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await rowButton(page, name, 'Helper');
    await page.waitText('Scheduled task', 20_000);
    await page.click('Install', { within: '.modal' });
    const id = await jobIdFromUrl(page);
    say(`helper job ${id}`);
    await waitJob(id);
    await open(page, `/jobs/${id}`);
    await waitJobPage(page);
    await shot(page, shotName);
    saveText(shotName, await logText(id));
  } finally { await page.close(); }
}

// ---------------------------------------------------------------------------
// Scenario E: the Software module, a zip package and a winget package on lab-win
// ---------------------------------------------------------------------------
const chooseCheck = (page, label) => page.evaluate(`(() => {
  const l = [...document.querySelectorAll('.modal label.check')].find((x) => x.textContent.includes(${JSON.stringify(label)}));
  if (!l) return false;
  l.querySelector('input').click();
  return true;
})()`);

/** Settings > Modules > Software installation: Switch on, Restart now; waits for the app. */
export async function softwareOn() {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/settings', 'Modules');
    await page.click('Modules');
    await page.waitText('Software installation', 20_000);
    const state = await page.evaluate(`(() => {
      const card = [...document.querySelectorAll('.card')].find((c) => c.querySelector('h2')?.textContent.includes('Software installation'));
      const b = card && [...card.querySelectorAll('button')].find((x) => /Switch (on|off)/.test(x.textContent));
      if (!b) return 'none';
      if (b.textContent.includes('Switch on')) { b.click(); return 'switched on'; }
      return 'already on';
    })()`);
    say(`Software installation: ${state}`);
    await sleep(1500);
    if (await page.evaluate('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Restart now")')) {
      await page.evaluate('window.confirm = () => true'); // the owner clicks OK in the browser's question
      await page.click('Restart now');
      say('Restart now: the app restarts');
      await sleep(5000);
    }
  } finally { await page.close(); }
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/api/v1/health`)).ok) break; } catch { /* restarting */ }
    await sleep(2000);
  }
  await shotPage('%2Fm%2Fsoftware', 'Add a package', 'E-0-software-page');
}

/** In the open schedule form: a name, the machine, run now only; Save and dry run; the dry run's plan. */
async function eScheduleForm(page, scheduleName, shotName) {
  await page.waitText('Version (pinned)', 20_000);
  await page.fill('Name', scheduleName);
  await page.click('lab-win', { exact: false, within: '.modal' });
  await page.click('Run now only', { within: '.modal' });
  await page.waitText('This machine, right now:', 60_000);
  await sleep(800);
  await shot(page, `${shotName}-schedule`);
  await page.click('Save and dry run');
  await page.waitText('History', 60_000);
  const s = await scheduleByName(scheduleName);
  const dryId = s.lastRun?.targets.find((t) => t.jobId)?.jobId;
  say(`${scheduleName}: dry run ${dryId}`);
  const dj = await waitJob(dryId);
  await job(dryId, `${shotName}-dry-run`);
  return dj;
}

/** The schedule's Run now; follows the job. */
async function eRunNow(scheduleName, shotName) {
  const before = (await scheduleByName(scheduleName)).lastRun?.id;
  const s = await scheduleByName(scheduleName);
  const page = await browser();
  try {
    await signIn(page);
    await open(page, `/schedules/${s.id}`, 'History');
    await page.click('Run now');
  } finally { await page.close(); }
  let jobId;
  for (let i = 0; i < 60 && !jobId; i++) {
    const r = (await scheduleByName(scheduleName)).lastRun;
    if (r && r.id !== before) jobId = r.targets.find((t) => t.jobId)?.jobId;
    if (!jobId) await sleep(2000);
  }
  if (!jobId) throw new Error(`Run now on ${scheduleName} made no job`);
  say(`${scheduleName}: run now, job ${jobId}`);
  const done = await waitJob(jobId);
  await job(jobId, shotName);
  return done;
}

/** E steps 1 and 2: the zip package through the Software form, then its schedule and dry run. */
async function eZip(zipPath) {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/m/software', 'Add a package');
    await page.click('Add a package');
    await page.waitText('Where it comes from');
    await page.fill('Name', 'Scenario E');
    if (!(await chooseCheck(page, 'Windows: a zip package'))) throw new Error('no zip choice');
    await page.waitText('Zip file');
    const { root: docRoot } = await page.send('DOM.getDocument', {});
    const { nodeId } = await page.send('DOM.querySelector', { nodeId: docRoot.nodeId, selector: 'input[type=file]' });
    await page.send('DOM.setFileInputFiles', { nodeId, files: [zipPath] });
    await page.waitText('SHA-256 ', 30_000);
    await page.fill('Install command', 'install.cmd');
    await page.fill('Uninstall command (optional)', 'uninstall.cmd');
    if (!(await chooseCheck(page, 'a file exists'))) throw new Error('no file rule');
    await page.evaluate(`(() => {
      const i = [...document.querySelectorAll('.modal input.mono')].find((x) => x.placeholder.startsWith('C:'));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'C:\\\\Program Files\\\\ScenarioE\\\\hello.txt');
      i.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(500);
    const sha = (await dialogText(page)).match(/SHA-256 ([0-9a-f]{64})/i)?.[1];
    say(`the form shows SHA-256 ${sha}`);
    await shot(page, 'E-2-add-zip-package');
    await page.click('Save', { within: '.modal' });
    await page.waitText('Pick machines and a schedule', 30_000);
    await page.click('Pick machines and a schedule');
    await eScheduleForm(page, 'scenario E zip install', 'E-2-zip');
  } finally { await page.close(); }
}

/** "Remove from…" on a package's row: the schedule form with Uninstall, then its dry run. */
async function eRemove(pkgName, scheduleName, shotName) {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/m/software', 'Add a package');
    await page.waitText(pkgName, 20_000);
    const ok = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent.trim().startsWith(${JSON.stringify(pkgName)}));
      const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Remove from…');
      if (!b) return false; b.click(); return true;
    })()`);
    if (!ok) throw new Error(`no Remove from… on ${pkgName}`);
    await eScheduleForm(page, scheduleName, shotName);
  } finally { await page.close(); }
}

/** E step 4: a winget package by id, then its schedule and dry run. */
async function eWinget() {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/m/software', 'Add a package');
    await page.click('Add a package');
    await page.waitText('Where it comes from');
    await page.fill('Name', '7-Zip');
    if (!(await chooseCheck(page, 'Windows: winget'))) throw new Error('no winget choice');
    await page.waitText('winget id');
    await page.fill('winget id', '7zip.7zip');
    await shot(page, 'E-4-add-winget-package');
    await page.click('Save', { within: '.modal' });
    await page.waitText('Pick machines and a schedule', 30_000);
    await page.click('Pick machines and a schedule');
    await eScheduleForm(page, 'scenario E winget install', 'E-4-winget');
  } finally { await page.close(); }
}

// ---------------------------------------------------------------------------
// Scenario D: a scheduled script with a secret parameter, then a failing version
// ---------------------------------------------------------------------------
const D_SCRIPT = ['#!/bin/sh', 'set -eu', 'echo "hello $WHO"', 'echo "token: $API_TOKEN"', 'echo "token length ${#API_TOKEN}"', 'df -h /', 'touch /var/tmp/scenario-d-ran', ''].join('\n');
const D_SECRET = 'scenario-d-secret-4711'; // the guide's own example value, meant to be searched for

/** Sets the n-th input with this aria-label inside the open dialog (React-controlled). */
async function fillAria(page, ariaLabel, index, value) {
  const ok = await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('.modal [aria-label=${JSON.stringify(ariaLabel)}]')][${index}];
    if (!el) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`no field ${ariaLabel} #${index}`);
}
/** Ticks the n-th checkbox label with this text inside the open dialog. */
async function tickNth(page, text, index) {
  const ok = await page.evaluate(`(() => {
    const l = [...document.querySelectorAll('.modal label.check')].filter((x) => x.textContent.trim() === ${JSON.stringify(text)})[${index}];
    if (!l) return false;
    const box = l.querySelector('input');
    if (!box.checked) box.click();
    return box.checked;
  })()`);
  if (!ok) throw new Error(`no checkbox ${text} #${index}`);
}
/** The wall-clock time in the app's zone (Europe/Stockholm on lab-app), as a datetime-local value. */
function localIn(minutes) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(Date.now() + minutes * 60_000)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
async function scheduleByName(name) {
  await apiLogin();
  const s = (await get('/api/v1/schedules')).schedules.find((x) => x.name === name);
  if (!s) throw new Error(`no schedule named ${name}`);
  return s;
}

/** D step 1: the script, through Schedules > Script library > New script. */
async function dScript() {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/schedules?tab=scripts', 'New script');
    await page.click('New script');
    await page.waitText('Expected exit codes');
    await page.fill('Name', 'scenario-d');
    await page.fill('Language', 'sh');
    await page.fill('Script', D_SCRIPT);
    await page.click('Add a parameter');
    await page.click('Add a parameter');
    await fillAria(page, 'Parameter name', 0, 'WHO');
    await fillAria(page, 'Default', 0, 'scenario D');
    await fillAria(page, 'Parameter name', 1, 'API_TOKEN');
    await tickNth(page, 'secret', 1);
    await tickNth(page, 'required', 1);
    await page.fill('Expected exit codes', '0');
    await page.fill('Time limit (seconds)', '120');
    await shot(page, 'D-1-new-script');
    await page.click('Save as v1');
    await page.waitFor('!document.querySelector(".modal")', 20_000);
    await page.waitText('scenario-d');
    say('script scenario-d v1 saved through the form');
  } finally { await page.close(); }
}

/** D step 2: the schedule from the script's row, "Once" a few minutes from now, then its dry run. */
async function dSchedule(minutes) {
  const at = localIn(Number(minutes ?? 10));
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/schedules?tab=scripts', 'New script');
    await page.waitText('scenario-d');
    const ok = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent.trim().startsWith('scenario-d'));
      const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Schedule…');
      if (!b) return false; b.click(); return true;
    })()`);
    if (!ok) throw new Error('no Schedule… on scenario-d');
    await page.waitText('Version (pinned)', 20_000).catch(async (e) => {
      await page.screenshot(path.join(LAB, 'debug-d-schedule.png'));
      throw new Error(`${e.message} (page: ${(await page.evaluate('location.href'))}; see .dev/lab/debug-d-schedule.png)`);
    });
    await page.fill('Name', 'scenario D');
    // The parameters come with the machine list (the form's preview): tick the machine first.
    await page.click('lab-linux', { exact: false, within: '.modal' });
    await page.waitFor(`[...document.querySelectorAll('.modal label')].some((l) => l.textContent.trim() === 'API_TOKEN · secret')`, 20_000);
    await page.fill('API_TOKEN · secret', D_SECRET);
    await page.click('Once', { within: '.modal' });
    await page.fill('Date and time', at);
    await page.waitText('This machine, right now:', 30_000);
    await page.waitText('Next:', 30_000);
    await sleep(800);
    await shot(page, 'D-2-schedule-form');
    await page.click('Save and dry run');
    await page.waitText('History', 30_000);
    say(`schedule "scenario D" saved, once at ${at} (Europe/Stockholm)`);
  } finally { await page.close(); }
  const s = await scheduleByName('scenario D');
  const dryId = s.lastRun?.targets.find((t) => t.jobId)?.jobId;
  say(`dry run after saving: ${dryId}`);
  const dj = await waitJob(dryId);
  await job(dryId, 'D-2-dry-run-plan');
  return dj;
}

/** The schedule's Edit: "Once" at a new time (the pin is unchanged, so no new dry run). */
async function dReschedule(minutes) {
  const at = localIn(Number(minutes ?? 4));
  const s = await scheduleByName('scenario D');
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, `/schedules/${s.id}`, 'History');
    await page.click('Edit');
    await page.waitText('Version (pinned)');
    await page.click('Once', { within: '.modal' });
    await page.fill('Date and time', at);
    await page.waitText('Next:', 30_000);
    await page.click('Save', { within: '.modal' });
    await page.waitFor('!document.querySelector(".modal")', 30_000);
  } finally { await page.close(); }
  say(`scenario D moved to once at ${at} (Europe/Stockholm)`);
}

/** D step 3: waits for the next scheduled run, follows its job, checks the secret everywhere. */
async function dWait() {
  const since = new Date().toISOString();
  const s0 = await scheduleByName('scenario D');
  say(`next run ${s0.nextRunAt}; waiting`);
  let jobId;
  for (let i = 0; i < 240 && !jobId; i++) {
    const s = await scheduleByName('scenario D');
    const runs = (await get(`/api/v1/schedules/${s.id}`)).history ?? [];
    const sched = runs.find((r) => r.kind === 'scheduled' && r.createdAt >= since);
    jobId = sched?.targets?.find((t) => t.jobId)?.jobId;
    if (!jobId) await sleep(10_000);
  }
  if (!jobId) throw new Error('the scheduled run did not come');
  say(`scheduled run job ${jobId}`);
  const done = await waitJob(jobId);
  await job(jobId, 'D-3-v1-job');
  const text = await logText(jobId);
  say(`the secret in the job's text export: ${text.includes('4711') ? 'FOUND' : 'not there'}`);
  return done;
}

/** D step 4: v2 that fails (exit 3), pinned, run now only, dry run first, then run now. */
async function dV2() {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/schedules?tab=scripts', 'New script');
    await page.waitText('scenario-d');
    await page.evaluate(`[...document.querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent.trim().startsWith('scenario-d'))?.click()`);
    await page.click('New version…');
    await page.waitText('New version of scenario-d');
    await page.fill('Script', D_SCRIPT.replace('touch /var/tmp/scenario-d-ran\n', 'touch /var/tmp/scenario-d-v2\nexit 3\n'));
    await page.click('Save as v2');
    await page.waitFor('!document.querySelector(".modal")', 20_000);
    say('v2 saved');
    const s = await scheduleByName('scenario D');
    await open(page, `/schedules/${s.id}`, 'History');
    await page.click('Edit');
    await page.waitText('Version (pinned)');
    await page.fill('Version (pinned)', 'v2');
    await page.click('Run now only', { within: '.modal' });
    await page.waitText('Runs only when you click Run now.', 30_000);
    await page.click('Save', { within: '.modal' });
    await page.waitFor('!document.querySelector(".modal")', 30_000);
    say('schedule moved to v2, run now only; saving starts a dry run');
  } finally { await page.close(); }
  const s = await scheduleByName('scenario D');
  const dryId = s.lastRun?.targets.find((t) => t.jobId)?.jobId;
  const dj = await waitJob(dryId);
  if (dj.status !== 'succeeded') throw new Error(`the v2 dry run ended ${dj.status}`);
  await job(dryId, 'D-4-v2-dry-run');
  const page2 = await browser({ height: 1000 });
  let jobId;
  try {
    await signIn(page2);
    await open(page2, `/schedules/${s.id}`, 'History');
    await page2.click('Run now');
    await sleep(3000);
  } finally { await page2.close(); }
  for (let i = 0; i < 30 && !jobId; i++) {
    const latest = (await scheduleByName('scenario D')).lastRun;
    jobId = latest?.targets.find((t) => t.jobId && t.jobId !== dryId)?.jobId;
    if (!jobId) await sleep(2000);
  }
  say(`run now: job ${jobId}`);
  const done = await waitJob(jobId);
  await job(jobId, 'D-4-v2-rollback');
  return done;
}

/**
 * Moves the committed branches to lab-app as a git bundle over SSH (no GitHub credentials in
 * the lab), into the local bare repository that is the clone's origin, then updates the app
 * exactly as the README says: `git pull`, then `./deploy/update.sh`.
 */
export async function deploy() {
  const bundle = path.join(LAB, 'liminal-homelab.bundle');
  const branch = currentBranch();
  const heads = execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { cwd: REPO, encoding: 'utf8' })
    .split('\n').map((s) => s.trim()).filter((b) => ['main', 'item-16', 'next'].includes(b));
  execFileSync('git', ['bundle', 'create', '-q', bundle, ...heads], { cwd: REPO });
  execFileSync('scp', ['-F', SSH_CFG, '-q', bundle, 'lab-app:/tmp/liminal-homelab.bundle']);
  ssh('lab-app', 'sudo git -C /srv/git/liminal-homelab.git fetch -q /tmp/liminal-homelab.bundle "+refs/heads/*:refs/heads/*" && rm /tmp/liminal-homelab.bundle');
  // The README's update is `git pull` on the branch the clone follows; switching branches is
  // the owner's `git checkout <branch>` once, before it.
  say(ssh('lab-app', `cd /opt/liminal-homelab && sudo git fetch -q && (sudo git checkout -q ${branch} 2>/dev/null || sudo git checkout -q -b ${branch} origin/${branch}) && sudo git pull -q && sudo git log --oneline -1`));
  const out = ssh('lab-app', 'cd /opt/liminal-homelab && sudo ./deploy/update.sh > /tmp/update.log 2>&1; echo "update.sh exit $?"; tail -2 /tmp/update.log');
  say(out);
  // Item 64c: update.sh accepts an update only when the new commit runs and its own check says ok; anything else
  // means the lab would go on testing the version before (the gate must not pass on it).
  if (!/update\.sh exit 0/.test(out)) throw new Error(`deploy/update.sh did not accept the update on lab-app:\n${ssh('lab-app', 'tail -20 /tmp/update.log')}`);
}

export const currentBranch = () => execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();

/** Waits until a lab guest answers SSH as the lab admin (after a rollback or a start). */
export async function waitGuest(host, timeoutMs = 300_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { if (ssh(host, 'systemctl is-system-running --wait >/dev/null 2>&1; echo up') === 'up') return; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`${host} did not come back within ${timeoutMs / 1000} s`);
    await sleep(5000);
  }
}

/** Rolls a lab guest back to a snapshot as root (preparing, as the owner would by hand), then starts it. */
export async function resetGuest(vmid, host, snap = 'before-test') {
  root(`qm stop ${vmid} >/dev/null 2>&1; qm rollback ${vmid} ${snap} && qm start ${vmid}`);
  say(`VM ${vmid} rolled back to ${snap} and started`);
  if (host) await waitGuest(host);
}

const B_CHECK = 'test /var/lib/dpkg/status -ot /var/tmp/before-patch';

/**
 * The release gate (docs/brief-continuation-5.md): the current branch deployed to lab-app,
 * lab-linux back at before-test, scenario B exactly as the guide says, and the result checked
 * from outside as in item 25. Throws unless the job ended rolled back and healthy.
 */
const gateFrames = { dir: undefined, scheme: 'light' };
async function gate(label) {
  if (!label) throw new Error('usage: gate <label> (names the screenshots gate-<label>-*)');
  const started = Math.floor(Date.now() / 1000);
  say(`release gate "${label}" on branch ${currentBranch()}`);
  await deploy();
  await resetGuest(9002, 'lab-linux');
  await testRow('lab-linux');
  await collect('lab-linux');
  if ((await updates('lab-linux')).some((u) => u.heldAt)) await releaseAll('lab-linux');
  // B's prerequisites and step 1, in the VM, as the guide says.
  ssh('lab-linux', 'sudo systemctl stop unattended-upgrades apt-daily.timer apt-daily-upgrade.timer; sudo touch /var/tmp/before-patch');
  const before = ssh('lab-linux', `${B_CHECK}; echo $?`);
  if (before !== '0') throw new Error(`the marker check printed ${before} before the job, expected 0`);
  await checkRemove('lab-linux');
  await checkAdd('lab-linux', '0', B_CHECK, `gate-${label}-0-check`);
  await preflight('lab-linux', `gate-${label}-1-preflight`);
  const dryJob = await dry('lab-linux', `gate-${label}-2-dry-run`);
  if (dryJob.status !== 'succeeded') throw new Error(`the dry run ended ${dryJob.status}: ${dryJob.summary}`);
  // Item 45: --frames <dir> [--scheme dark] also captures the live job page every 2 s.
  const job = await patch('lab-linux', `gate-${label}-3-rolled-back`, gateFrames.dir, gateFrames.scheme);
  const lines = [`Release gate "${label}", branch ${currentBranch()} (${execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim()}), ${new Date().toISOString()}`,
    `Job ${job.id}: ${job.status}: ${job.summary}`];
  // From outside, as root and as the lab admin.
  const tasks = JSON.parse(root('pvesh get /nodes/pve-p1/tasks --vmid 9002 --limit 20 --output-format json'))
    .filter((t) => t.starttime >= started && ['qmsnapshot', 'qmrollback', 'qmstart'].includes(t.type));
  for (const t of tasks.reverse()) lines.push(`Proxmox task ${t.type} by ${t.user}: ${t.status}`);
  const inside = ssh('lab-linux', `uname -r; dpkg-query -W -f='\${Package} \${Version}\\n' libc6 openssh-server; apt list --upgradable 2>/dev/null | grep -c 'upgradable from'; ${B_CHECK}; echo "marker check $?"`);
  lines.push(...inside.split('\n').map((l) => `lab-linux: ${l}`));
  const ups = await updates('lab-linux');
  lines.push(`In the app: ${ups.length} pending, ${ups.filter((u) => u.heldAt).length} held back`);
  const ok = job.status === 'rolled_back' && /healthy again/.test(job.summary ?? '')
    && tasks.some((t) => t.type === 'qmrollback' && t.status === 'OK' && t.user.startsWith('liminal@pve'))
    && inside.includes('marker check 0') && ups.length > 0 && ups.every((u) => u.heldAt);
  lines.push(ok ? 'GATE PASSED' : 'GATE FAILED');
  saveText(`gate-${label}`, lines.join('\n'));
  say(`\n${lines.join('\n')}`);
  // B's "Afterwards", so the lab is ready for the next run: only the marker goes. The guide's
  // line also starts the apt timers again, but the lab keeps them off (D-178): the persistent
  // upgrade timer would fire at once and install every pending update without the app.
  await checkRemove('lab-linux');
  ssh('lab-linux', 'sudo rm -f /var/tmp/before-patch');
  await releaseAll('lab-linux');
  if (!ok) throw new Error('the release gate failed');
}

const [cmd, ...rest] = process.argv.slice(2);
const flag = (n) => { const i = rest.indexOf(`--${n}`); if (i < 0) return undefined; const v = rest[i + 1]; rest.splice(i, 2); return v; };
const commands = {
  cert, setup, mail, proxmox, deploy, gate: () => { const d = flag('frames'); gateFrames.dir = d && path.resolve(d); gateFrames.scheme = flag('scheme') ?? 'light'; return gate(rest[0]); },
  reset: () => resetGuest(rest[0], rest[1], rest[2]),
  'd-script': dScript, 'd-schedule': () => dSchedule(rest[0]), 'd-reschedule': () => dReschedule(rest[0]), 'd-wait': dWait, 'd-v2': dV2,
  'win-ssh': winSsh, windows: () => windows(rest[0], rest[1]), 'win-trust': () => winTrust(rest[0]), helper: () => helper(rest[0], rest[1]),
  'c-watch': () => cWatch(rest[0]), 'delete-target': () => deleteTarget(rest[0]),
  'win-ps': async () => say(`\n${winPs(rest.join(' '), { allowFail: true })}`),
  'software-on': softwareOn, 'e-zip': () => eZip(rest[0] ?? 'C:\\temp\\scenario-e.zip'), 'e-winget': eWinget,
  'e-run': () => eRunNow(rest[0], rest[1]), 'e-remove': () => eRemove(rest[0], rest[1], rest[2]),
  linux: () => linux(rest[0], rest[1]),
  test: () => testRow(rest[0], rest[1]),
  preflight: () => preflight(rest[0], rest[1]),
  dry: () => dry(rest[0], rest[1]),
  patch: () => { const f = flag('frames'); const s = flag('scheme') ?? 'light'; return patch(rest[0], rest[1], f && path.resolve(f), s); },
  'check-add': () => checkAdd(rest[0], rest[1], rest.slice(2).join(' ')),
  'check-remove': () => checkRemove(rest[0]),
  collect: () => collect(rest[0], rest[1]),
  updates: () => updates(rest[0]),
  'updates-shot': () => updatesShot(rest[0], rest[1], rest[2], rest[3]),
  'release-all': () => releaseAll(rest[0]),
  shot: () => shotPage(rest[0], rest[1], rest[2]),
  job: () => job(rest[0], rest[1]),
  mails: async () => say(`\n${mails(rest[0])}`),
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
