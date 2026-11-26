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
import { browser, signIn, open, shot, say, sleep, get, apiLogin, targetByName, waitJob, job, saveText, logText } from './lab.mjs';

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

const [cmd, ...rest] = process.argv.slice(2);
const commands = {
  ring: () => ring(...rest),
  member: () => member(rest[0], rest[1], rest[2]),
  'policy-wait': () => policyWait(rest[0], rest[1], Number(rest[2] ?? 30)),
  approve: () => approve(rest[0], rest[1], rest[2]),
  overview: () => overview(rest[0]),
  at: async () => console.log(at(Number(rest[0]))),
  follow: () => follow(rest[0], rest[1]),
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
