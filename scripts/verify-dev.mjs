// Drives the running dev API (npm run dev) the way the UI does, over HTTP only, to
// verify the real Linux and Docker paths against the dev containers (item 19).
// Never points at anything but 127.0.0.1 and the dev containers.
//
//   node scripts/verify-dev.mjs linux     add the dev Debian target, dry run, real patch job
//   node scripts/verify-dev.mjs docker    add the dev Docker host, one good and one broken update
//   node scripts/verify-dev.mjs stop      a patch job on an unlinked target (stops: no safety net)
//   node scripts/verify-dev.mjs scripts   item 16.2: script jobs on the dev Debian target through schedules
//                                         (success with a secret parameter, a wrong exit code, a timeout)
//   node scripts/verify-dev.mjs software-on, then restart: switch the software module on
//   node scripts/verify-dev.mjs software  item 16.3: install a package, run again, uninstall, a failing install
//   node scripts/verify-dev.mjs software-off, then restart: switch it off again
//
// Env: LIMINAL_URL (default http://127.0.0.1:3400), LIMINAL_USER, LIMINAL_PASSWORD.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const BASE = process.env.LIMINAL_URL ?? 'http://127.0.0.1:3400';
const USER = process.env.LIMINAL_USER ?? 'owner';
const PASSWORD = process.env.LIMINAL_PASSWORD ?? 'a long dev password 123';
const REPO = path.resolve(import.meta.dirname, '..');
const KEYS = path.join(REPO, '.dev', 'test-target', 'authorized_keys');
const DIND = 'liminal-homelab-dev-docker-target-1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19);
const say = (...a) => console.log(stamp(), ...a);

