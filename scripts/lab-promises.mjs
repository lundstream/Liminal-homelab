// Item 29 (docs/brief-continuation-5.md): the website's promises on real machines. Owner actions
// are clicks in headless Edge on lab-app, exactly as with scripts/lab.mjs (whose helpers this
// reuses); root on the lab host only prepares and checks from outside.
//
//   node scripts/lab-promises.mjs ring <name> <automatic|approve> <delay d> <deadline d> <HH:MM> <hours> [shot]
//   node scripts/lab-promises.mjs member <target> <ring name|none> [shot]
//   node scripts/lab-promises.mjs policy-wait <target> <since ISO> [minutes]   until the planner made a job
//   node scripts/lab-promises.mjs approve <job id> <window|now> [shot]
//   node scripts/lab-promises.mjs overview <shot>          the Overview, whole page
//   node scripts/lab-promises.mjs at <minutes>             the lab's wall-clock time that many minutes from now
//   node scripts/lab-promises.mjs follow <job id> <shot>   follows a job to its end, then its page and log
//   node scripts/lab-promises.mjs forget-vanished [shot]   the inventory's *Remove* on every vanished guest
import fs from 'node:fs';
import path from 'node:path';
import { browser, signIn, open, shot, say, sleep, get, apiLogin, targetByName, waitJob, job, saveText, logText, root, ssh } from './lab.mjs';

const LAB = path.resolve(import.meta.dirname, '..', '.dev', 'lab');

const TZ = 'Europe/Stockholm'; // lab-app's TZ (deploy/install.sh took it from the VM)

/** "HH:MM" on the lab's wall clock, `minutes` from now. */
export function at(minutes) {
  const d = new Date(Date.now() + minutes * 60_000);
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}

/** Rings page: adds a ring, or edits the one with this name, through its form. */
export async function ring(name, mode, delay, deadline, start, hours, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/rings', 'Membership');
    const opened = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('tr')].find((r) => r.querySelector('td strong')?.textContent.trim() === ${JSON.stringify(name)});
      const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Edit');
      if (b) { b.click(); return 'edit'; }
      return 'new';
    })()`);
    if (opened === 'new') await page.click('Add ring');
    await page.waitText('Maintenance window');
    if (opened === 'new') await page.fill('Name', name);
    await page.fill('Delay after release (days)', String(delay));
    await page.fill('Deadline after release (days)', String(deadline));
    await page.click(mode === 'approve' ? 'Approve: ask first, then patch in the window' : 'Automatic: patch in the window');
    await page.fill('Starts at', start);
    await page.fill('Length (hours)', String(hours));
    // Item 47: LIMINAL_FASTKEV=on|off sets "Known exploited first" through its checkbox.
    if (process.env.LIMINAL_FASTKEV) {
      const want = process.env.LIMINAL_FASTKEV === 'on';
      const r = await page.evaluate(`(() => {
        const label = [...document.querySelectorAll('.modal label.check')].find((l) => l.textContent.includes('Known exploited first'));
        const box = label && label.querySelector('input[type=checkbox]');
        if (!box) return 'no checkbox';
        if (box.checked !== ${want}) box.click();
        return box.checked ? 'on' : 'off';
      })()`);
      say(`Known exploited first: ${r}`);
      await sleep(300);
    }
    if (shotName) await shot(page, shotName);
    await page.click('Save', { within: '.modal' });
    await page.waitFor('!document.querySelector(".modal")', 15_000);
    say(`ring ${name} ${opened === 'new' ? 'added' : 'saved'}: ${mode}, delay ${delay} d, deadline ${deadline} d, window every day ${start} for ${hours} h`);
  } finally { await page.close(); }
}

/** Rings page, Membership: the target's ring select. */
export async function member(target, ringName, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/rings', 'Membership');
    await page.waitText(target, 20_000);
    const r = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('tr')].find((x) => x.querySelector('td span')?.textContent.trim() === ${JSON.stringify(target)});
      const sel = row?.querySelector('select');
      if (!sel) return 'no select';
      const want = ${JSON.stringify(ringName)};
      const opt = [...sel.options].find((o) => o.textContent.trim() === (want === 'none' ? 'No ring' : want));
      if (!opt) return 'no option';
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, opt.value);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return 'ok';
    })()`);
    if (r !== 'ok') throw new Error(`ring select for ${target}: ${r}`);
    await sleep(2500);
    if (shotName) await shot(page, shotName);
    say(`${target} is in ring ${ringName}`);
  } finally { await page.close(); }
}

