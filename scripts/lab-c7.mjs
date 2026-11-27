// Brief continuation 7 (items 44 to 51) on the lab: owner actions are clicks in headless Edge on
// lab-app, as in scripts/lab.mjs (whose helpers this reuses).
//
// Item 48a, a PowerShell script on lab-win through the helper (scenario "W", like scenario D on Linux):
//   node scripts/lab-c7.mjs w-script                 the script scenario-w v1 (PowerShell, WHO, secret API_TOKEN)
//   node scripts/lab-c7.mjs w-schedule <minutes>     its schedule on lab-win, Once in N minutes, the secret; dry run
//   node scripts/lab-c7.mjs w-wait                   the scheduled run, followed; the secret not in its text
//   node scripts/lab-c7.mjs w-v2                     v2 that fails (exit 3), pinned, run now only, dry run, Run now
//   node scripts/lab-c7.mjs w-secret                 the secret searched for on lab-win (guest agent, as root)
// Item 48a, detection by registry value and by command (software module, zip packages):
//   node scripts/lab-c7.mjs w-package <name> <zip> <registry|command> <shot>   add it, then its schedule (run now only)
//   node scripts/lab-c7.mjs run-now <schedule> <shot>   the schedule's Run now, followed
//   node scripts/lab-c7.mjs remove-from <package> <schedule> <shot>   "Remove from…", dry run, Run now
import fs from 'node:fs';
import path from 'node:path';
import * as lab from './lab.mjs';
import { browser, signIn, open, say, sleep, get, apiLogin, waitJob, job, logText, shot, dialogText, winPs, jobIdFromUrl } from './lab.mjs';

// The made-up secret of scenario W, searched for on the VM afterwards (like scenario D's).
const W_SECRET = 'scenario-w-secret-8123';
const W_SCRIPT = [
  'param([string]$WHO = "scenario W", [string]$API_TOKEN)',
  'Write-Output "hello $WHO"',
  'Write-Output "token: $API_TOKEN"',
  'Write-Output "token length $($API_TOKEN.Length)"',
  'Get-PSDrive C | ForEach-Object { Write-Output ("C: free {0:N1} GB" -f ($_.Free / 1GB)) }',
  "New-Item -ItemType File -Force -Path 'C:\\ProgramData\\scenario-w-ran.txt' | Out-Null",
  '',
].join('\n');

async function setValue(page, selector, index, value) {
  const ok = await page.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})][${index}];
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`no field ${selector} #${index}`);
}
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
async function chooseCheck(page, text) {
  return page.evaluate(`(() => {
    const l = [...document.querySelectorAll('.modal label.check')].find((x) => x.textContent.includes(${JSON.stringify(text)}));
    if (!l) return false; l.querySelector('input').click(); return true;
  })()`);
}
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
async function dryAfterSave(name, shotName) {
  const s = await scheduleByName(name);
  const dryId = s.lastRun?.targets.find((t) => t.jobId)?.jobId;
  say(`${name}: dry run ${dryId}`);
  const dj = await waitJob(dryId);
  await job(dryId, shotName);
  return dj;
}

async function wScript() {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/schedules?tab=scripts', 'New script');
    await page.click('New script');
    await page.waitText('Expected exit codes');
    await page.fill('Name', 'scenario-w');
    await page.fill('Language', 'powershell');
    await page.fill('Script', W_SCRIPT);
    await page.click('Add a parameter');
    await page.click('Add a parameter');
    await setValue(page, '.modal [aria-label="Parameter name"]', 0, 'WHO');
    await setValue(page, '.modal [aria-label="Default"]', 0, 'scenario W');
    await setValue(page, '.modal [aria-label="Parameter name"]', 1, 'API_TOKEN');
    await tickNth(page, 'secret', 1);
    await tickNth(page, 'required', 1);
    await page.fill('Expected exit codes', '0');
    await page.fill('Time limit (seconds)', '300');
    await shot(page, 'W-1-new-script');
    await page.click('Save as v1');
    await page.waitFor('!document.querySelector(".modal")', 20_000);
    say('script scenario-w v1 saved through the form');
  } finally { await page.close(); }
}