let cookie = '';
async function call(method, p, body) {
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
const get = (p) => call('GET', p);
const post = (p, b = {}) => call('POST', p, b);
const put = (p, b = {}) => call('PUT', p, b);

async function login() {
  await post('/api/v1/auth/login', { username: USER, password: PASSWORD });
  say('signed in as', USER);
}

/** Adds a target with its own new key, installs the key in the dev container, confirms the host key, tests. */
async function addTarget(name, kind, port) {
  const install = (pub) => {
    if (!pub) throw new Error('the generated key has no public half');
    if (!fs.readFileSync(KEYS, 'utf8').includes(pub)) fs.appendFileSync(KEYS, `${pub}\n`);
    say('public key installed in the dev container authorized_keys');
  };
  const existing = (await get('/api/v1/targets')).targets.find((t) => t.name === name);
  if (existing) {
    say(`${name} exists (${existing.id}); testing it again`);
    const cred = (await get('/api/v1/credentials')).credentials.find((c) => c.id === existing.credentialId);
    install(cred?.publicInfo?.publicKey);
    await testWithTrust(existing.id);
    return existing;
  }
  const { target, generatedKey } = await post('/api/v1/targets', { name, kind, address: '127.0.0.1', port, newKey: { username: 'liminal' } });
  say(`added ${kind} target ${name} (${target.id}); key ${generatedKey.publicInfo.fingerprint}`);
  install(generatedKey.publicInfo.publicKey);
  await testWithTrust(target.id);
  return target;
}

async function testWithTrust(id) {
  for (let i = 0; i < 3; i++) {
    const { result } = await post(`/api/v1/targets/${id}/test`);
    if (result.needsTrust) {
      const t = result.needsTrust;
      say(`connection test asks to trust ${t.kind} ${t.host}:${t.port} ${t.fingerprint}${t.changed ? ' (CHANGED)' : ''}`);
      await post('/api/v1/trust', { kind: t.kind, host: t.host, port: t.port, fingerprint: t.fingerprint });
      continue;
    }
    say(`connection test: ${result.ok ? 'ok' : 'FAILED'}: ${result.message}`);
    for (const c of result.checks) say(`   ${c.ok ? 'ok ' : c.warning ? 'warn' : 'FAIL'} ${c.name}: ${c.detail}`);
    if (!result.ok) throw new Error('connection test failed');
    return result;
  }
  throw new Error('trust loop did not settle');
}

const TERMINAL = ['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'];

/** Follows a job to the end, printing each step change and new log lines. */
async function follow(jobId, { timeoutMs = 30 * 60_000 } = {}) {
  const seen = new Map();
  let lastLog = 0;
  const end = Date.now() + timeoutMs;
  for (;;) {
    const d = await get(`/api/v1/jobs/${jobId}${lastLog ? `?afterLogId=${lastLog}` : ''}`);
    for (const s of d.steps) {
      const key = `${s.status}:${s.attempt}`;
      if (seen.get(s.seq) !== key) {
        seen.set(s.seq, key);
        if (s.status !== 'pending') say(`   step ${s.seq + 1} ${s.title}: ${s.status}${s.attempt > 1 ? ` (attempt ${s.attempt})` : ''}${s.error ? ` ERROR ${s.error.split('\n')[0]}` : ''}`);
      }
    }
    for (const l of d.logs) {
      lastLog = Math.max(lastLog, l.id);
      for (const line of l.message.split('\n').slice(0, 6)) say(`      | ${line}`);
    }
    if (TERMINAL.includes(d.job.status)) {
      say(`job ${jobId}: ${d.job.status}: ${d.job.summary}`);
      return d.job;
    }
    if (Date.now() > end) throw new Error('timed out following the job');
    await sleep(2000);
  }
}

async function runJob(body) {
  const { jobs } = await post('/api/v1/jobs', body);
  const j = jobs[0];
  say(`created job ${j.jobId}${j.dryRun ? ' (dry run)' : ''}`);
  return follow(j.jobId);
}

async function linkToFakeGuest(targetId, guestName) {
  const { guests } = await get('/api/v1/inventory/guests');
  const g = guests.find((x) => x.name === guestName);
  if (!g) throw new Error(`no guest named ${guestName}; add the fake:pve target first`);
  await put(`/api/v1/targets/${targetId}/guest`, { guestItemId: g.id });
  say(`linked to guest ${g.name} (vmid ${g.data.vmid}) of the fake Proxmox node: the snapshot is fake, the patch run is real`);
}

async function linux() {
  await login();
  const t = await addTarget('it19-debian', 'linux', 2222);
  await linkToFakeGuest(t.id, 'liminal');
  const c = await post(`/api/v1/targets/${t.id}/collect`);
  say('state collected:', JSON.stringify(c.result));
  const ups = (await get(`/api/v1/targets/${t.id}/updates`)).updates;
  say(`${ups.length} pending update(s): ${ups.map((u) => `${u.name} ${u.newVersion}${u.security ? ' (security)' : ''}`).join(', ')}`);
  const dry = await runJob({ type: 'patch', targetIds: [t.id], dryRun: true });
  if (dry.status !== 'succeeded') throw new Error('dry run did not succeed');
  const real = await runJob({ type: 'patch', targetIds: [t.id], dryRun: false, when: 'now' });
  const after = (await get(`/api/v1/targets/${t.id}/updates`)).updates;
  say(`after the job: ${after.length} pending update(s) left`);
  const sim = execFileSync('docker', ['exec', 'liminal-homelab-dev-linux-target-1', 'sh', '-c', 'apt-get -s dist-upgrade | grep -c ^Inst || true'], { encoding: 'utf8' }).trim();
  say(`apt-get -s dist-upgrade in the container now lists ${sim} package(s)`);
  return real;
}

const dx = (...args) => execFileSync('docker', ['exec', DIND, 'docker', ...args], { encoding: 'utf8' }).trim();

/** Two containers whose tags have moved on in the registry since they were started. */
function setUpContainers() {
  for (const n of ['demo-web', 'demo-web-liminal-old', 'demo-broken', 'demo-broken-liminal-old']) {
    try { dx('rm', '-f', n); } catch { /* not there */ }
  }
  dx('pull', '-q', 'nginx:1.27-alpine');
  dx('tag', 'nginx:1.27-alpine', 'nginx:mainline-alpine');
  dx('run', '-d', '--name', 'demo-web', '-e', 'DEMO=web', '--label', 'role=demo', '--restart', 'unless-stopped', '-p', '8090:80', 'nginx:mainline-alpine');
  // A configuration that only starts on BusyBox 1.36: the 1.37 image breaks it.
  dx('pull', '-q', 'busybox:1.36');
  dx('tag', 'busybox:1.36', 'busybox:1.37');
  dx('run', '-d', '--name', 'demo-broken', '-e', 'DEMO=broken', '--label', 'role=demo', 'busybox:1.37', 'sh', '-c',
    "busybox | head -1 | grep -q 'v1.36' && exec httpd -f -p 8080 || { echo 'this configuration only starts on BusyBox 1.36' >&2; exit 3; }");
  return { web: dx('inspect', '-f', '{{.Image}}', 'demo-web'), broken: dx('inspect', '-f', '{{.Image}}', 'demo-broken') };
}

async function docker() {
  await login();
  const before = setUpContainers();
  say(`containers started: demo-web on ${before.web.slice(7, 19)}, demo-broken on ${before.broken.slice(7, 19)}`);
  const t = await addTarget('it19-dind', 'docker', 2223);
  const d = await post('/api/v1/inventory/discover', { targetId: t.id });
  say('discovery:', JSON.stringify(d.results));
  const c = await post(`/api/v1/targets/${t.id}/collect`);
  say('state collected:', JSON.stringify(c.result));
  const ups = (await get(`/api/v1/targets/${t.id}/updates`)).updates;
  say(`${ups.length} pending update(s): ${ups.map((u) => `${u.subject} ${String(u.newVersion).slice(7, 19)}`).join(', ')}`);

  const dry = await runJob({ type: 'container_update', targetIds: [t.id], containers: ['demo-web'], dryRun: true });
  if (dry.status !== 'succeeded') throw new Error('dry run did not succeed');
  const good = await runJob({ type: 'container_update', targetIds: [t.id], containers: ['demo-web'], dryRun: false });
  const webNow = dx('inspect', '-f', '{{.Image}} {{.State.Status}} {{json .Config.Env}} {{json .Config.Labels}}', 'demo-web');
  say(`demo-web now: ${webNow}`);

  // A second run finds the digest held from the first: release it the way the owner would ("Offer again").
  for (const u of (await get(`/api/v1/targets/${t.id}/updates`)).updates.filter((x) => x.subject === 'demo-broken' && x.heldAt)) {
    await call('DELETE', `/api/v1/pending-updates/${u.id}/hold`);
    say(`released the hold on demo-broken ${String(u.newVersion).slice(7, 19)} ("Offer again")`);
  }
  const brokenCfg = dx('inspect', '-f', '{{json .Config.Env}} {{json .Config.Labels}} {{json .Config.Cmd}}', 'demo-broken');
  const bad = await runJob({ type: 'container_update', targetIds: [t.id], containers: ['demo-broken'], dryRun: false });
  const brokenNow = dx('inspect', '-f', '{{.Image}} {{.State.Status}}', 'demo-broken');
  const brokenCfgNow = dx('inspect', '-f', '{{json .Config.Env}} {{json .Config.Labels}} {{json .Config.Cmd}}', 'demo-broken');
  say(`demo-broken now: ${brokenNow}`);
  say(`configuration kept: ${brokenCfg === brokenCfgNow ? 'yes, identical' : `NO\n  before ${brokenCfg}\n  after  ${brokenCfgNow}`}`);
  say(`previous image back: ${brokenNow.startsWith(before.broken) ? 'yes' : 'NO'}`);
  const held = (await get(`/api/v1/targets/${t.id}/updates`)).updates.filter((u) => u.subject === 'demo-broken');
  say(`demo-broken pending: ${held.map((u) => `${String(u.newVersion).slice(7, 19)} held=${!!u.heldAt}`).join(', ') || 'none'}`);
  const policy = (await get('/api/v1/policy')).subjects.filter((s) => s.name === 'demo-broken' || s.subject === 'demo-broken');
  say(`policy for demo-broken: ${JSON.stringify(policy.map((p) => p.status ?? p))}`);
  return { good, bad };
}

const COMPOSE = [
  'services:',
  '  web:',
  '    image: nginx:mainline-alpine',
  '    restart: unless-stopped',
  '    environment: [DEMO=compose-web]',
  '  broken:',
  '    image: busybox:1.37',
  '    environment: [DEMO=compose-broken]',
  `    command: ["sh", "-c", "busybox | head -1 | grep -q 'v1.36' && exec httpd -f -p 8080 || { echo 'this configuration only starts on BusyBox 1.36' >&2; exit 3; }"]`,
  '',
].join('\n');

/** The same two cases through a compose project (D-083): the owner's containers are mostly compose services. */
async function compose() {
  await login();
  const dxi = (input, ...args) => execFileSync('docker', ['exec', '-i', DIND, ...args], { encoding: 'utf8', input }).trim();
  try { dxi('', 'sh', '-c', 'cd /opt/it19 && docker compose -p it19 down --remove-orphans'); } catch { /* first run */ }
  for (const n of ['it19-web-1-liminal-old', 'it19-broken-1-liminal-old']) {
    try { dx('rm', '-f', n); } catch { /* not there */ }
  }
  dx('pull', '-q', 'nginx:1.27-alpine');
  dx('tag', 'nginx:1.27-alpine', 'nginx:mainline-alpine');
  dx('pull', '-q', 'busybox:1.36');
  dx('tag', 'busybox:1.36', 'busybox:1.37');
  dxi(COMPOSE, 'sh', '-c', 'mkdir -p /opt/it19 && cat > /opt/it19/compose.yaml');
  dxi('', 'sh', '-c', 'cd /opt/it19 && docker compose -p it19 up -d --pull never 2>&1');
  const before = { web: dx('inspect', '-f', '{{.Image}}', 'it19-web-1'), broken: dx('inspect', '-f', '{{.Image}}', 'it19-broken-1') };
  say(`compose project it19 up: web on ${before.web.slice(7, 19)}, broken on ${before.broken.slice(7, 19)}`);
  const t = (await get('/api/v1/targets')).targets.find((x) => x.name === 'it19-dind');
  await post('/api/v1/inventory/discover', { targetId: t.id });
  await post(`/api/v1/targets/${t.id}/collect`);
  const ups = (await get(`/api/v1/targets/${t.id}/updates`)).updates.filter((u) => u.subject.startsWith('it19-'));
  say(`compose updates: ${ups.map((u) => `${u.subject} ${String(u.newVersion).slice(7, 19)}${u.heldAt ? ' (held)' : ''}`).join(', ')}`);
  for (const u of ups.filter((x) => x.heldAt)) await call('DELETE', `/api/v1/pending-updates/${u.id}/hold`);

  await runJob({ type: 'container_update', targetIds: [t.id], containers: ['it19-web-1'], dryRun: true });
  await runJob({ type: 'container_update', targetIds: [t.id], containers: ['it19-web-1'], dryRun: false });
  say(`it19-web-1 now: ${dx('inspect', '-f', '{{.Image}} {{.State.Status}} {{index .Config.Labels "com.docker.compose.project"}}', 'it19-web-1')}`);

  const cfg = (n) => dx('inspect', '-f', '{{json .Config.Env}} {{json .Config.Cmd}} {{index .Config.Labels "com.docker.compose.service"}}', n);
  const brokenCfg = cfg('it19-broken-1');
  await runJob({ type: 'container_update', targetIds: [t.id], containers: ['it19-broken-1'], dryRun: false });
  const now = dx('inspect', '-f', '{{.Image}} {{.State.Status}}', 'it19-broken-1');
  say(`it19-broken-1 now: ${now}`);
  say(`previous image back: ${now.startsWith(before.broken) ? 'yes' : 'NO'}; configuration kept: ${cfg('it19-broken-1') === brokenCfg ? 'yes, identical' : 'NO'}`);
  const held = (await get(`/api/v1/targets/${t.id}/updates`)).updates.filter((u) => u.subject === 'it19-broken-1');
  say(`it19-broken-1 pending: ${held.map((u) => `${String(u.newVersion).slice(7, 19)} held=${!!u.heldAt}`).join(', ') || 'none'}`);
}

/** A patch job on a real target that is not linked to a Proxmox guest: stops, no safety net. */
async function stopNoSafetyNet() {
  await login();
  const t = (await get('/api/v1/targets')).targets.find((x) => x.name === 'debian-dev');
  if (!t) throw new Error('no debian-dev target');
  return runJob({ type: 'patch', targetIds: [t.id], dryRun: false, when: 'now' });
}

/** Every mail the owner can get, triggered through the API where the API can trigger it. */
async function mail() {
  await login();
  const test = await post('/api/v1/settings/mail/test');
  say('test mail:', test.response);

  // Optional failure mail: on for one job, then back to the owner's setting.
  const notify = (await get('/api/v1/settings/notify')).notify;
  const { unreachableHours, weeklyDay, weeklyHour, immediateJobFailures } = notify;
  await put('/api/v1/settings/notify', { unreachableHours, weeklyDay, weeklyHour, immediateJobFailures: true });
  const dind = (await get('/api/v1/targets')).targets.find((x) => x.name === 'it19-dind');
  await runJob({ type: 'container_update', targetIds: [dind.id], containers: ['not-there'], dryRun: false });
  say('waiting for the notifier (runs every minute)');
  await sleep(70_000);
  await put('/api/v1/settings/notify', { unreachableHours, weeklyDay, weeklyHour, immediateJobFailures });

  // Approval: a ring in approve mode whose window is open now, on a fake target that had a real job before.
  const now = new Date();
  const start = `${String(now.getHours()).padStart(2, '0')}:00`;
  const { ring } = await post('/api/v1/rings', { name: 'it19 approve', delayDays: 0, deadlineDays: 3, mode: 'approve', window: { days: [], start, durationMinutes: 180 } });
  const docker01 = (await get('/api/v1/targets')).targets.find((x) => x.name === 'docker01');
  const oldRing = docker01.ringId;
  await put(`/api/v1/targets/${docker01.id}/ring`, { ringId: ring.id });
  say('docker01 moved to an approve-mode ring with an open window; waiting for the planner (every 5 minutes)');
  let job = null;
  for (let i = 0; i < 80 && !job; i++) {
    await sleep(5000);
    job = (await get(`/api/v1/jobs?status=active&targetId=${docker01.id}`)).jobs.find((j) => j.status === 'awaiting_approval');
  }
  if (!job) say('no approval job appeared');
  else {
    say(`planner created ${job.id}: ${job.status}; waiting for the notifier`);
    await sleep(70_000);
    await post(`/api/v1/jobs/${job.id}/cancel`);
    say('approval job cancelled');
  }
  await put(`/api/v1/targets/${docker01.id}/ring`, { ringId: oldRing });
  await call('DELETE', `/api/v1/rings/${ring.id}`);
  say('docker01 back in its ring; the temporary ring is deleted');

  const weekly = await post('/api/v1/notify/weekly-send');
  say('weekly mail sent now:', weekly.response, 'fine:', weekly.fine);
}

/**
 * The log analysis module against the owner's LAN Ollama, read-only inference with a
 * model already there (never pulls). `logs-on` switches the module on (restart the
 * API after it); `logs` configures it and runs one machine now.
 */
const OLLAMA = process.env.LIMINAL_OLLAMA; // the Ollama server to use, for example http://ollama.lan:11434
const OLLAMA_MODEL = process.env.LIMINAL_OLLAMA_MODEL ?? 'qwen2.5:14b';
async function logsOn() {
  await login();
  const r = await put('/api/v1/modules/log-analysis/enabled', { enabled: true });
  say('log analysis switched on; restart needed:', r.restartNeeded);
}
async function logsOff() {
  await login();
  const r = await put('/api/v1/modules/log-analysis/enabled', { enabled: false });
  say('log analysis switched off; restart needed:', r.restartNeeded);
}
async function logs() {
  await login();
  if (!OLLAMA) throw new Error('set LIMINAL_OLLAMA to the Ollama server (http://<server>:11434)');
  const tags = await (await fetch(`${OLLAMA}/api/tags`)).json();
  if (!tags.models.some((m) => m.name === OLLAMA_MODEL)) throw new Error(`${OLLAMA_MODEL} is not on ${OLLAMA}; never pulled from here`);
  await put('/api/v1/modules/log-analysis/endpoints/llm', { url: OLLAMA, secret: null });
  const M = '/api/v1/modules/log-analysis';
  const cur = (await get(`${M}/overview`)).settings;
  await put(`${M}/settings`, { ...cur, backend: { ...cur.backend, kind: 'ollama', model: OLLAMA_MODEL }, mailHighSeverity: true });
  const test = await post(`${M}/test-backend`);
  say('backend test:', JSON.stringify(test).slice(0, 200));
  const targets = (await get('/api/v1/targets')).targets;
  for (const name of process.argv.slice(3).length ? process.argv.slice(3) : ['docker01']) {
    const t = targets.find((x) => x.name === name);
    await put(`${M}/targets/${t.id}`, { enabled: true });
    const run = await post(`${M}/run/${t.id}`);
    say(`${name}: day ${run.day}, ${run.patterns} pattern(s); analysis: ${JSON.stringify(run.analysis)?.slice(0, 600)}`);
  }
}

/**
 * Scenario B of docs/first-real-test.md on the dev Debian target: the marker check
 * passes before the update and fails after it, so the job rolls back. The dev
 * target's snapshot is fake, so the check after the rollback fails here too: the
 * container is not really put back (expected; a real snapshot would put it back).
 */
async function scenarioB() {
  await login();
  const t = (await get('/api/v1/targets')).targets.find((x) => x.name === 'it19-debian');
  const sh = (cmd) => execFileSync('docker', ['exec', '-u', 'liminal', 'liminal-homelab-dev-linux-target-1', 'sh', '-c', cmd], { encoding: 'utf8' }).trim();
  sh('sudo touch /var/tmp/before-patch');
  say(`marker made; the check now exits ${sh('test /var/lib/dpkg/status -ot /var/tmp/before-patch; echo $?')} (0 expected)`);
  const { check } = await post(`/api/v1/targets/${t.id}/health-checks`, { kind: 'command', config: { command: 'test /var/lib/dpkg/status -ot /var/tmp/before-patch', expectExit: 0 } });
  try {
    await post(`/api/v1/targets/${t.id}/collect`);
    const job = await runJob({ type: 'patch', targetIds: [t.id], dryRun: false, when: 'now' });
    say(`after the job the check exits ${sh('test /var/lib/dpkg/status -ot /var/tmp/before-patch; echo $?')} (1: a package was installed)`);
    return job;
  } finally {
    await call('DELETE', `/api/v1/health-checks/${check.id}`);
    sh('sudo rm -f /var/tmp/before-patch');
  }
}

/** Confirms a changed host key and tests again, for targets named on the command line (after a container was recreated). */
async function trust() {
  await login();
  const all = (await get('/api/v1/targets')).targets;
  for (const name of process.argv.slice(3)) {
    const t = all.find((x) => x.name === name);
    if (!t) throw new Error(`no target named ${name}`);
    await testWithTrust(t.id);
  }
}

/** Runs the read-only preflight and prints its lines (item 20). */
async function preflight() {
  await login();
  const all = (await get('/api/v1/targets')).targets;
  for (const name of process.argv.slice(3)) {
    const t = all.find((x) => x.name === name);
    const { result } = await post(`/api/v1/targets/${t.id}/preflight`);
    say(`${name}: ${result.summary}`);
    for (const c of result.checks) say(`   ${c.ok ? 'ok  ' : c.warning ? 'warn' : 'FAIL'} ${c.name}: ${c.detail}${!c.ok && c.fix ? `\n        change: ${c.fix}` : ''}`);
  }
}

/** Runs discovery on the named targets (Proxmox or Docker) now, which also links guests to targets. */
async function discover() {
  await login();
  const all = (await get('/api/v1/targets')).targets;
  for (const name of process.argv.slice(3)) {
    const t = all.find((x) => x.name === name);
    const r = await post('/api/v1/inventory/discover', { targetId: t.id });
    say(`${name}: ${JSON.stringify(r.results)}`);
  }
}

/** Releases every held version on the named targets ("Offer again"). */
async function release() {
  await login();
  const all = (await get('/api/v1/targets')).targets;
  for (const name of process.argv.slice(3)) {
    const t = all.find((x) => x.name === name);
    await post(`/api/v1/targets/${t.id}/collect`);
    const held = (await get(`/api/v1/targets/${t.id}/updates`)).updates.filter((u) => u.heldAt);
    for (const u of held) await call('DELETE', `/api/v1/pending-updates/${u.id}/hold`);
    say(`${name}: released ${held.length} hold(s)`);
  }
}

/** Starts a patch job on a target and prints only its id (`start <target> [dry]`), for screenshots mid-run. */
async function start() {
  await login();
  const t = (await get('/api/v1/targets')).targets.find((x) => x.name === process.argv[3]);
  if (!t) throw new Error(`no target named ${process.argv[3]}`);
  await post(`/api/v1/targets/${t.id}/collect`);
  const { jobs } = await post('/api/v1/jobs', { type: 'patch', targetIds: [t.id], dryRun: process.argv[4] === 'dry', when: 'now' });
  console.log(jobs[0].jobId);
}

/** Prints a job's text export (what "Copy log as text" copies). */
async function jobText() {
  await login();
  const res = await fetch(`${BASE}/api/v1/jobs/${process.argv[3]}/log.txt`, { headers: { cookie } });
  process.stdout.write(await res.text());
}

// ---------------------------------------------------------------------------
// Item 16: schedules, scripts and software installs, through the API as the UI does it.
// ---------------------------------------------------------------------------
const SECRET = `it16-${Math.random().toString(36).slice(2, 10)}-secret`;

/** The dev Debian target, linked to a fake Proxmox guest so the safety chain has a (fake) snapshot. */
async function debianTarget() {
  const t = (await get('/api/v1/targets')).targets.find((x) => x.name === 'it19-debian');
  if (!t) throw new Error('run "node scripts/verify-dev.mjs linux" first: it adds it19-debian');
  await testWithTrust(t.id);
  if (!t.guestItemId) await linkToFakeGuest(t.id, 'liminal');
  return t;
}

/** Saves a schedule with exactly the machines the preview shows, as the form does; returns it and its dry-run job. */
async function saveSchedule(body) {
  const p = await post('/api/v1/schedules/preview', { what: body.what, targeting: body.targeting, timing: body.timing });
  say(`preview: ${p.work.label}; machines: ${p.resolution.included.map((t) => t.name).join(', ')}; ${p.work.summary}`);
  const { schedule } = await post('/api/v1/schedules', { ...body, confirmedTargetIds: p.resolution.included.map((t) => t.id) });
  say(`saved schedule ${schedule.name} (${schedule.id}): ${schedule.lastRun?.summary ?? ''}`);
  const dry = schedule.lastRun?.targets.find((t) => t.jobId)?.jobId;
  return { schedule, dry };
}

async function runNow(scheduleId) {
  const r = await post(`/api/v1/schedules/${scheduleId}/run`);
  say(`run now: ${r.run.summary}`);
  return r.jobs[0];
}

/** Every place a secret could leak, read through the API and mailpit. */
async function assertNoSecret(jobId, since) {
  const places = {
    'job API': JSON.stringify(await get(`/api/v1/jobs/${jobId}`)),
    'text export': await (await fetch(`${BASE}/api/v1/jobs/${jobId}/log.txt`, { headers: { cookie } })).text(),
    'schedules API': JSON.stringify(await get('/api/v1/schedules')),
    'events API': JSON.stringify(await get('/api/v1/events')),
    'audit log': JSON.stringify(await get('/api/v1/audit?limit=200')),
  };
  try {
    places.mailpit = execFileSync(process.execPath, [path.join(REPO, 'scripts', 'read-mailpit.mjs'), since], { encoding: 'utf8' });
  } catch {
    places.mailpit = '';
  }
  for (const [where, text] of Object.entries(places)) {
    if (text.includes(SECRET)) throw new Error(`the secret appears in the ${where}`);
  }
  say(`the secret appears nowhere: ${Object.keys(places).join(', ')}`);
}

async function scripts() {
  await login();
  const since = new Date().toISOString();
  const t = await debianTarget();
  const tag = Date.now().toString(36);
  const make = async (name, body, extra = {}) => {
    const r = await post('/api/v1/scripts', { name: `${name}-${tag}`, language: 'sh', body, ...extra });
    say(`script ${name}-${tag} v${r.version} (${r.id})`);
    return r.id;
  };
  const hello = await make('it16-hello', '#!/bin/sh\necho "greeting: $GREETING"\necho "running as uid $(id -u) on $(hostname)"\necho "token in the output: $API_TOKEN"\necho "token length ${#API_TOKEN}"\n', {
    params: [{ name: 'GREETING', description: 'what to say', default: 'hello' }, { name: 'API_TOKEN', description: 'a secret', secret: true, required: true }],
  });
  const exit3 = await make('it16-exit3', 'echo "about to exit 3"\nexit 3\n');
  const slow = await make('it16-slow', 'echo "sleeping past the limit"\nsleep 120\n', { timeoutSeconds: 15 });

  const results = [];
  for (const [label, id, expect] of [['success with a secret', hello, 'succeeded'], ['wrong exit code', exit3, 'rolled_back'], ['timeout', slow, 'rolled_back']]) {
    say(`--- ${label}`);
    const { schedule, dry } = await saveSchedule({
      name: `${label}-${tag}`, what: { kind: 'script', itemId: id, version: 1, op: 'run', ...(id === hello ? { params: { GREETING: 'hello from the API' } } : {}) },
      targeting: { kind: 'targets', ids: [t.id] }, timing: { kind: 'manual' }, ...(id === hello ? { secrets: { API_TOKEN: SECRET } } : {}),
    });
    const dj = await follow(dry);
    if (dj.status !== 'succeeded') throw new Error(`the dry run ended ${dj.status}`);
    const job = await runNow(schedule.id);
    const done = await follow(job.id, { timeoutMs: 10 * 60_000 });
    results.push(`${label}: ${done.status}: ${done.summary}`);
    if (done.status !== expect) throw new Error(`${label}: expected ${expect}, got ${done.status}`);
    if (id === hello) await assertNoSecret(job.id, since);
  }
  say('results:');
  for (const r of results) say(`   ${r}`);
}

/** Item 16.3: the software module on the dev Debian target. Switch it on first ("software-on", then restart). */
async function software() {
  await login();
  const t = await debianTarget();
  const tag = Date.now().toString(36);
  const pkg = async (name, packageName) => {
    const r = await post('/api/v1/modules/software/packages', { name: `${name}-${tag}`, source: 'system', spec: { packageName } });
    say(`package ${r.package.name} v${r.version} (${r.package.id})`);
    return r.package.id;
  };
  const schedule = async (label, id, op) => saveSchedule({
    name: `${label}-${tag}`, what: { kind: 'software.package', itemId: id, version: 1, op }, targeting: { kind: 'targets', ids: [t.id] }, timing: { kind: 'manual' },
  });
  const results = [];
  const step = async (label, s, expect, match) => {
    say(`--- ${label}`);
    const job = await runNow(s.id);
    const done = await follow(job.id, { timeoutMs: 15 * 60_000 });
    results.push(`${label}: ${done.status}: ${done.summary}`);
    if (done.status !== expect || (match && !match.test(done.summary ?? ''))) throw new Error(`${label}: expected ${expect}${match ? ` matching ${match}` : ''}, got ${done.status}: ${done.summary}`);
    return done;
  };
  const dryOf = async ({ schedule: s, dry }) => {
    const dj = await follow(dry);
    if (dj.status !== 'succeeded') throw new Error(`the dry run ended ${dj.status}: ${dj.summary}`);
    return s;
  };

  const tree = await pkg('tree', 'tree');
  const install = await dryOf(await schedule('install tree', tree, 'install'));
  await step('install a small package', install, 'succeeded', /^Installed tree in \d+ s; healthy$/);
  await step('run it again', install, 'succeeded', /^Already installed: tree .* is installed; nothing to do$/);
  const remove = await dryOf(await schedule('remove tree', tree, 'uninstall'));
  await step('uninstall', remove, 'succeeded', /^Removed tree in \d+ s; healthy$/);
  await step('uninstall again', remove, 'succeeded', /^Not installed: tree is not installed; nothing to remove$/);
  const missing = await pkg('missing', `liminal-no-such-package-${tag}`);
  const failing = await dryOf(await schedule('install a package that does not exist', missing, 'install'));
  await step('an install that fails', failing, 'rolled_back', /^Rolled back after apt-get exited with 100 while installing/);
  say('results:');
  for (const r of results) say(`   ${r}`);
}

async function softwareSwitch(enabled) {
  await login();
  const r = await put('/api/v1/modules/software/enabled', { enabled });
  say(`software installation switched ${enabled ? 'on' : 'off'}; restart needed:`, r.restartNeeded);
}

const cmd = process.argv[2];
const run = {
  linux, docker, compose, stop: stopNoSafetyNet, mail, log: jobText, 'logs-on': logsOn, 'logs-off': logsOff, logs, trust, preflight, 'scenario-b': scenarioB, start, discover, release, scripts,
  software, 'software-on': () => softwareSwitch(true), 'software-off': () => softwareSwitch(false),
}[cmd];
if (!run) {
  console.error('usage: node scripts/verify-dev.mjs linux|docker|stop|mail|scripts|software-on|software|software-off|log <job id>');
  process.exit(2);
}
run().catch((e) => {
  console.error(stamp(), 'FAILED:', e.message);
  process.exit(1);
});
