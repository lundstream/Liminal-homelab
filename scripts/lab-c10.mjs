// Item 67 (docs/brief-continuation-10.md): two real runs on the lab besides the release gate. The owner's actions are
// clicks in headless Edge on lab-app (scripts/lab.mjs, scripts/lab-promises.mjs); the job is followed through the API;
// root on the lab host and the lab admin on lab-linux only prepare and check from outside.
//
//   node scripts/lab-c10.mjs snapfail <shot>   lab-linux's VM locked in Proxmox (qm set 9002 --lock backup), then
//       Patch now: taking the snapshot fails, and the job must end before anything changes. Checked from outside: no
//       new snapshot, the same packages and the same number pending. The lock goes afterwards, whatever happened.
//   node scripts/lab-c10.mjs window <shot>     a job approved for a window that closes before its first change: a
//       ring in approve mode with lab-linux in it, the planner's job, the window moved so it ends within two minutes,
//       Approve for next window. The app's container is frozen (docker pause) the moment its runner claims the job and
//       thawed after the window closed, so the job's next step comes after the window: it must end cancelled with
//       nothing changed. Afterwards lab-linux leaves the ring.
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { apiLogin as login0, call as call0, collect, get as get0, patch, releaseAll, root, saveText, say, sleep, ssh, targetByName, updates, waitJob } from './lab.mjs';

// The app closes an idle keep-alive connection; a request that meets a closed one fails at once ("fetch failed", found
// on the lab after waiting for the planner). It is sent once more on a new connection.
const again = async (fn) => { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= 2 || !/fetch failed/.test(String(e?.message))) throw e; await sleep(1000); } } };
const apiLogin = () => again(() => login0());
const get = (p) => again(() => get0(p));
const call = (m, p, b) => again(() => call0(m, p, b));