async function wSchedule(minutes) {
  const at = localIn(Number(minutes ?? 8));
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/schedules?tab=scripts', 'New script');
    await page.waitText('scenario-w');
    const ok = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent.trim().startsWith('scenario-w'));
      const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Schedule…');
      if (!b) return false; b.click(); return true;
    })()`);
    if (!ok) throw new Error('no Schedule… on scenario-w');
    await page.waitText('Version (pinned)', 20_000);
    await page.fill('Name', 'scenario W');
    await page.click('lab-win', { exact: false, within: '.modal' });
    await page.waitFor(`[...document.querySelectorAll('.modal label')].some((l) => l.textContent.trim() === 'API_TOKEN · secret')`, 20_000);
    await page.fill('API_TOKEN · secret', W_SECRET);
    await page.click('Once', { within: '.modal' });
    await page.fill('Date and time', at);
    await page.waitText('This machine, right now:', 30_000);
    await page.waitText('Next:', 30_000);
    await sleep(800);
    await shot(page, 'W-2-schedule-form');
    await page.click('Save and dry run');
    await page.waitText('History', 30_000);
    say(`schedule "scenario W" saved, once at ${at} (Europe/Stockholm)`);
  } finally { await page.close(); }
  return dryAfterSave('scenario W', 'W-2-dry-run-plan');
}

async function wWait() {
  const since = new Date(Date.now() - 60_000).toISOString();
  say(`next run ${(await scheduleByName('scenario W')).nextRunAt}; waiting`);
  let jobId;
  for (let i = 0; i < 240 && !jobId; i++) {
    const s = await scheduleByName('scenario W');
    const runs = (await get(`/api/v1/schedules/${s.id}`)).history ?? [];
    const sched = runs.find((r) => r.kind === 'scheduled' && r.createdAt >= since);
    jobId = sched?.targets?.find((t) => t.jobId)?.jobId;
    if (!jobId) await sleep(10_000);
  }
  if (!jobId) throw new Error('the scheduled run did not come');
  say(`scheduled run job ${jobId}`);
  const done = await waitJob(jobId);
  await job(jobId, 'W-3-v1-job');
  const text = await logText(jobId);
  say(`${done.status}: ${done.summary}; the secret in the job's text export: ${text.includes('8123') ? 'FOUND' : 'not there'}`);
  return done;
}

async function wV2() {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/schedules?tab=scripts', 'New script');
    await page.waitText('scenario-w');
    await page.evaluate(`[...document.querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent.trim().startsWith('scenario-w'))?.click()`);
    await page.click('New version…');
    await page.waitText('New version of scenario-w');
    await page.fill('Script', W_SCRIPT.replace("New-Item -ItemType File -Force -Path 'C:\\ProgramData\\scenario-w-ran.txt' | Out-Null\n", "New-Item -ItemType File -Force -Path 'C:\\ProgramData\\scenario-w-v2.txt' | Out-Null\nexit 3\n"));
    await page.click('Save as v2');
    await page.waitFor('!document.querySelector(".modal")', 20_000);
    say('v2 saved');
    const s = await scheduleByName('scenario W');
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
  const dj = await dryAfterSave('scenario W', 'W-4-v2-dry-run');
  if (dj.status !== 'succeeded') throw new Error(`the v2 dry run ended ${dj.status}`);
  return runNow('scenario W', 'W-4-v2-job', dj.id);
}

