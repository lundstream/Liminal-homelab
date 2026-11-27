// Item 52: scenario B recorded for real, in one browser, at a steady rate (docs/brief-continuation-8.md).
//
//   node scripts/record-b.mjs <frames dir> [--no-deploy]
//
// Prepares the lab exactly as the release gate does (the current branch deployed to lab-app, lab-linux back
// at before-test, collected, nothing held, the guide's marker), then records ONE headless Edge page in the
// night theme at 1360 x 900 while it does what the owner would do, in the same page: the check added, the
// preflight, the dry run, Patch now and the job page live to its end, the Status page, the wall view, the
// rollback mail in the lab's mail catcher and Proxmox's task list as the read-only lab viewer. A frame every
// 500 ms whatever happens on the screen (JPEG, quality 85), each with the time it was taken; marks with the
// time of every action and every change of a job step. Nothing is staged: what the page shows is what the
// app did. Afterwards the result is checked from outside as the gate checks it, and the lab is tidied as the
// gate tidies it (the check and the marker removed, the held versions offered again).
//
// Output: <frames dir>/f00001.jpg ..., <frames dir>/index.json ({ frames: [{ f, t }], marks: [{ t, label }] }),
// and the texts docs/competition/video/b-run-outside.txt and b-run-job-log.txt.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import {
  browser, signIn, open, waitJob, get, apiLogin, targetByName, logText, root, ssh, updates, releaseAll,
  checkRemove, testRow, collect, resetGuest, deploy, mails, sleep, say, currentBranch, jobIdFromUrl,
} from './lab.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const LAB = path.join(REPO, '.dev', 'lab');
const OUT = path.join(REPO, 'docs', 'competition', 'video');
const B_CHECK = 'test /var/lib/dpkg/status -ot /var/tmp/before-patch';
const TERMINAL = ['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'];

const args = process.argv.slice(2);
const dir = path.resolve(args.find((a) => !a.startsWith('--')) ?? '');
if (!args.find((a) => !a.startsWith('--'))) throw new Error('usage: node scripts/record-b.mjs <frames dir> [--no-deploy]');
if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} is not empty: a recording never mixes two runs`);
fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

const index = { branch: currentBranch(), commit: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim(), width: 1360, height: 900, scheme: 'dark', intervalMs: 500, frames: [], marks: [] };
const saveIndex = () => fs.writeFileSync(path.join(dir, 'index.json'), `${JSON.stringify(index, null, 1)}\n`);
const mark = (label) => { index.marks.push({ t: new Date().toISOString(), label }); say(`mark: ${label}`); };

// ---------------------------------------------------------------------------
// Preparation, as the gate does it (not recorded: the lab is put at B's starting point)
// ---------------------------------------------------------------------------
const started = Math.floor(Date.now() / 1000);
if (!args.includes('--no-deploy')) await deploy();
await resetGuest(9002, 'lab-linux');
await testRow('lab-linux');
await collect('lab-linux');
if ((await updates('lab-linux')).some((u) => u.heldAt)) await releaseAll('lab-linux');
await checkRemove('lab-linux');
// B's prerequisites and step 1, in the VM, as the guide says (just before the job: the marker).
ssh('lab-linux', 'sudo systemctl stop unattended-upgrades apt-daily.timer apt-daily-upgrade.timer; sudo touch /var/tmp/before-patch');
const before = ssh('lab-linux', `${B_CHECK}; echo $?`);
if (before !== '0') throw new Error(`the marker check printed ${before} before the job, expected 0`);
index.markerMadeAt = new Date().toISOString();
say('the marker made in lab-linux; its check prints 0');

// ---------------------------------------------------------------------------
// The recording
// ---------------------------------------------------------------------------
const page = await browser({ width: 1360, height: 900, scheme: 'dark' });
let recording = false;
let n = 0;
async function frameLoop() {
  while (recording) {
    const t0 = Date.now();
    try {
      const r = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
      const f = `f${String(++n).padStart(5, '0')}.jpg`;
      fs.writeFileSync(path.join(dir, f), Buffer.from(r.data, 'base64'));
      index.frames.push({ f, t: new Date(t0).toISOString() });
      if (n % 60 === 0) saveIndex();
    } catch (e) {
      // A capture during a navigation can fail; the next one is 500 ms later. Counted, never hidden.
      index.missed = (index.missed ?? 0) + 1;
    }
    await sleep(Math.max(0, 500 - (Date.now() - t0)));
  }
}
/** Clicks a link or button in the app's navigation bar (a person's click; the app does not reload). */
const nav = (text) => page.click(text, { within: 'nav' });
/** Clicks a button in the Targets table row of lab-linux, on the Targets page already open. */
async function rowButton(button) {
  await page.waitText('lab-linux', 20_000);
  const ok = await page.evaluate(`(() => {
    const row = [...document.querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent.trim().startsWith('lab-linux'));
    const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(button)});
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!ok) throw new Error(`no ${button} button on the row of lab-linux`);
}
/** Follows a job through the API and marks every change of a step (its title, status and attempt). */
async function follow(jobId, prefix) {
  const seen = new Map();
  for (;;) {
    const d = await get(`/api/v1/jobs/${jobId}?afterLogId=999999999`);
    for (const s of d.steps) {
      const key = `${s.status}:${s.attempt}`;
      if (seen.get(s.seq) !== key) {
        seen.set(s.seq, key);
        if (s.status !== 'pending') mark(`${prefix} step ${s.seq + 1} ${s.title}: ${s.status}${s.attempt > 1 ? ` (attempt ${s.attempt})` : ''}`);
      }
    }
    if (TERMINAL.includes(d.job.status)) { mark(`${prefix} job ${d.job.status}: ${d.job.summary}`); return d.job; }
    await sleep(1000);
  }
}