const REPO = path.resolve(import.meta.dirname, '..');
const RING = 'Lab c10 window';
const promises = (...args) => {
  const out = execFileSync('node', ['scripts/lab-promises.mjs', ...args], { cwd: REPO, encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  process.stdout.write(out);
  return out;
};

/** What lab-linux is, seen from outside: its snapshots (as root), its packages and pending count (as the lab admin). */
function outside() {
  const snaps = root('qm listsnapshot 9002').split('\n').map((l) => l.match(/->\s*(\S+)/)?.[1]).filter((n) => n && n !== 'current').sort();
  const pending = Number(ssh('lab-linux', "apt list --upgradable 2>/dev/null | grep -c 'upgradable from' || true").trim());
  const packages = ssh('lab-linux', "uname -r; dpkg-query -W -f='${Package} ${Version}\\n' libc6 openssh-server systemd").trim();
  return { snaps, pending, packages };
}

async function ready() {
  await apiLogin();
  await collect('lab-linux');
  if ((await updates('lab-linux')).some((u) => u.heldAt)) await releaseAll('lab-linux');
  const ups = await updates('lab-linux');
  say(`lab-linux: ${ups.length} pending in the app, ${ups.filter((u) => u.heldAt).length} held`);
  if (!ups.length) throw new Error('lab-linux has nothing pending: nothing would be tried');
}

const steps = async (id) => Object.fromEntries((await get(`/api/v1/jobs/${id}`)).steps.map((s) => [s.key, s.status]));

function verdict(shotName, lines, ok) {
  lines.push(ok ? 'PASSED' : 'FAILED');
  saveText(`${shotName}-outside`, lines.join('\n'));
  say(`\n${lines.join('\n')}`);
  if (!ok) throw new Error(`${shotName} failed`);
}

async function snapfail(shotName) {
  if (!shotName) throw new Error('usage: snapfail <shot>');
  await ready();
  const before = outside();
  root('qm set 9002 --lock backup');
  say('lab-linux (VM 9002) locked in Proxmox: a snapshot of it is refused now');
  let job;
  try {
    job = await patch('lab-linux', shotName);
  } finally {
    root('qm unlock 9002');
    say('the lock removed (qm unlock 9002)');
  }
  const after = outside();
  const st = await steps(job.id);
  const lines = [
    `Item 67, a patch whose snapshot fails, ${new Date().toISOString()}`,
    `Job ${job.id}: ${job.status}: ${job.summary}`,
    `Steps: ${Object.entries(st).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `lab-linux before: ${before.pending} upgradable; snapshots ${before.snaps.join(', ')}`,
    `lab-linux after:  ${after.pending} upgradable; snapshots ${after.snaps.join(', ')}`,
    `packages the same: ${before.packages === after.packages}`,
  ];
  const ok = ['failed', 'stopped'].includes(job.status) && st.safety_net === 'failed' && st.apply === 'skipped'
    && after.pending === before.pending && before.packages === after.packages && after.snaps.join() === before.snaps.join();
  verdict(shotName, lines, ok);
}

async function windowRun(shotName, existing) {
  if (!shotName) throw new Error('usage: window <shot> [the id of a job of the planner that already waits for approval]');
  await ready();
  const t = await targetByName('lab-linux');
  const before = outside();
  let jobId = existing;
  if (!jobId) {
    // A ring in approve mode whose window is open now, lab-linux in it: the planner makes a job that waits for approval.
    const since = new Date(Date.now() - 1000).toISOString();
    promises('ring', RING, 'approve', '0', '30', promises('at', '-1').trim().split(/\s+/).pop(), '0.25');
    promises('member', 'lab-linux', RING);
    const pw = promises('policy-wait', 'lab-linux', since, '12');
    jobId = pw.match(/made job ([0-9a-f-]{36})/)?.[1];
  }
  if (!jobId) throw new Error('no job id from policy-wait');
  const waiting = (await get(`/api/v1/jobs/${jobId}`)).job;
  if (waiting.status !== 'awaiting_approval') throw new Error(`the planner's job is ${waiting.status}, not waiting for approval`);
  // The window now ends one to two minutes from now (it started 13 minutes ago and lasts 15).
  promises('ring', RING, 'approve', '0', '30', promises('at', '-13').trim().split(/\s+/).pop(), '0.25');
  // A watcher on lab-app freezes the app's container the moment the runner claims the job.
  const watch = spawn('ssh', ['-F', path.join(REPO, '.dev', 'lab', 'ssh_config'), '-o', 'BatchMode=yes', 'lab-app',
    `cd /opt/liminal-homelab && for i in $(seq 1 600); do s=$(sudo docker compose exec -T db psql -U liminal -d liminal -tA -c "SELECT status FROM jobs WHERE id = '${jobId}'"); if [ "$s" = running ]; then sudo docker pause liminal-homelab-app-1 >/dev/null && echo "paused at $(date -u +%H:%M:%S) with the job $s" && exit 0; fi; sleep 0.1; done; echo "never claimed"; exit 1`], { stdio: ['ignore', 'pipe', 'inherit'] });
  let watched = '';
  watch.stdout.on('data', (d) => { watched += String(d); });
  const watchedEnd = new Promise((r) => watch.on('exit', (code) => r(code)));
  await sleep(2000);
  // The owner's "Approve for next window", through the API (a page waiting for its answer could be frozen with the app).
  await apiLogin();
  await call('POST', `/api/v1/jobs/${jobId}/approve`, { runNow: false });
  say(`job ${jobId} approved for the next window`);
  const code = await watchedEnd;
  say(`watcher: ${watched.trim()} (exit ${code})`);
  if (code !== 0) throw new Error('the watcher never saw the job claimed');
  // The API is frozen with the app: the window's end comes from the database.
  const epoch = Number(ssh('lab-app', `cd /opt/liminal-homelab && sudo docker compose exec -T db psql -U liminal -d liminal -tA -c "SELECT extract(epoch FROM not_after)::bigint FROM jobs WHERE id = '${jobId}'"`).trim());
  const notAfter = new Date(epoch * 1000).toISOString();
  const wait = epoch * 1000 - Date.now() + 15_000;
  say(`the window closes at ${notAfter}; the app stays frozen for ${Math.round(wait / 1000)} s more`);
  if (wait > 0) await sleep(wait);
  ssh('lab-app', 'sudo docker unpause liminal-homelab-app-1');
  say('the app thawed, after its window closed');
  await sleep(5000);
  await apiLogin();
  const end = await again(() => waitJob(jobId, { timeoutMs: 10 * 60_000 }));
  const st = await steps(jobId);
  promises('member', 'lab-linux', 'none');
  const after = outside();
  const log = (await get(`/api/v1/jobs/${jobId}`)).logs.map((l) => `${l.ts} ${l.level} ${l.message}`).join('\n');
  saveText(`${shotName}-log`, log);
  const lines = [
    `Item 67, a job approved for a window that closes before its first change, ${new Date().toISOString()}`,
    `Job ${jobId} on ${t.name}: ${end.status}: ${end.summary}`,
    `Window end (not_after): ${notAfter}; the app frozen at the claim: ${watched.trim()}`,
    `Steps: ${Object.entries(st).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `lab-linux before: ${before.pending} upgradable; snapshots ${before.snaps.join(', ')}`,
    `lab-linux after:  ${after.pending} upgradable; snapshots ${after.snaps.join(', ')}`,
    `packages the same: ${before.packages === after.packages}`,
  ];
  const ok = end.status === 'cancelled' && /before anything was changed/.test(end.summary ?? '') && st.apply !== 'succeeded' && st.apply !== 'running'
    && st.safety_net !== 'succeeded' && after.pending === before.pending && before.packages === after.packages && after.snaps.join() === before.snaps.join();
  verdict(shotName, lines, ok);
}

const [cmd, ...rest] = process.argv.slice(2);
const commands = { snapfail: () => snapfail(rest[0]), window: () => windowRun(rest[0], rest[1]) };
const run = commands[cmd];
if (!run) {
  console.error(`usage: node scripts/lab-c10.mjs ${Object.keys(commands).join('|')} <shot>`);
  process.exit(2);
}
run().then(() => process.exit(0), (e) => {
  // Never leave the app frozen.
  try { ssh('lab-app', 'sudo docker unpause liminal-homelab-app-1 2>/dev/null || true'); } catch { /* not paused */ }
  console.error(new Date().toISOString().slice(11, 19), 'FAILED:', e.message);
  process.exit(1);
});