async function runNow(scheduleName, shotName, skipId) {
  const s = await scheduleByName(scheduleName);
  const before = new Set((s.lastRun?.targets ?? []).map((t) => t.jobId).filter(Boolean));
  if (skipId) before.add(skipId);
  const page = await browser();
  try {
    await signIn(page);
    await open(page, `/schedules/${s.id}`, 'History');
    await page.click('Run now');
    await sleep(3000);
  } finally { await page.close(); }
  let jobId;
  for (let i = 0; i < 30 && !jobId; i++) {
    const latest = (await scheduleByName(scheduleName)).lastRun;
    jobId = latest?.targets.find((t) => t.jobId && !before.has(t.jobId))?.jobId;
    if (!jobId) await sleep(2000);
  }
  if (!jobId) throw new Error('Run now made no job');
  say(`${scheduleName}: job ${jobId}`);
  const done = await waitJob(jobId);
  await job(jobId, shotName);
  say(`${done.status}: ${done.summary}`);
  return done;
}

function wSecret() {
  // Built at run time so the pattern itself is not in any command line or log on the VM.
  const out = winPs([
    "$p = 'scenario-w-secret-' + (8000 + 123)",
    '$hits = @()',
    "foreach ($d in @('C:\\ProgramData', 'C:\\Windows\\Temp', 'C:\\Users')) { $hits += Get-ChildItem -LiteralPath $d -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Length -lt 20MB } | Select-String -SimpleMatch -Pattern $p -List -ErrorAction SilentlyContinue | ForEach-Object { $_.Path } }",
    "$ev = @(Get-WinEvent -LogName 'Microsoft-Windows-PowerShell/Operational','Windows PowerShell' -MaxEvents 3000 -ErrorAction SilentlyContinue | Where-Object { $_.Message -like ('*' + $p + '*') }).Count",
    "Write-Output ('files with it: ' + $hits.Count + ($(if ($hits.Count) { ' ' + ($hits -join ', ') } else { '' })))",
    "Write-Output ('PowerShell events with it: ' + $ev)",
    "Write-Output ('v1 marker: ' + (Test-Path 'C:\\ProgramData\\scenario-w-ran.txt') + '; v2 marker: ' + (Test-Path 'C:\\ProgramData\\scenario-w-v2.txt'))",
  ].join('\n'), { timeoutS: 900 });
  say(`\n${out}`);
}

async function wPackage(name, zipPath, kind, shotName) {
  const page = await browser({ height: 1100 });
  try {
    await signIn(page);
    await open(page, '/m/software', 'Add a package');
    await page.click('Add a package');
    await page.waitText('Where it comes from');
    await page.fill('Name', name);
    if (!(await chooseCheck(page, 'Windows: a zip package'))) throw new Error('no zip choice');
    await page.waitText('Zip file');
    const { root: docRoot } = await page.send('DOM.getDocument', {});
    const { nodeId } = await page.send('DOM.querySelector', { nodeId: docRoot.nodeId, selector: 'input[type=file]' });
    await page.send('DOM.setFileInputFiles', { nodeId, files: [path.resolve(zipPath)] });
    await page.waitText('SHA-256 ', 30_000);
    await page.fill('Install command', 'install.cmd');
    await page.fill('Uninstall command (optional)', 'uninstall.cmd');
    if (kind === 'registry') {
      if (!(await chooseCheck(page, 'a registry value'))) throw new Error('no registry rule');
      await sleep(300);
      await setValue(page, '.modal [aria-label="Registry key"]', 0, 'HKLM\\SOFTWARE\\ScenarioW');
      await setValue(page, '.modal [aria-label="Value name"]', 0, 'Version');
      await setValue(page, '.modal [aria-label="Expected value"]', 0, '1');
    } else {
      if (!(await chooseCheck(page, 'a command exits with'))) throw new Error('no command rule');
      await sleep(300);
      await setValue(page, '.modal [aria-label="Detection command"]', 0, "if (Test-Path 'C:\\ProgramData\\ScenarioW2\\ok.txt') { exit 0 } else { exit 1 }");
      await setValue(page, '.modal [aria-label="Expected exit code"]', 0, '0');
    }
    await sleep(500);
    say(`the form shows SHA-256 ${(await dialogText(page)).match(/SHA-256 ([0-9a-f]{64})/i)?.[1]}`);
    await shot(page, `${shotName}-package`);
    await page.click('Save', { within: '.modal' });
    await page.waitText('Pick machines and a schedule', 30_000);
    await page.click('Pick machines and a schedule');
    await page.waitText('Version (pinned)', 20_000);
    await page.fill('Name', `${name} install`);
    await page.click('lab-win', { exact: false, within: '.modal' });
    await page.click('Run now only', { within: '.modal' });
    await page.waitText('This machine, right now:', 60_000);
    await sleep(800);
    await page.click('Save and dry run');
    await page.waitText('History', 60_000);
  } finally { await page.close(); }
  return dryAfterSave(`${name} install`, `${shotName}-dry-run`);
}