/** Waits until the planner itself has made a job for the target (trigger "policy"). */
export async function policyWait(target, sinceIso, minutes = 30) {
  await apiLogin();
  const t = await targetByName(target);
  const since = new Date(sinceIso).getTime();
  const end = Date.now() + minutes * 60_000;
  for (;;) {
    const list = (await get(`/api/v1/jobs?targetId=${t.id}&limit=20`)).jobs;
    const j = list.find((x) => x.trigger === 'policy' && new Date(x.createdAt).getTime() >= since);
    if (j) {
      say(`the planner made job ${j.id} at ${j.createdAt}: ${j.status}${j.dryRun ? ' (dry run)' : ''}`);
      return j;
    }
    if (Date.now() > end) throw new Error(`no job from the planner for ${target} within ${minutes} min`);
    await sleep(15_000);
  }
}

/** The job page's approve buttons. */
export async function approve(jobId, which, shotName) {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, `/jobs/${jobId}`, 'Copy log as text');
    await sleep(800);
    if (shotName) await shot(page, `${shotName}-before`);
    await page.click(which === 'now' ? 'Approve and run now' : 'Approve for next window');
    await page.waitFor('!document.body.innerText.includes("Approve for next window")', 20_000);
    say(`job ${jobId} approved (${which === 'now' ? 'run now' : 'for the next window'})`);
  } finally { await page.close(); }
}

export async function overview(shotName, opts = {}) {
  const page = await browser(opts);
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await sleep(2000);
    const verdict = await page.evaluate('document.querySelector(".status-card, .card")?.innerText ?? ""');
    saveText(shotName, verdict);
    await shot(page, shotName);
    if (page.errors.length) say('console errors:', page.errors.join(' | '));
  } finally { await page.close(); }
}

async function follow(jobId, shotName) {
  await waitJob(jobId, { timeoutMs: 6 * 3600_000 });
  await job(jobId, shotName);
}

/**
 * A new lab guest becomes reachable as the lab admin: its address through the QEMU guest agent
 * (no scanning), its SSH host key read from inside through the agent and pinned before the first
 * connection, and a Host block in .dev/lab/ssh_config.
 */
export async function addGuest(vmid, alias) {
  const end = Date.now() + 10 * 60_000;
  let ip = null;
  while (!ip) {
    try {
      const ifs = JSON.parse(root(`qm guest cmd ${vmid} network-get-interfaces`));
      ip = ifs.flatMap((i) => i['ip-addresses'] ?? []).find((a) => a['ip-address-type'] === 'ipv4' && !a['ip-address'].startsWith('127.'))?.['ip-address'] ?? null;
    } catch { /* the agent is not up yet */ }
    if (!ip) {
      if (Date.now() > end) throw new Error(`VM ${vmid}: no address from the guest agent within 10 minutes`);
      await sleep(10_000);
    }
  }
  const out = JSON.parse(root(`qm guest exec ${vmid} -- cat /etc/ssh/ssh_host_ed25519_key.pub`));
  const key = String(out['out-data'] ?? '').trim().split(/\s+/).slice(0, 2).join(' ');
  if (!key.startsWith('ssh-ed25519 ')) throw new Error(`VM ${vmid}: no host key read through the agent`);
  const kh = path.join(LAB, 'known_hosts');
  const lines = fs.readFileSync(kh, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith(`${ip} `));
  fs.writeFileSync(kh, `${[...lines, `${ip} ${key}`].join('\n')}\n`);
  const cfgFile = path.join(LAB, 'ssh_config');
  let sshCfg = fs.readFileSync(cfgFile, 'utf8').replace(new RegExp(`Host ${alias}\\n  HostName [^\\n]+\\n`), '');
  sshCfg = sshCfg.replace('Host lab-*\n', `Host ${alias}\n  HostName ${ip}\nHost lab-*\n`);
  fs.writeFileSync(cfgFile, sshCfg);
  say(`${alias} (VM ${vmid}) at ${ip}; host key pinned from inside: ${key.slice(0, 40)}...`);
  return ip;
}

/** Settings, Patching and schedules: one field by its label, Save. */
export async function setting(label, value, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/settings', 'Patching and schedules');
    await page.click('Patching and schedules');
    await page.waitText(label);
    await page.fill(label, value);
    await page.click('Save');
    await page.waitText('Saved.');
    if (shotName) await shot(page, shotName);
    say(`Settings: "${label}" = "${value}", saved`);
  } finally { await page.close(); }
}