let patchJob;
let mailId;
let tunnel;
try {
  await signIn(page);
  await apiLogin();
  await open(page, '/machines', 'Add machine');
  await sleep(500);
  recording = true;
  const loop = frameLoop();
  mark('targets page');
  await sleep(3000);

  // Scenario B step 1: the check.
  mark('checks dialog opened');
  await rowButton('Checks');
  await page.waitText('Health checks');
  await sleep(1500);
  await page.fill('Kind', 'command');
  await page.fill('Command (runs on the target)', B_CHECK);
  await page.fill('Expected exit code', '0');
  await sleep(2500);
  await page.click('Add check');
  await page.waitText(`"${B_CHECK}" exits 0`);
  mark('check added');
  await sleep(3000);
  await page.click('Done');
  await sleep(1500);

  // Step 2: the preflight and the dry run.
  mark('preflight started');
  await rowButton('Preflight');
  await page.waitFor('document.body.innerText.includes("Checked ")', 120_000);
  mark('preflight finished');
  index.preflightText = await page.evaluate('document.querySelector(".modal")?.innerText ?? ""');
  await sleep(4000);
  await page.click('Next: dry run');
  const dryId = await jobIdFromUrl(page);
  mark(`dry run job ${dryId}`);
  const dry = await follow(dryId, 'dry run');
  if (dry.status !== 'succeeded') throw new Error(`the dry run ended ${dry.status}: ${dry.summary}`);
  await sleep(5000);

  // Step 3: Patch now, and the job page live to its end.
  await nav('Machines');
  await page.waitText('Add machine');
  await sleep(1500);
  mark('patch dialog opened');
  await rowButton('Patch');
  await page.waitText('Patch now');
  await sleep(2500);
  mark('patch now clicked');
  await page.click('Patch now');
  const patchId = await jobIdFromUrl(page);
  mark(`patch job ${patchId}`);
  patchJob = await follow(patchId, 'patch');
  await sleep(8000);

  // Then the Status page, the wall view, the mail and Proxmox's task list.
  mark('status page');
  await nav('Status');
  await page.waitText('Open the wall view', 20_000);
  await sleep(7000);
  mark('wall view');
  // The page's link opens the wall in a new tab; the recording has one tab, so the same address is opened in it.
  await page.goto(`https://${JSON.parse(fs.readFileSync(path.join(LAB, 'lab.json'), 'utf8')).appHost ?? '192.168.1.220'}/wall`);
  await page.waitText('lab-linux', 20_000);
  await sleep(7000);

  // The mail: the notifier sends it within a minute or so of the job's end; wait for it in the catcher.
  for (let i = 0; i < 60 && !mailId; i++) {
    const list = JSON.parse(ssh('lab-app', 'curl -s http://127.0.0.1:8025/api/v1/messages?limit=50')).messages;
    mailId = list.find((m) => /rolled back/i.test(m.Subject) && Date.parse(m.Created) >= started * 1000)?.ID;
    if (!mailId) await sleep(5000);
  }
  if (!mailId) throw new Error('no rollback mail in the catcher within five minutes');
  tunnel = spawn('ssh', ['-F', path.join(LAB, 'ssh_config'), '-o', 'BatchMode=yes', '-N', '-L', '18025:127.0.0.1:8025', 'lab-app'], { stdio: 'ignore' });
  await sleep(2500);
  mark('mail catcher inbox');
  await page.goto('http://127.0.0.1:18025/');
  await sleep(5000);
  mark('rollback mail');
  await page.goto(`http://127.0.0.1:18025/view/${mailId}`);
  await sleep(8000);

  // Proxmox's task list for lab-linux, as the read-only lab viewer (PVEAuditor).
  const viewer = JSON.parse(fs.readFileSync(path.join(LAB, 'pve-viewer.json'), 'utf8'));
  const res = await fetch('https://192.168.1.12:8006/api2/json/access/ticket', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: viewer.user, password: viewer.password }),
  });
  const ticket = (await res.json()).data?.ticket;
  if (!ticket) throw new Error('no Proxmox ticket for the viewer');
  await page.send('Network.enable');
  await page.send('Network.setCookie', { name: 'PVEAuthCookie', value: ticket, domain: '192.168.1.12', path: '/', secure: true });
  mark('proxmox');
  await page.goto('https://192.168.1.12:8006/#v1:0:=qemu%2F9002');
  await sleep(3000);
  const clicked = await page.evaluate(`(() => {
    const els = [...document.querySelectorAll('span, div, a')].filter((e) => e.textContent.trim() === 'Task History' && e.offsetParent !== null);
    const el = els.find((e) => ![...e.children].some((c) => c.textContent.trim() === 'Task History')) ?? els[0];
    if (!el) return false;
    for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, view: window }));
    return true;
  })()`);
  if (!clicked) throw new Error('no Task History in the Proxmox UI');
  mark('proxmox task history');
  await page.waitText('Rollback', 30_000);
  await sleep(9000);
  mark('end');
  recording = false;
  await loop;
} finally {
  recording = false;
  saveIndex();
  if (tunnel) tunnel.kill();
  index.consoleErrors = page.errors;
  saveIndex();
  await page.close();
}
say(`${n} frames (${index.missed ?? 0} captures missed during navigations) in ${dir}`);

