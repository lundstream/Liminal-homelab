// Brief continuation 8 on the lab (docs/lab.md): the second factor (item 55) and the self-update (item 56), driven
// in a real browser like the other lab scripts. Secrets (the second factor's key, the recovery codes) are read from the
// page into .dev/lab/ only, are hidden in every screenshot, and are deleted when the second factor is turned off.
//
//   node scripts/lab-c8.mjs twofa <shot prefix>        turn it on, sign in with a code, a guarded action, sessions, the log, turn it off
//   node scripts/lab-c8.mjs failures <shot prefix>     wrong passwords from an untrusted client: delayed; the owner's browser still signs in
//   node scripts/lab-c8.mjs self <shot prefix> <step>  Settings, This app, Update this app: locate | confirm | check | update <tag>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { browser, signIn, open, sleep, say, shot, saveText, get, apiLogin, waitJob, jobIdFromUrl } from './lab.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const LAB = path.join(REPO, '.dev', 'lab');
const cfg = JSON.parse(fs.readFileSync(path.join(LAB, 'lab.json'), 'utf8'));
const BASE = `https://${cfg.appHost ?? '192.168.1.220'}`;
const TOTP_FILE = path.join(LAB, 'totp.json');

// RFC 6238 with SHA-1, 6 digits, 30 s: what an authenticator app computes.
function base32(s) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of s.replace(/[\s=-]/g, '').toUpperCase()) {
    const v = alpha.indexOf(c);
    if (v < 0) throw new Error('not base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
export function totp(secret, at = Date.now()) {
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = crypto.createHmac('sha1', base32(secret)).update(step).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** A code from a time step not used yet (the app never takes the same step twice). */
async function freshCode() {
  const { secret, lastStep = 0 } = JSON.parse(fs.readFileSync(TOTP_FILE, 'utf8'));
  let step = Math.floor(Date.now() / 30_000);
  while (step <= lastStep) { await sleep(2000); step = Math.floor(Date.now() / 30_000); }
  fs.writeFileSync(TOTP_FILE, JSON.stringify({ secret, lastStep: step }));
  return totp(secret);
}
/** Hides the key, the QR code and recovery codes before a picture: a screenshot never shows a secret. */
const HIDE = `(() => { for (const el of document.querySelectorAll('.qr-box, .secret-text, .recovery-codes, .modal pre, .modal code')) { el.style.visibility = 'hidden'; } return true; })()`;

async function twofa(prefix) {
  const page = await browser({ height: 1000, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/settings#account', 'Second factor');
    await sleep(800);
    await shot(page, `${prefix}-1-account-off`);
    await page.click('Turn on');
    // Item 58: the password first, as for a password change.
    await page.waitText('Your password', 10_000);
    await page.fill('Your password', cfg.password);
    await page.click('Next', { within: '.modal' });
    await page.waitText('Or type this key', 20_000);
    const secret = (await page.evaluate('document.querySelector(".secret-text")?.textContent ?? ""')).replace(/\s+/g, '');
    if (!/^[A-Z2-7]{16,}$/.test(secret)) throw new Error('no key in the setup dialog');
    fs.writeFileSync(TOTP_FILE, JSON.stringify({ secret, lastStep: 0 }));
    say('the key is in .dev/lab/totp.json (git-ignored); it is hidden in every picture');
    await page.evaluate(HIDE);
    await shot(page, `${prefix}-2-setup-hidden`, { full: false });
    await page.fill('Code', await freshCode());
    await page.click('Turn on', { within: '.modal' });
    await page.waitText('Recovery codes', 20_000);
    const codes = await page.evaluate('[...document.querySelectorAll(".modal li, .modal code, .modal pre")].map((e) => e.textContent).join("\\n")');
    say(`recovery codes shown once (${codes.split(/\s+/).filter((c) => /^[0-9A-Z]{4,}(-[0-9A-Z]{4,})+$/.test(c)).length} found; not kept)`);
    await page.evaluate(HIDE);
    await shot(page, `${prefix}-3-recovery-hidden`, { full: false });
    await page.click('I have saved them');
    await sleep(1000);
    await shot(page, `${prefix}-4-account-on`);
  } finally { await page.close(); }

  // A new browser (its own cookies): the password, then the code.
  const p2 = await browser({ height: 1000, scheme: 'dark' });
  try {
    await p2.goto(`${BASE}/`);
    await p2.waitFor('!!document.querySelector("#u")', 20_000);
    await p2.fill('Username', cfg.user);
    await p2.fill('Password', cfg.password);
    await p2.click('Sign in');
    await p2.waitFor('!!document.querySelector("#code")', 20_000);
    await shot(p2, `${prefix}-5-sign-in-code`, { full: false });
    await p2.fill('Code', await freshCode());
    await p2.click('Sign in');
    await p2.waitFor('!!document.querySelector("nav")', 20_000);
    say('signed in with the password and a code');
    // A guarded action: saving the mail settings asks for the code again.
    await open(p2, '/settings#notifications', 'SMTP server');
    await sleep(800);
    await p2.click('Save');
    await p2.waitFor('!!document.querySelector("#step-up-code")', 20_000);
    await shot(p2, `${prefix}-6-step-up`, { full: false });
    await p2.fill('Code', await freshCode());
    await p2.click('Confirm');
    await p2.waitText('Saved.', 20_000);
    say('the guarded action asked for the code, and saved after it');
    await open(p2, '/settings#account', 'Signed-in sessions');
    await sleep(1200);
    saveText(`${prefix}-7-account`, await p2.evaluate('document.querySelector("main")?.innerText ?? ""'));
    await shot(p2, `${prefix}-7-sessions-and-log`);
    // Off again, as the lab is left: the code is asked first.
    await p2.evaluate('window.confirm = () => true');
    await p2.click('Turn off');
    await sleep(800);
    if (await p2.evaluate('!!document.querySelector("#step-up-code")')) {
      await p2.fill('Code', await freshCode());
      await p2.click('Confirm');
    }
    await p2.waitFor('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Turn on")', 20_000);
    await shot(p2, `${prefix}-8-off-again`);
    say('the second factor is off again');
  } finally { await p2.close(); }
  fs.rmSync(TOTP_FILE, { force: true });
  say('the key file is deleted');
}

async function failures(prefix) {
  // An untrusted client (no device cookie), from the workstation: wrong passwords for the owner's name.
  const lines = [];
  for (let i = 1; i <= 8; i++) {
    const r = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Liminal': '1' }, body: JSON.stringify({ username: cfg.user, password: `wrong-${i}` }) });
    lines.push(`attempt ${i}: ${r.status}${r.headers.get('retry-after') ? `, Retry-After ${r.headers.get('retry-after')} s` : ''}`);
  }
  say(lines.join('\n'));
  saveText(`${prefix}-failures`, lines.join('\n'));
}

async function self(prefix, step, arg) {
  const page = await browser({ height: 1000, scheme: 'dark' });
  try {
    await signIn(page);
    await open(page, '/settings#self', 'Update this app');
    await sleep(1500);
    await page.evaluate('window.confirm = () => true');
    if (step === 'locate') await page.click(await page.evaluate('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Look again") ? "Look again" : "Find it in Proxmox"'));
    if (step === 'confirm') await page.click('Confirm this address');
    if (step === 'check') await page.click('Look for new versions');
    if (step === 'update') {
      await page.click(`Update to ${arg}`);
      const id = await jobIdFromUrl(page);
      say(`self-update job ${id}`);
      fs.writeFileSync(path.join(LAB, `self-update-${arg}.job`), id);
      return;
    }
    await sleep(6000);
    await open(page, '/settings#self', 'Update this app');
    await sleep(1500);
    saveText(`${prefix}-${step}`, await page.evaluate('[...document.querySelectorAll(".card")].find((c) => c.innerText.includes("Update this app"))?.innerText ?? ""'));
    await shot(page, `${prefix}-${step}`);
  } finally { await page.close(); }
}

/**
 * Item 55: wrong passwords for the owner's name from another address (lab-linux, curl as the lab admin) must not keep
 * out the owner's own browser, which signed in before (its device cookie); a new browser is delayed.
 */
async function trusted(prefix) {
  const { ssh } = await import('./lab.mjs');
  const owner = await browser({ height: 900, scheme: 'dark' });
  const lines = [];
  try {
    await signIn(owner);
    lines.push('1. The owner\'s browser signs in (it gets its device cookie).');
    const tries = ssh('lab-linux', `for i in 1 2 3 4 5 6 7 8; do curl -sk -o /dev/null -w "%{http_code} " -X POST -H 'Content-Type: application/json' -H 'X-Liminal: 1' -d '{"username":"${cfg.user}","password":"wrong-$i"}' ${BASE}/api/v1/auth/login; done`);
    lines.push(`2. From lab-linux (another address), eight wrong passwords for "${cfg.user}": ${tries}`);
    // The owner signs out and in again in the same browser.
    await owner.evaluate("fetch('/api/v1/auth/logout', { method: 'POST', headers: { 'X-Liminal': '1' } })");
    await owner.goto(`${BASE}/`);
    await owner.waitFor('!!document.querySelector("#u")', 20_000);
    await owner.fill('Username', cfg.user);
    await owner.fill('Password', cfg.password);
    await owner.click('Sign in');
    await owner.waitFor('!!document.querySelector("nav") || !!document.querySelector(".alert.bad")', 20_000);
    const ok = await owner.evaluate('!!document.querySelector("nav")');
    lines.push(`3. The owner's browser signs in again right after: ${ok ? 'signed in' : `refused: ${await owner.evaluate('document.querySelector(".alert.bad")?.innerText')}`}`);
    await shot(owner, `${prefix}-trusted-after-failures`, { full: false });
  } finally { await owner.close(); }
  // A new browser (no device cookie), from the workstation.
  const r = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Liminal': '1' }, body: JSON.stringify({ username: cfg.user, password: cfg.password }) });
  lines.push(`4. A new client without a device cookie, from the workstation, with the right password: ${r.status}${r.headers.get('retry-after') ? `, Retry-After ${r.headers.get('retry-after')} s` : ''}`);
  say(lines.join('\n'));
  saveText(`${prefix}-trusted`, lines.join('\n'));
}

/**
 * Follows a job through the app's API while the app restarts and its VM may be rolled back under it: a request
 * that fails is tried again, and a session the rollback forgot is made again. Prints every change of a step.
 */
async function follow(jobId, prefix, minutes = 40) {
  const end = Date.now() + minutes * 60_000;
  let cookie = '';
  const seen = new Map();
  const login = async () => {
    const r = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Liminal': '1' }, body: JSON.stringify({ username: cfg.user, password: cfg.password }) });
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
  };
  let last = '';
  for (;;) {
    if (Date.now() > end) throw new Error(`job ${jobId} did not finish within ${minutes} minutes`);
    try {
      if (!cookie) await login();
      const r = await fetch(`${BASE}/api/v1/jobs/${jobId}?afterLogId=999999999`, { headers: { cookie }, signal: AbortSignal.timeout(10_000) });
      if (r.status === 401) { cookie = ''; continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      for (const s of d.steps) {
        const key = `${s.status}:${s.attempt}`;
        if (seen.get(s.seq) !== key) {
          seen.set(s.seq, key);
          if (s.status !== 'pending') say(`   step ${s.seq + 1} ${s.title}: ${s.status}${s.attempt > 1 ? ` (attempt ${s.attempt})` : ''}${s.error ? ` | ${s.error.split('\n')[0].slice(0, 200)}` : ''}`);
        }
      }
      if (['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(d.job.status)) {
        say(`job ${jobId}: ${d.job.status}: ${d.job.summary}`);
        const log = await (await fetch(`${BASE}/api/v1/jobs/${jobId}/log.txt`, { headers: { cookie } })).text();
        saveText(`${prefix}-job`, log);
        return d.job;
      }
      last = '';
    } catch (e) {
      const m = `the app does not answer (${e.message}); trying again`;
      if (m !== last) say(m);
      last = m;
    }
    await sleep(5000);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
const commands = {
  twofa: () => twofa(rest[0]), failures: () => failures(rest[0]), self: () => self(rest[0], rest[1], rest[2]),
  follow: () => follow(rest[0], rest[1]), trusted: () => trusted(rest[0]),
};
if (!commands[cmd]) { console.error('usage: node scripts/lab-c8.mjs twofa|failures|self ...'); process.exit(2); }
commands[cmd]().then(() => process.exit(0), (e) => { console.error('FAILED:', e.message); process.exit(1); });
void get; void apiLogin; void waitJob;