/** Item 48: a distribution package (apt or dnf) through the software module, then its schedule on one machine (run now only). */
async function linuxPackage(name, target, shotName) {
  const page = await browser({ height: 1100 });
  try {
    await signIn(page);
    await open(page, '/m/software', 'Add a package');
    await page.click('Add a package');
    await page.waitText('Where it comes from');
    await page.fill('Name', name);
    if (!(await chooseCheck(page, 'Linux: a package (apt or dnf)'))) throw new Error('no package choice');
    await sleep(500);
    await shot(page, `${shotName}-package`);
    await page.click('Save', { within: '.modal' });
    await page.waitText('Pick machines and a schedule', 30_000);
    await page.click('Pick machines and a schedule');
    await page.waitText('Version (pinned)', 20_000);
    await page.fill('Name', `${name} on ${target}`);
    await page.click(target, { exact: false, within: '.modal' });
    await page.click('Run now only', { within: '.modal' });
    await page.waitText('This machine, right now:', 60_000);
    await sleep(800);
    await page.click('Save and dry run');
    await page.waitText('History', 60_000);
  } finally { await page.close(); }
  return dryAfterSave(`${name} on ${target}`, `${shotName}-dry-run`);
}

async function removeFrom(pkgName, scheduleName, shotName, target = 'lab-win') {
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
    await page.waitText('Version (pinned)', 20_000);
    await page.fill('Name', scheduleName);
    await page.click(target, { exact: false, within: '.modal' });
    await page.click('Run now only', { within: '.modal' });
    await page.waitText('This machine, right now:', 60_000);
    await sleep(800);
    await page.click('Save and dry run');
    await page.waitText('History', 60_000);
  } finally { await page.close(); }
  const dj = await dryAfterSave(scheduleName, `${shotName}-dry-run`);
  if (dj.status !== 'succeeded') throw new Error(`the removal's dry run ended ${dj.status}`);
  return runNow(scheduleName, shotName, dj.id);
}

/**
 * Item 48b: scenario B (docs/first-real-test.md) on any Linux guest of the lab: a marker, a check that
 * fails once the package database changed, preflight, dry run, Patch now, then checked from outside;
 * afterwards the check, the marker and the holds go. `db` is the package database the check compares.
 */