// ---------------------------------------------------------------------------
// Checked from outside, as the gate checks it
// ---------------------------------------------------------------------------
const lines = [`Scenario B recorded (item 52), branch ${index.branch} (${index.commit}), ${new Date().toISOString()}`,
  `Job ${patchJob.id}: ${patchJob.status}: ${patchJob.summary}`];
const tasks = JSON.parse(root('pvesh get /nodes/pve-p1/tasks --vmid 9002 --limit 20 --output-format json'))
  .filter((t) => t.starttime >= started && ['qmsnapshot', 'qmrollback', 'qmstart'].includes(t.type));
for (const t of tasks.reverse()) lines.push(`Proxmox task ${t.type} by ${t.user}: ${t.status}, started ${new Date(t.starttime * 1000).toISOString()}`);
const inside = ssh('lab-linux', `uname -r; dpkg-query -W -f='\${Package} \${Version}\\n' libc6 openssh-server; apt list --upgradable 2>/dev/null | grep -c 'upgradable from'; ${B_CHECK}; echo "marker check $?"`);
lines.push(...inside.split('\n').map((l) => `lab-linux: ${l}`));
const ups = await updates('lab-linux');
lines.push(`In the app: ${ups.length} pending, ${ups.filter((u) => u.heldAt).length} held back`);
lines.push(`Mail in the lab catcher: ${mails(new Date(started * 1000).toISOString())}`);
const ok = patchJob.status === 'rolled_back' && /healthy again/.test(patchJob.summary ?? '')
  && tasks.some((t) => t.type === 'qmrollback' && t.status === 'OK' && t.user.startsWith('liminal@pve'))
  && inside.includes('marker check 0') && ups.length > 0 && ups.every((u) => u.heldAt);
lines.push(ok ? 'RESULT: PASSED (rolled back and healthy, checked from outside)' : 'RESULT: FAILED');
fs.writeFileSync(path.join(OUT, 'b-run-outside.txt'), `${lines.join('\n')}\n`);
fs.writeFileSync(path.join(OUT, 'b-run-job-log.txt'), await logText(patchJob.id));
index.outside = lines;
index.patchJobId = patchJob.id;
saveIndex();
say(`\n${lines.join('\n')}`);

// B's "Afterwards", as the gate does it (the apt timers stay off, D-195).
await checkRemove('lab-linux');
ssh('lab-linux', 'sudo rm -f /var/tmp/before-patch');
await releaseAll('lab-linux');
if (!ok) throw new Error('scenario B did not pass');