/**
 * docs/setup-docker.md: Add target, type Docker host, a new key for it, the key installed with
 * the guide's lines (limited to the app VM's address), Test, the host key compared before
 * trusting.
 */
export async function dockerTarget(name, address, hostSnapshot = true) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/machines', 'Add machine');
    await page.click('Add machine');
    await page.waitText('SSH user on the target');
    await page.fill('Type', 'docker');
    await page.waitText('Docker socket');
    await page.fill('Name', name);
    await page.fill('Address', address);
    await page.fill('SSH key', 'New key for this target (recommended)');
    await page.fill('SSH user on the target', 'liminal');
    if (hostSnapshot) await page.click('Snapshot the Docker host VM before each batch of container updates', { exact: false });
    await shot(page, `${name}-0-add-target`);
    await page.click('Add machine', { within: '.modal' });
    await page.waitText(`Install the key for ${name}`, 30_000);
    const pub = await page.evaluate('document.querySelector(".modal pre.log")?.textContent.trim()');
    if (!pub?.startsWith('ssh-ed25519 ')) throw new Error('no public key in the dialog');
    const appIp = '192.168.1.220';
    ssh(name, `echo 'from="${appIp}" ${pub}' | sudo tee /home/liminal/.ssh/authorized_keys >/dev/null && sudo chown liminal:liminal /home/liminal/.ssh/authorized_keys && sudo chmod 600 /home/liminal/.ssh/authorized_keys`);
    say(`key installed for liminal on ${name}, from="${appIp}" as docs/setup-docker.md shows`);
    await page.click('I installed it: test the connection');
    await page.waitText('Confirm identity', 30_000);
    const text = await page.evaluate('document.querySelector(".modal")?.innerText ?? ""');
    const shown = (text.match(/SSH host key of [^\n]*:\s*(SHA256:[A-Za-z0-9+/=]+)/) ?? text.match(/SHA256:[A-Za-z0-9+/=]+/))?.slice(-1)[0];
    const real = ssh(name, 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub').split(/\s+/)[1];
    say(`host key shown: ${shown}; on the VM: ${real}`);
    if (!shown || shown !== real) throw new Error('the host key does not match the VM: not trusting it');
    await page.click('Trust and continue');
    await page.waitFor('document.querySelector(".modal")?.innerText.includes("Connected.") || document.querySelector(".modal .alert.bad")', 90_000);
    saveText(`${name}-1-connected`, await page.evaluate('document.querySelector(".modal")?.innerText ?? ""'));
    await shot(page, `${name}-1-connected`);
  } finally { await page.close(); }
}

/** Scenario A step 1 on a new Linux guest: the app's user and sudo rule, the guide's commands. */
export function appUser(alias) {
  ssh(alias, "id liminal >/dev/null 2>&1 || sudo useradd -m -s /bin/bash liminal; sudo install -d -m 700 -o liminal -g liminal /home/liminal/.ssh; echo 'liminal ALL=(ALL) NOPASSWD:ALL' | sudo tee /etc/sudoers.d/liminal >/dev/null; sudo chmod 440 /etc/sudoers.d/liminal");
  say(`${alias}: the user liminal and its sudo rule, as the guide says`);
}

/** The Overview: a target's state count (any kind), then "Collect now" in its dialog. */
export async function collectAny(name) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await page.waitText(name, 20_000);
    const clicked = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.name')?.textContent.trim() === ${JSON.stringify(name)} && [...r.querySelectorAll('button')].some((x) => /update|up to date|Collect now/.test(x.textContent)));
      const b = row && [...row.querySelectorAll('button')].find((x) => /update|up to date|Collect now/.test(x.textContent));
      if (!b) return 'none'; b.click(); return b.textContent.trim();
    })()`);
    if (clicked === 'none') throw new Error(`no state button for ${name} on the overview`);
    if (clicked !== 'Collect now') {
      await page.click('Collect now', { within: '.modal' });
      await page.waitFor('!(document.querySelector(".modal")?.innerText ?? "").includes("Collecting…")', 300_000);
    } else {
      await page.waitFor(`![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Collecting…')`, 300_000);
    }
    say(`${name}: collected (clicked "${clicked}")`);
  } finally { await page.close(); }
}