async function bScenario(name, vmid, prefix, db) {
  const started = Math.floor(Date.now() / 1000);
  const check = `test ${db} -ot /var/tmp/before-patch`;
  await lab.testRow(name);
  await lab.collect(name);
  if ((await lab.updates(name)).some((u) => u.heldAt)) await lab.releaseAll(name);
  lab.ssh(name, 'sudo touch /var/tmp/before-patch');
  const before = lab.ssh(name, `${check}; echo $?`);
  if (before !== '0') throw new Error(`the marker check printed ${before} before the job, expected 0`);
  await lab.checkRemove(name);
  await lab.checkAdd(name, '0', check, `${prefix}-0-check`);
  await lab.preflight(name, `${prefix}-1-preflight`);
  const dj = await lab.dry(name, `${prefix}-2-dry-run`);
  if (dj.status !== 'succeeded') throw new Error(`the dry run ended ${dj.status}: ${dj.summary}`);
  const j = await lab.patch(name, `${prefix}-3-rolled-back`);
  const tasks = JSON.parse(lab.root(`pvesh get /nodes/pve-p1/tasks --vmid ${vmid} --limit 20 --output-format json`))
    .filter((t) => t.starttime >= started).reverse().map((t) => `${t.type} by ${t.user}: ${t.status}`);
  const inside = lab.ssh(name, `uname -r; ${check}; echo "marker check $?"`);
  const ups = await lab.updates(name);
  const lines = [`Scenario B on ${name} (${new Date().toISOString()})`, `Job ${j.id}: ${j.status}: ${j.summary}`,
    ...tasks.map((t) => `Proxmox task ${t}`), ...inside.split('\n').map((l) => `${name}: ${l}`), `In the app: ${ups.length} pending, ${ups.filter((u) => u.heldAt).length} held back`];
  lab.saveText(`${prefix}-4-checked-from-outside`, lines.join('\n'));
  say(`\n${lines.join('\n')}`);
  await lab.checkRemove(name);
  lab.ssh(name, 'sudo rm -f /var/tmp/before-patch');
  await lab.releaseAll(name);
  return j;
}

/**
 * docs/setup-linux.md step 2 for a target that exists already: its credential's public key, limited to
 * the app VM, put in place line by line as root (as the lab script's `linux` does for a new target).
 */
async function installKey(name, from = '192.168.1.220') {
  await apiLogin();
  const t = await lab.targetByName(name);
  const cred = (await get('/api/v1/credentials')).credentials.find((c) => c.id === t.credentialId);
  const pub = cred?.publicInfo?.publicKey;
  if (!pub?.startsWith('ssh-ed25519 ')) throw new Error(`no public key for ${name}`);
  const lines = [
    'id liminal >/dev/null 2>&1 || useradd -m -s /bin/bash liminal',
    'install -d -m 700 -o liminal -g liminal /home/liminal/.ssh',
    `echo 'from="${from}" ${pub}' > /home/liminal/.ssh/authorized_keys`,
    'chown liminal:liminal /home/liminal/.ssh/authorized_keys',
    'chmod 600 /home/liminal/.ssh/authorized_keys',
    "echo 'liminal ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/liminal",
    'chmod 440 /etc/sudoers.d/liminal',
  ];
  const out = lab.ssh(name, 'sudo bash -s 2>&1; true', `${lines.join('\n')}\n`);
  say(`key of ${name} installed${out ? `: ${out}` : ''}`);
}

const [cmd, ...rest] = process.argv.slice(2);
const commands = {
  'w-script': wScript,
  'w-schedule': () => wSchedule(rest[0]),
  'w-wait': wWait,
  'w-v2': wV2,
  'w-secret': wSecret,
  'w-package': () => wPackage(rest[0], rest[1], rest[2], rest[3]),
  'run-now': () => runNow(rest[0], rest[1]),
  'remove-from': () => removeFrom(rest[0], rest[1], rest[2], rest[3]),
  'linux-package': () => linuxPackage(rest[0], rest[1], rest[2]),
  // b-scenario <target> <vmid> <shot prefix> <package database file>
  'b-scenario': () => bScenario(rest[0], rest[1], rest[2], rest[3]),
  'install-key': () => installKey(rest[0], rest[1]),
};
if (!commands[cmd]) {
  console.error(`usage: node scripts/lab-c7.mjs <${Object.keys(commands).join('|')}> ...`);
  process.exit(2);
}
try {
  await commands[cmd]();
} catch (err) {
  say(`FAILED: ${err.message}`);
  process.exitCode = 1;
}
void fs;
void jobIdFromUrl;