/** The Overview: a container's "Update…", then "Dry run" or "Update now"; follows the job. */
export async function containerUpdate(container, mode, shotName) {
  const page = await browser({ height: 1000 });
  let id;
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await page.waitText(container, 20_000);
    const ok = await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find((r) => r.querySelector('.name')?.textContent.trim() === ${JSON.stringify(container)});
      const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Update…');
      if (!b) return row ? 'no Update… in: ' + row.innerText.replace(/\\n/g, ' ') : 'no row';
      b.click(); return 'ok';
    })()`);
    if (ok !== 'ok') throw new Error(`${container}: ${ok}`);
    await page.waitText('Image rollback does not undo data changes');
    await page.click(mode === 'dry' ? 'Dry run' : 'Update now', { within: '.modal' });
    await page.waitFor('/^\\/jobs\\/[0-9a-f-]{36}$/.test(location.pathname)', 30_000);
    id = (await page.evaluate('location.pathname')).split('/').pop();
    say(`${container}: ${mode === 'dry' ? 'dry run' : 'update'} job ${id}`);
  } finally { await page.close(); }
  const j = await waitJob(id);
  await job(id, shotName);
  return j;
}

/**
 * D-176: the helper install timed out once after 120 s without a cause found. Installs it through
 * the UI (Helper, Install) `times` times in a row on a Windows target and records how long each
 * job and its PowerShell call took.
 */
async function helperTiming(name, times, label) {
  const { helper } = await import('./lab.mjs');
  const t = await targetByName(name);
  const out = [];
  for (let i = 1; i <= times; i++) {
    const since = Date.now();
    await helper(name, `${label}-${i}`);
    const list = (await get(`/api/v1/jobs?targetId=${t.id}&limit=5`)).jobs;
    const j = list.find((x) => new Date(x.createdAt).getTime() >= since - 5000) ?? list[0];
    const secs = (new Date(j.finishedAt).getTime() - new Date(j.startedAt).getTime()) / 1000;
    const line = `install ${i}: job ${j.id} ${j.status} in ${secs.toFixed(1)} s: ${j.summary}`;
    say(line);
    out.push(line);
  }
  saveText(label, out.join('\n'));
}

/** Settings, Modules: switches the named modules on (shot of their cards first), then Restart now. */
export async function modulesOn(names, shotName) {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/settings#modules', 'Modules');
    await page.click('Modules');
    await page.waitText(names[0], 20_000);
    await sleep(800);
    if (shotName) await shot(page, shotName);
    for (const name of names) {
      const state = await page.evaluate(`(() => {
        const card = [...document.querySelectorAll('.card')].find((c) => c.querySelector('h2')?.textContent.includes(${JSON.stringify(name)}));
        const b = card && [...card.querySelectorAll('button')].find((x) => /Switch (on|off)/.test(x.textContent));
        if (!b) return 'none';
        if (b.textContent.includes('Switch on')) { b.click(); return 'switched on'; }
        return 'already on';
      })()`);
      say(`${name}: ${state}`);
      await sleep(1200);
    }
    if (await page.evaluate('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Restart now")')) {
      await page.evaluate('window.confirm = () => true');
      await page.click('Restart now');
      say('Restart now: the app restarts');
      await sleep(5000);
    }
  } finally { await page.close(); }
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`https://${'192.168.1.220'}/api/v1/health`)).ok) break; } catch { /* restarting */ }
    await sleep(2000);
  }
}

/** The vulnerability watch's page: "Confirm this address" on every source, then "Fetch now". */
export async function vulnConfirm() {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/m/vuln-watch', 'Sources');
    await sleep(1000);
    for (let i = 0; i < 3; i++) {
      const has = await page.evaluate('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Confirm this address")');
      if (!has) break;
      await page.click('Confirm this address');
      await sleep(1500);
    }
    await page.waitText('Fetch now', 10_000);
    await page.click('Fetch now');
    say('both sources confirmed in the page; fetch started');
  } finally { await page.close(); }
}

/** Item 47: confirm only the sources whose address contains one of `hosts`, in the page, then Fetch now. */
export async function vulnConfirmSome(hosts, shotName) {
  const page = await browser({ height: 1400 });
  try {
    await signIn(page);
    await open(page, '/m/vuln-watch', 'Sources');
    await sleep(1000);
    for (const h of hosts) {
      const r = await page.evaluate(`(() => {
        const li = [...document.querySelectorAll('.vw-sources li')].find((x) => x.querySelector('strong')?.textContent.includes(${JSON.stringify(h)}));
        const b = li && [...li.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Confirm this address');
        if (!li) return 'no such source';
        if (!b) return 'already confirmed';
        b.click();
        return 'confirmed';
      })()`);
      say(`${h}: ${r}`);
      await sleep(1500);
    }
    if (shotName) await shot(page, shotName);
    await page.waitText('Fetch now', 10_000);
    await page.click('Fetch now');
    say('fetch started');
  } finally { await page.close(); }
}

/** The vulnerability watch: "Stop using it" on every confirmed source. */
export async function vulnStop() {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/m/vuln-watch', 'Sources');
    await sleep(1000);
    await page.evaluate('window.confirm = () => true');
    for (let i = 0; i < 3; i++) {
      const has = await page.evaluate('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Stop using it")');
      if (!has) break;
      await page.click('Stop using it');
      await sleep(1500);
    }
    say('vulnerability watch: no source confirmed');
  } finally { await page.close(); }
}

/** Settings, Modules: "Switch off" on one module, then "Restart now". */
export async function moduleOff(name) {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/settings#modules', 'Modules');
    await page.click('Modules');
    await page.waitText(name, 20_000);
    await page.evaluate('window.confirm = () => true');
    const state = await page.evaluate(`(() => {
      const card = [...document.querySelectorAll('.card')].find((c) => c.querySelector('h2')?.textContent.includes(${JSON.stringify(name)}));
      const b = card && [...card.querySelectorAll('button')].find((x) => /Switch (on|off)/.test(x.textContent));
      if (!b) return 'none';
      if (b.textContent.includes('Switch off')) { b.click(); return 'switched off'; }
      return 'already off';
    })()`);
    say(`${name}: ${state}`);
    await sleep(1500);
    if (await page.evaluate('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Restart now")')) {
      await page.click('Restart now');
      say('Restart now: the app restarts');
      await sleep(5000);
    }
  } finally { await page.close(); }
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch('https://192.168.1.220/api/v1/health')).ok) break; } catch { /* restarting */ }
    await sleep(2000);
  }
}

/** Findings: "Scan images now" (the pinned Trivy scans the images of the Docker hosts). */
export async function scanImages() {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/findings', 'Findings');
    await page.click('Scan images now', { timeoutMs: 15_000 });
    await page.waitFor('![...document.querySelectorAll("button")].some((b) => /Scanning/.test(b.textContent))', 600_000);
    say('image scan finished');
  } finally { await page.close(); }
}

/** Settings, Language model: the app's one model, Save, Test the model. */
export async function llmSet(kind, url, model, shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/settings#llm', 'Language model');
    await page.click('Language model');
    await page.waitText('Test the model', 20_000);
    await page.fill('Kind', kind);
    await page.fill('Address', url);
    await page.fill('Model', model);
    if (kind === 'ollama') await page.fill('Context size (tokens)', '16384');
    await page.click('Save');
    await sleep(1500);
    await page.click('Test the model');
    await page.waitFor('!!document.querySelector(".alert.ok, .alert.bad") && ![...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Asking…")', 300_000);
    const r = await page.evaluate('[...document.querySelectorAll(".alert.ok, .alert.bad")].map((a) => a.innerText).join(" | ")');
    say(`test: ${r}`);
    if (shotName) await shot(page, shotName);
  } finally { await page.close(); }
}

/** Reports: "Write a report of the last 7 days", then the report as shown. */
export async function reportNow(shotName) {
  const page = await browser({ height: 1000 });
  try {
    await signIn(page);
    await open(page, '/m/reports', 'Reports');
    await page.click('Write a report of the last 7 days');
    await page.waitFor('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Write a report of the last 7 days" && !b.disabled)', 900_000);
    await sleep(2500);
    if (shotName) await shot(page, shotName);
    say('report written');
  } finally { await page.close(); }
  await apiLogin();
  const o = await get('/api/v1/modules/reports/overview');
  const r = (await get(`/api/v1/modules/reports/reports/${o.reports[0].id}`)).report;
  say(`report ${r.id}: ${r.state}, ${r.attempts} attempt(s), model ${r.model}; ${r.facts.length} facts; problems: ${r.problems.join(' | ') || 'none'}`);
  if (shotName) saveText(shotName, JSON.stringify({ state: r.state, model: r.model, kind: r.kind, attempts: r.attempts, summary: r.summary, sections: r.sections, facts: r.facts.map((f) => `${f.id} ${f.section}: ${f.text} (${f.link})`), problems: r.problems }, null, 2));
  return r;
}

const PAGES = [
  ['/', 'Inventory', 'overview'], ['/jobs', 'Jobs', 'jobs'], ['/schedules', 'New schedule', 'schedules'], ['/schedules?tab=scripts', 'New script', 'scripts'],
  ['/findings', 'Findings', 'findings'], ['/rings', 'Membership', 'rings'], ['/machines', 'Add machine', 'machines'], ['/settings', 'Settings', 'settings'],
  ['/settings#llm', 'Language model', 'settings-llm'], ['/settings#modules', 'Modules', 'settings-modules'], ['/m/software', 'Add a package', 'software'],
  ['/m/vuln-watch', 'Sources', 'vuln-watch'], ['/m/reports', 'Reports', 'reports'],
  // Brief continuation 6.
  ['/status', 'Open the wall view', 'status'], ['/wall', 'machine', 'wall'],
];

/** Item 31: every page in both themes at 1360 and 390 px; console errors and horizontal scroll fail it. */
export async function identityCheck(outDir, jobIds) {
  const pages = [...PAGES, ...jobIds.map((id, i) => [`/jobs/${id}`, 'Copy log as text', `job-${i + 1}`])];
  const problems = [];
  fs.mkdirSync(outDir, { recursive: true });
  for (const scheme of ['light', 'dark']) {
    for (const width of [1360, 390]) {
      const page = await browser({ width, height: 900, scheme });
      try {
        await signIn(page);
        for (const [p, landmark, name] of pages) {
          await open(page, p, landmark);
          await sleep(1200);
          const wide = await page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1');
          if (wide) problems.push(`${name} ${scheme} ${width}: horizontal page scroll`);
          await shot(page, `${name}-${scheme}-${width}`, { dir: outDir });
        }
        if (page.errors.length) problems.push(`${scheme} ${width}: console errors: ${page.errors.join(' | ')}`);
      } finally { await page.close(); }
    }
  }
  say(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : `all ${pages.length} pages, both themes, 1360 and 390 px: no console errors, no horizontal scroll`);
  return problems;
}

/** Item 31: the set the website and the entry need, from the lab, in both themes. */
export async function identitySet(prefix, succeeded, rolledBack, rolledBackContainer) {
  for (const scheme of ['light', 'dark']) {
    const page = await browser({ width: 1360, height: 900, scheme });
    try {
      await signIn(page);
      for (const [p, landmark, name] of [
        ['/', 'Inventory', 'overview'], [`/jobs/${succeeded}`, 'Copy log as text', 'job-succeeded'], [`/jobs/${rolledBack}`, 'Copy log as text', 'job-rolled-back'],
        [`/jobs/${rolledBackContainer}`, 'Copy log as text', 'job-rolled-back-container'], ['/schedules', 'New schedule', 'schedules'], ['/findings', 'Findings', 'findings'],
      ]) {
        await open(page, p, landmark);
        await sleep(1500);
        await shot(page, `${prefix}-${name}-${scheme}`);
      }
      if (page.errors.length) say(`console errors (${scheme}): ${page.errors.join(' | ')}`);
    } finally { await page.close(); }
  }
}

/**
 * Pages in both themes at 1360 px: each spec is "<path>|<landmark>|<name>", saved as
 * <prefix>-<name>-light.png and -dark.png in docs/competition/screens/real.
 */
export async function pagesShot(prefix, specs) {
  for (const scheme of ['light', 'dark']) {
    const page = await browser({ width: 1360, height: 900, scheme });
    try {
      await signIn(page);
      for (const spec of specs) {
        // An optional fourth part: click the button of the table row that contains this text.
        const [p, landmark, name, row] = spec.split('|');
        await open(page, p, landmark);
        await sleep(2000);
        if (row) {
          const ok = await page.evaluate(`(() => { const tr = [...document.querySelectorAll('tr')].find((r) => r.textContent.includes(${JSON.stringify(row)})); const b = tr && tr.querySelector('button'); if (b) b.click(); return !!b; })()`);
          if (!ok) throw new Error(`no row with "${row}" on ${p}`);
          await sleep(2000);
        }
        await shot(page, `${prefix}-${name}-${scheme}`);
      }
      if (page.errors.length) say(`console errors (${scheme}): ${page.errors.join(' | ')}`);
    } finally { await page.close(); }
  }
}

/** Reports: "By mail" every day or week at an hour, Save. */
export async function reportSchedule(schedule, hour, day) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/m/reports', 'Reports');
    await page.evaluate(`(() => { const s = document.querySelector('select[aria-label="Schedule"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(schedule)}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(300);
    if (schedule === 'weekly') await page.evaluate(`(() => { const s = document.querySelector('select[aria-label="Day"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(String(day ?? 1))}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    if (schedule !== 'off') await page.evaluate(`(() => { const s = document.querySelector('select[aria-label="Hour"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(String(hour))}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(300);
    await page.click('Save');
    await sleep(1000);
    say(`reports by mail: ${schedule} at ${hour}:00`);
  } finally { await page.close(); }
}

/** The sign-in page as a visitor sees it (not signed in), in one theme. */
export async function signinShot(scheme, shotName) {
  const page = await browser({ scheme, width: 1360, height: 800 });
  try {
    await page.goto('https://192.168.1.220/');
    await page.waitText('Sign in', 20_000);
    await sleep(1200);
    const notice = await page.evaluate('document.querySelector(".source-notice")?.innerText ?? ""');
    const href = await page.evaluate('document.querySelector(".source-notice a")?.href ?? ""');
    say(`${scheme}: "${notice}" -> ${href}`);
    await shot(page, shotName);
  } finally { await page.close(); }
}

/** What identifies the guest from inside: written before the job, compared after the restore. */
function identity(alias) {
  return ssh(alias, `cat /var/tmp/item29-identity 2>/dev/null || echo none; uname -r; dpkg-query -W -f='\${Package} \${Version}\\n' libc6 openssh-server; apt list --upgradable 2>/dev/null | grep -c 'upgradable from'; stat -c 'dpkg status %Y' /var/lib/dpkg/status; test /var/lib/dpkg/status -ot /var/tmp/before-patch; echo "marker check $?"`);
}

/**
 * Item 29.2: a patch job on a guest whose disk cannot be snapshotted. The scenario B check makes
 * the health check fail after any install, so the app must restore its backup over the guest.
 */
async function backupRun(alias, vmid, label) {
  const { checkAdd, checkRemove, preflight: pf, dry, patch } = await import('./lab.mjs');
  const started = Math.floor(Date.now() / 1000);
  const token = `item29-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  ssh(alias, `echo ${token} | sudo tee /var/tmp/item29-identity >/dev/null; sudo touch /var/tmp/before-patch`);
  const before = identity(alias);
  saveText(`${label}-before`, `From inside ${alias} before the job (lab admin):\n${before}`);
  await checkRemove(alias);
  await checkAdd(alias, '0', 'test /var/lib/dpkg/status -ot /var/tmp/before-patch', `${label}-0-check`);
  await pf(alias, `${label}-1-preflight`);
  const d = await dry(alias, `${label}-2-dry-run`);
  if (d.status !== 'succeeded') throw new Error(`dry run ${d.status}: ${d.summary}`);
  const j = await patch(alias, `${label}-3-job`);
  const tasks = JSON.parse(root(`pvesh get /nodes/pve-p1/tasks --vmid ${vmid} --limit 30 --output-format json`))
    .filter((t) => t.starttime >= started).reverse().map((t) => `Proxmox task ${t.type} by ${t.user}: ${t.status}`);
  const backups = root(`ls -l --time-style=+%H:%M:%S /var/lib/lab-backup/dump/ 2>/dev/null | grep -- '-${vmid}-' || true`);
  const type = root(`pct status ${vmid} >/dev/null 2>&1 && echo lxc || echo qemu`);
  const disk = type === 'lxc'
    ? root(`pct listsnapshot ${vmid}`)
    : root(`ls -li --time-style=+%H:%M:%S /var/lib/lab-nosnap/images/${vmid}/ 2>/dev/null || qm listsnapshot ${vmid}`);
  const { waitGuest } = await import('./lab.mjs');
  await waitGuest(alias);
  const after = identity(alias);
  const same = after.split('\n')[0] === token;
  const lines = [`Job ${j.id}: ${j.status}: ${j.summary}`, ...tasks, 'Backups on lab-backup:', backups || '(none)', `${type === 'lxc' ? 'Snapshots of container' : 'Disk or snapshots of VM'} ${vmid}:`, disk,
    `From inside ${alias} after the job:`, after, same ? `The identity written before the job (${token}) is there: the restored guest is the old one.` : 'IDENTITY DIFFERS'];
  saveText(`${label}-checked-from-outside`, lines.join('\n'));
  say(`\n${lines.join('\n')}`);
  await checkRemove(alias);
  ssh(alias, 'sudo rm -f /var/tmp/before-patch');
}

/**
 * The Overview's inventory: *Remove* on every guest marked "Vanished", as the owner would (the
 * button's confirm dialog answered OK), then a shot of the page.
 */
async function forgetVanished(shotName) {
  const page = await browser();
  try {
    await signIn(page);
    await open(page, '/', 'Inventory');
    await sleep(1500);
    await page.evaluate('window.confirm = () => true');
    for (let i = 0; i < 20; i++) {
      const name = await page.evaluate(`(() => {
        const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Remove' && !x.disabled
          && x.parentElement?.textContent.includes('Vanished'));
        if (!b) return null;
        const row = b.parentElement;
        const text = (row?.textContent ?? '?').replace(/\\s+/g, ' ').trim().slice(0, 60);
        b.click();
        return text;
      })()`);
      if (!name) break;
      say(`removed ${name} from the inventory`);
      await sleep(2000);
    }
    const left = await page.evaluate('document.body.innerText.includes("Vanished")');
    if (shotName) await shot(page, shotName);
    if (left) throw new Error('a guest still shows "Vanished"');
  } finally { await page.close(); }
}

const [cmd, ...rest] = process.argv.slice(2);
const commands = {
  'forget-vanished': () => forgetVanished(rest[0]),
  ring: () => ring(...rest),
  member: () => member(rest[0], rest[1], rest[2]),
  'policy-wait': () => policyWait(rest[0], rest[1], Number(rest[2] ?? 30)),
  approve: () => approve(rest[0], rest[1], rest[2]),
  overview: () => overview(rest[0]),
  at: async () => console.log(at(Number(rest[0]))),
  follow: () => follow(rest[0], rest[1]),
  'add-guest': () => addGuest(rest[0], rest[1]),
  setting: () => setting(rest[0], rest[1], rest[2]),
  'docker-target': () => dockerTarget(rest[0], rest[1], rest[2] !== 'no-snapshot'),
  'backup-run': () => backupRun(rest[0], rest[1], rest[2]),
  'rollback-run': () => backupRun(rest[0], rest[1], rest[2]),
  'collect-any': () => collectAny(rest[0]),
  'vuln-confirm': vulnConfirm,
  // vuln-confirm-some <shot> <host>...: only these sources (item 47).
  'vuln-confirm-some': () => vulnConfirmSome(rest.slice(1), rest[0]),
  'vuln-stop': vulnStop,
  'module-off': () => moduleOff(rest.join(' ')),
  'identity-check': async () => { if ((await identityCheck(rest[0], rest.slice(1))).length) process.exitCode = 1; },
  'identity-set': () => identitySet(rest[0], rest[1], rest[2], rest[3]),
  'pages-shot': () => pagesShot(rest[0], rest.slice(1)),
  'llm-set': () => llmSet(rest[0], rest[1], rest[2], rest[3]),
  'report-now': () => reportNow(rest[0]),
  'signin-shot': () => signinShot(rest[0], rest[1]),
  'report-schedule': () => reportSchedule(rest[0], Number(rest[1]), rest[2]),
  'report-last': async () => {
    await apiLogin();
    const o = await get('/api/v1/modules/reports/overview');
    const r = (await get(`/api/v1/modules/reports/reports/${o.reports[0].id}`)).report;
    say(`report ${r.id}: ${r.state}, ${r.attempts} attempt(s), model ${r.model}; ${r.facts.length} facts; problems: ${r.problems.join(' | ') || 'none'}`);
    if (rest[0]) saveText(rest[0], JSON.stringify({ state: r.state, model: r.model, kind: r.kind, attempts: r.attempts, summary: r.summary, sections: r.sections, facts: r.facts.map((f) => `${f.id} ${f.section}: ${f.text} (${f.link})`), problems: r.problems }, null, 2));
  },
  'scan-images': scanImages,
  'modules-on': () => modulesOn(rest.filter((r) => !r.startsWith('shot=')), rest.find((r) => r.startsWith('shot='))?.slice(5)),
  'helper-timing': () => helperTiming(rest[0], Number(rest[1] ?? 3), rest[2] ?? 'P5-helper'),
  'container-update': () => containerUpdate(rest[0], rest[1], rest[2]),
  'app-user': async () => appUser(rest[0]),
  log: async () => process.stdout.write(await logText(rest[0])),
  'first-seen': async () => {
    const t = await targetByName(rest[0]);
    const ups = (await get(`/api/v1/targets/${t.id}/updates`)).updates;
    const dates = ups.map((u) => u.firstSeenAt).sort();
    say(`${rest[0]}: ${ups.length} pending, first seen from ${dates[0]} to ${dates.at(-1)}, ${ups.filter((u) => u.heldAt).length} held`);
  },
};
const run = commands[cmd];
if (!run) {
  console.error(`usage: node scripts/lab-promises.mjs ${Object.keys(commands).join('|')} ...`);
  process.exit(2);
}
run().then(() => process.exit(0), (e) => { console.error(new Date().toISOString().slice(11, 19), 'FAILED:', e.message); process.exit(1); });
