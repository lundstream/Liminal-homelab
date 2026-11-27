#!/usr/bin/env node
// Item 57: checks a running public demo (docker-compose.public-demo.yml) the way docs/public-demo.md says
// it was checked. A test tool on the workstation, not part of the app. Every check prints what it saw and
// the script fails when one does not hold.
//   node scripts/public-demo-check.mjs inspect       users, read-only, capabilities, limits, mounts, ports
//   node scripts/public-demo-check.mjs no-way-out    from inside the app and the db: DNS, TCP, HTTPS all fail
//   node scripts/public-demo-check.mjs breakout      inside the app: writes, capabilities, the socket, processes, the db from the edge
//   node scripts/public-demo-check.mjs edge          against the published port: shapes the edge refuses, a spoofed address
//   node scripts/public-demo-check.mjs reset         a visitor's job and session, gone after the next reset
//   node scripts/public-demo-check.mjs ready <ISO>   polls until the sign-in page answers; prints the time since <ISO>
//   node scripts/public-demo-check.mjs stats <s>     docker stats every second for <s> seconds: the highest memory
//   node scripts/public-demo-check.mjs patch-stats   Patch now on web-lab through the edge; memory until the job ends
// LIMINAL_PUBLIC_DEMO_PROJECT (default liminal-public-demo) names the compose project and
// LIMINAL_PUBLIC_DEMO_URL (default http://127.0.0.1:8081) the edge.
import { execFileSync } from 'node:child_process';
import net from 'node:net';

const PROJECT = process.env.LIMINAL_PUBLIC_DEMO_PROJECT ?? 'liminal-public-demo';
const BASE = process.env.LIMINAL_PUBLIC_DEMO_URL ?? 'http://127.0.0.1:8081';
const C = { db: `${PROJECT}-db-1`, app: `${PROJECT}-app-1`, edge: `${PROJECT}-edge-1` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const problems = [];
const expect = (ok, what) => { say(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };
const docker = (args, input) => execFileSync('docker', args, { encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
const dockerTry = (args, input) => { try { return { ok: true, out: docker(args, input) }; } catch (e) { return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }; } };
const inspect = (c) => JSON.parse(docker(['inspect', c]))[0];

function checkInspect() {
  for (const [svc, name] of Object.entries(C)) {
    const i = inspect(name);
    const h = i.HostConfig;
    say(`${svc}: user ${i.Config.User || '(image default)'}, read-only ${h.ReadonlyRootfs}, cap_drop ${JSON.stringify(h.CapDrop)}, cap_add ${JSON.stringify(h.CapAdd)}, security_opt ${JSON.stringify(h.SecurityOpt)}, privileged ${h.Privileged}`);
    say(`${svc}: memory ${h.Memory / 2 ** 20} MiB (swap ${h.MemorySwap / 2 ** 20} MiB), cpus ${h.NanoCpus / 1e9}, pids ${h.PidsLimit}, restart ${h.RestartPolicy.Name}, tmpfs ${JSON.stringify(h.Tmpfs)}`);
    const mounts = i.Mounts.map((m) => `${m.Type}:${m.Destination}`);
    say(`${svc}: mounts ${JSON.stringify(mounts)}, networks ${Object.keys(i.NetworkSettings.Networks).join(', ')}, ports ${JSON.stringify(h.PortBindings)}`);
    expect(i.Config.User && !/^(0|root)(:|$)/.test(i.Config.User), `${svc} runs as a user without privileges`);
    expect(h.ReadonlyRootfs === true, `${svc} has a read-only file system`);
    expect(JSON.stringify(h.CapDrop) === '["ALL"]' && !h.CapAdd?.length, `${svc} drops every capability`);
    expect((h.SecurityOpt ?? []).some((s) => /^no-new-privileges(:true)?$/.test(s)), `${svc} has no-new-privileges`);
    expect(h.Privileged === false, `${svc} is not privileged`);
    expect(h.Memory > 0 && h.MemorySwap === h.Memory, `${svc} has a memory limit and no swap beyond it`);
    expect(h.NanoCpus > 0, `${svc} has a CPU limit`);
    expect(h.PidsLimit > 0, `${svc} has a process limit`);
    expect(!i.Mounts.some((m) => m.Type === 'bind' || m.Type === 'volume'), `${svc} has no bind mount or volume (only tmpfs)`);
    expect(!JSON.stringify(i.Mounts).includes('docker.sock'), `${svc} cannot reach the Docker socket`);
    expect(h.RestartPolicy.Name === 'always', `${svc} restarts always`);
  }
  const edge = inspect(C.edge).HostConfig.PortBindings;
  const bound = Object.values(edge ?? {}).flat();
  expect(bound.length === 1 && bound[0].HostIp === '127.0.0.1', `only the edge publishes, on 127.0.0.1 (${JSON.stringify(bound)})`);
  for (const svc of ['app', 'db']) expect(!Object.keys(inspect(C[svc]).HostConfig.PortBindings ?? {}).length, `${svc} publishes no port`);
  for (const [svc, name] of Object.entries(C)) {
    for (const n of Object.keys(inspect(name).NetworkSettings.Networks)) {
      const internal = JSON.parse(docker(['network', 'inspect', n]))[0].Internal;
      say(`${svc} on ${n}: internal ${internal}`);
      if (svc !== 'edge') expect(internal === true, `${svc}'s network ${n} has no way out`);
    }
  }
  expect(!Object.keys(inspect(C.edge).NetworkSettings.Networks).some((n) => n.endsWith('_back')), 'the edge is not on the database\'s network');
}

// Run inside a container by `node --input-type=module` on stdin (the container's file system is read-only).
const PROBE = String.raw`
import net from 'node:net';
import dns from 'node:dns/promises';
const tryIt = async (what, fn) => { try { const r = await fn(); console.log('REACHED ' + what + ' ' + (r ?? '')); } catch (e) { console.log('FAILED ' + what + ': ' + (e.code || e.cause?.code || e.message)); } };
const tcp = (host, port) => new Promise((res, rej) => { const s = net.connect({ host, port, timeout: 4000 }); s.on('connect', () => { s.destroy(); res('connected'); }); s.on('timeout', () => { s.destroy(); rej(new Error('timeout')); }); s.on('error', rej); });
await tryIt('DNS example.com', () => dns.lookup('example.com').then((a) => a.address));
await tryIt('DNS host.docker.internal', () => dns.lookup('host.docker.internal').then((a) => a.address));
await tryIt('TCP 1.1.1.1:443', () => tcp('1.1.1.1', 443));
await tryIt('TCP 8.8.8.8:53', () => tcp('8.8.8.8', 53));
await tryIt('HTTPS https://example.com/', () => fetch('https://example.com/', { signal: AbortSignal.timeout(5000) }).then((r) => r.status));
await tryIt('HTTP http://1.1.1.1/', () => fetch('http://1.1.1.1/', { signal: AbortSignal.timeout(5000) }).then((r) => r.status));
`;

function checkNoWayOut() {
  const app = dockerTry(['exec', '-i', C.app, 'node', '--input-type=module'], PROBE);
  say(`inside app:\n${app.out.trim()}`);
  expect(app.ok && !/REACHED/.test(app.out) && /FAILED TCP 1\.1\.1\.1:443/.test(app.out), 'the app cannot reach the internet (DNS, TCP, HTTPS)');
  const db = dockerTry(['exec', C.db, 'sh', '-c', 'nslookup example.com >/dev/null 2>&1 && echo "REACHED DNS" || echo "FAILED DNS"; nc -w 4 1.1.1.1 443 </dev/null && echo "REACHED TCP 1.1.1.1:443" || echo "FAILED TCP 1.1.1.1:443"; wget -q -T 5 -O /dev/null http://1.1.1.1/ && echo "REACHED HTTP" || echo "FAILED HTTP"']);
  say(`inside db:\n${db.out.trim()}`);
  expect(!/REACHED/.test(db.out) && /FAILED TCP/.test(db.out), 'the database cannot reach the internet');
  const route = dockerTry(['exec', C.app, 'cat', '/proc/net/route']);
  const defaults = route.out.split('\n').slice(1).filter((l) => l.split(/\s+/)[1] === '00000000');
  say(`app's routing table: ${defaults.length ? defaults.join(' | ') : 'no default route'}`);
  expect(defaults.length === 0, 'the app has no default route');
}

async function checkBreakout() {
  const sh = (c, cmd) => dockerTry(['exec', C[c], 'sh', '-c', cmd]);
  for (const dir of ['/', '/tmp', '/app', '/data', '/app/server/dist', '/var/tmp']) {
    const r = sh('app', `touch ${dir}/x-probe 2>&1 && echo WROTE || true`);
    expect(!/WROTE/.test(r.out), `app cannot write to ${dir} (${r.out.trim().split('\n').pop()})`);
  }
  const status = sh('app', 'grep -E "^(Uid|CapEff|CapBnd|NoNewPrivs|Seccomp):" /proc/self/status').out;
  say(`app's /proc/self/status:\n${status.trim()}`);
  expect(/CapEff:\s+0000000000000000/.test(status) && /CapBnd:\s+0000000000000000/.test(status), 'no capability, not even in the bounding set');
  expect(/NoNewPrivs:\s+1/.test(status), 'no new privileges (setuid binaries do nothing)');
  expect(/Uid:\s+1000\s/.test(status), 'uid 1000');
  const sock = sh('app', 'ls -l /var/run/docker.sock /run/docker.sock 2>&1; true').out;
  expect(/No such file/.test(sock) && !/srw/.test(sock), `no Docker socket (${sock.trim().split('\n')[0]})`);
  const su = sh('app', 'su -c id root </dev/null 2>&1; true').out;
  expect(!/uid=0/.test(su), `su to root fails (${su.trim().split('\n').pop()})`);
  const mount = sh('app', 'mount -t tmpfs none /tmp 2>&1; true').out;
  expect(!/^$/.test(mount.trim()), `mount fails (${mount.trim().split('\n').pop()})`);
  // A bounded fork flood inside the app: the process limit stops it (pids_limit), the app keeps answering.
  const flood = sh('app', 'n=0; while [ $n -lt 200 ]; do sleep 20 & n=$((n+1)); done 2>&1 | tail -n 1; echo started; true');
  say(`200 background processes in the app: ${flood.out.trim().split('\n').slice(-2).join(' | ')}`);
  expect(/can't fork|Resource temporarily unavailable|fork/i.test(flood.out), 'the process limit stops a fork flood');
  sh('app', 'pkill sleep 2>/dev/null; kill $(pgrep sleep) 2>/dev/null; true');
  await waitFor(async () => (await fetch(`${BASE}/api/v1/health`)).status === 200, 60_000, 'the app to answer after the flood');
  say('the app answers after the fork flood');
  // The edge sits on the app's network only: it cannot reach the database.
  const fromEdge = dockerTry(['exec', '-i', C.edge, 'node', '--input-type=module'], String.raw`
import net from 'node:net';
import dns from 'node:dns/promises';
try { const a = await dns.lookup('db'); console.log('RESOLVED db ' + a.address); } catch (e) { console.log('NO NAME db ' + e.code); }
await new Promise((res) => { const s = net.connect({ host: 'db', port: 5432, timeout: 4000 }); s.on('connect', () => { console.log('REACHED db:5432'); s.destroy(); res(); }); s.on('timeout', () => { console.log('FAILED db:5432 timeout'); s.destroy(); res(); }); s.on('error', (e) => { console.log('FAILED db:5432 ' + e.code); res(); }); });
`);
  say(`from the edge: ${fromEdge.out.trim().replace(/\n/g, ' | ')}`);
  expect(!/REACHED/.test(fromEdge.out), 'the edge cannot reach the database');
  // A memory flood in the edge (the smallest limit): the kernel stops it at the limit.
  const mem = dockerTry(['exec', '-i', C.edge, 'node', '--input-type=module'], 'const a = []; for (let i = 0; i < 64; i++) { a.push(Buffer.alloc(16 * 2 ** 20, 1)); } console.log("ALLOCATED " + a.length * 16 + " MiB");');
  say(`1 GiB in the edge: exit ${mem.ok ? 0 : 'non-zero'}, ${mem.out.trim().split('\n').pop() || '(killed)'}`);
  expect(!/ALLOCATED 1024/.test(mem.out), 'the memory limit stops a process at it');
}

async function signIn(headers = {}) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-liminal': '1', ...headers }, body: JSON.stringify({ username: 'demo', password: 'demo' }) });
  if (res.status !== 200) throw new Error(`sign-in ${res.status} ${await res.text()}`);
  return res.headers.get('set-cookie').split(';')[0];
}
const api = async (cookie, method, path, body) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { cookie, 'x-liminal': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, json, text };
};

/** Raw bytes to the edge; what came back. */
function raw(text, ms = 3000) {
  const u = new URL(BASE);
  return new Promise((resolve) => {
    const s = net.connect(Number(u.port), u.hostname);
    let data = '';
    const t = setTimeout(() => { s.destroy(); resolve(data); }, ms);
    s.on('data', (d) => (data += d));
    s.on('close', () => { clearTimeout(t); resolve(data); });
    s.on('error', () => resolve(data));
    s.write(text);
  });
}

async function checkEdge() {
  const first = (s) => s.split('\r\n')[0];
  const abs = await raw('GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n');
  expect(/ 400 /.test(first(abs)), `an absolute URL (an open proxy's request) is refused: ${first(abs)}`);
  const conn = await raw('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
  expect(/ 405 /.test(first(conn)), `CONNECT is refused: ${first(conn)}`);
  const ws = await raw('GET /api/v1/health HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
  expect(/ 400 /.test(first(ws)), `an upgrade is refused: ${first(ws)}`);
  const trace = await raw('TRACE / HTTP/1.1\r\nHost: a\r\n\r\n');
  expect(/ 405 /.test(first(trace)), `TRACE is refused: ${first(trace)}`);
  const smuggle = await raw('POST /api/v1/auth/login HTTP/1.1\r\nHost: a\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\nGET /api/v1/audit HTTP/1.1\r\nHost: a\r\n\r\n');
  expect(/ 400 /.test(first(smuggle)), `Content-Length with Transfer-Encoding (request smuggling) is refused: ${first(smuggle)}`);
  // Another spelling of /api/v1/audit (the router decodes escapes): the edge refuses it, and the app
  // behind it would answer 401 without a session (found in item 57; it answered the log before).
  for (const p of ['/%61pi/v1/audit', '/api/v1/%61udit', '/api%2fv1%2faudit']) {
    const esc = await raw(`GET ${p} HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n`);
    expect(/ 400 /.test(first(esc)), `the escaped path ${p} is refused: ${first(esc)}`);
  }
  const big = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-liminal': '1' }, body: JSON.stringify({ username: 'demo', password: 'x'.repeat(70 * 1024) }) });
  expect(big.status === 413, `a 70 KB body is refused: ${big.status}`);
  const host = await fetch(`${BASE}/api/v1/health`, { headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' } });
  expect(host.status === 200, `forwarded host and protocol headers are dropped, the request still answers: ${host.status}`);
  // A spoofed X-Forwarded-For: the app must record the address the edge saw, not the claimed one.
  await signIn({ 'x-forwarded-for': '203.0.113.77' });
  const ips = docker(['exec', C.db, 'psql', '-U', 'demo', '-d', 'demo', '-tAc', 'SELECT DISTINCT ip FROM sessions']).trim().split('\n');
  say(`addresses the app recorded for sessions: ${ips.join(', ')}`);
  const edgeIp = `${process.env.LIMINAL_PUBLIC_DEMO_NET ?? '10.231.57'}.10`;
  expect(ips.length > 0 && !ips.includes('203.0.113.77') && !ips.includes(edgeIp), 'the app saw the visitor\'s address as the edge saw it: not the claimed one, not the edge\'s');
  // Many connections from one address: past the edge's limit new ones are closed.
  const u = new URL(BASE);
  const socks = [];
  for (let i = 0; i < 30; i++) socks.push(net.connect(Number(u.port), u.hostname).on('error', () => undefined));
  await sleep(1500);
  const closed = socks.filter((s) => s.destroyed || s.readyState === 'closed').length;
  say(`30 connections at once from one address: ${30 - closed} kept, ${closed} closed`);
  expect(closed >= 6, 'connections past the limit per address are closed');
  for (const s of socks) s.destroy();
  await sleep(500);
  // A burst of requests: past the bucket, 429.
  let limited = 0;
  for (let i = 0; i < 160; i++) if ((await fetch(`${BASE}/api/v1/health`)).status === 429) limited++;
  say(`160 requests in a row: ${limited} answered 429`);
  expect(limited > 0, 'requests per address are limited');
}

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    try { if (await fn()) return; } catch { /* starting */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(1000);
  }
}

async function checkReset() {
  const restarts = () => inspect(C.app).RestartCount;
  const before = restarts();
  const cookie = await signIn();
  const state = (await api(cookie, 'GET', '/api/v1/auth/state')).json;
  say(`banner: resets at ${state.demo.public.resetsAt} (every ${state.demo.public.resetMinutes} minutes); app restarts so far ${before}`);
  const targets = (await api(cookie, 'GET', '/api/v1/targets')).json.targets;
  const docker01 = targets.find((t) => t.name === 'docker01');
  const job = await api(cookie, 'POST', '/api/v1/jobs', { type: 'patch', targetIds: [docker01.id], dryRun: false });
  expect(job.status === 200, `a visitor's Patch now on docker01: ${job.status}`);
  const jobId = job.json.jobs[0].jobId;
  const stories = (await api(cookie, 'GET', '/api/v1/jobs?status=all&limit=500')).json.jobs.length;
  say(`the visitor's job ${jobId}; ${stories} jobs in the list now`);
  const resetsAt = new Date(state.demo.public.resetsAt).getTime();
  say(`waiting for the reset (${Math.max(0, Math.round((resetsAt - Date.now()) / 1000))} s)`);
  await waitFor(async () => restarts() > before, Math.max(0, resetsAt - Date.now()) + 120_000, 'the app to restart');
  const exit = inspect(C.app).State;
  say(`the app restarted: restart count ${restarts()}, started ${exit.StartedAt}`);
  await waitFor(async () => (await fetch(`${BASE}/api/v1/health`)).status === 200, 120_000, 'the app to answer again');
  const old = await api(cookie, 'GET', '/api/v1/jobs');
  expect(old.status === 401, `the visitor's session is gone: ${old.status}`);
  const fresh = await signIn();
  const gone = await api(fresh, 'GET', `/api/v1/jobs/${jobId}`);
  expect(gone.status === 404, `the visitor's job is gone: ${gone.status}`);
  const after = (await api(fresh, 'GET', '/api/v1/jobs?status=all&limit=500')).json.jobs;
  say(`${after.length} jobs after the reset (the story again)`);
  expect(after.length > 5 && !after.some((j) => j.id === jobId), 'the story is told again, without the visitor\'s job');
  const logs = dockerTry(['logs', '--since', '10m', C.app]).out;
  const line = logs.split('\n').find((l) => /public demo's reset/.test(l));
  say(`the app's log: ${line?.trim()}`);
  expect(!!line, 'the app said why it stopped');
}

async function ready(sinceIso) {
  const since = sinceIso ? new Date(sinceIso).getTime() : Date.now();
  let health = null;
  for (;;) {
    try {
      const h = await fetch(`${BASE}/api/v1/health`, { signal: AbortSignal.timeout(2000) });
      if (h.status === 200 && health === null) { health = Date.now() - since; say(`health 200 after ${(health / 1000).toFixed(1)} s`); }
      if (h.status === 200) {
        const page = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(2000) });
        if (page.status === 200 && /<div id="root">/.test(await page.text())) { say(`the sign-in page answered after ${((Date.now() - since) / 1000).toFixed(1)} s`); return; }
      }
    } catch { /* not yet */ }
    if (Date.now() - since > 300_000) throw new Error('not ready after 5 minutes');
    await sleep(200);
  }
}

function sampleStats() {
  const out = docker(['stats', '--no-stream', '--format', '{{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}\t{{.PIDs}}', C.db, C.app, C.edge]);
  const toMiB = (s) => { const m = /([\d.]+)\s*([KMG]i?B)/.exec(s); if (!m) return 0; return Number(m[1]) * ({ KiB: 1 / 1024, KB: 1 / 1024, MiB: 1, MB: 1, GiB: 1024, GB: 1024 }[m[2]] ?? 1); };
  return out.trim().split('\n').map((l) => { const [name, mem, cpu, pids] = l.split('\t'); return { name, mib: toMiB(mem.split('/')[0]), cpu: parseFloat(cpu), pids: Number(pids) }; });
}

async function stats(seconds, until) {
  const max = {};
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end && !(until && (await until()))) {
    for (const s of sampleStats()) {
      const m = (max[s.name] ??= { mib: 0, cpu: 0, pids: 0, n: 0, sum: 0 });
      m.mib = Math.max(m.mib, s.mib); m.cpu = Math.max(m.cpu, s.cpu); m.pids = Math.max(m.pids, s.pids); m.n++; m.sum += s.mib;
    }
    await sleep(1000);
  }
  for (const [name, m] of Object.entries(max)) say(`${name}: memory highest ${m.mib.toFixed(1)} MiB, average ${(m.sum / m.n).toFixed(1)} MiB, CPU highest ${m.cpu.toFixed(1)} %, processes highest ${m.pids} (${m.n} samples)`);
  return max;
}

async function patchStats() {
  const cookie = await signIn();
  const targets = (await api(cookie, 'GET', '/api/v1/targets')).json.targets;
  const lab = targets.find((t) => t.name === 'web-lab');
  const job = await api(cookie, 'POST', '/api/v1/jobs', { type: 'patch', targetIds: [lab.id], dryRun: false });
  if (job.status !== 200) throw new Error(`Patch now: ${job.status} ${job.text}`);
  const id = job.json.jobs[0].jobId;
  const started = Date.now();
  say(`Patch now on web-lab: job ${id}`);
  let status = '';
  await stats(300, async () => {
    status = (await api(cookie, 'GET', `/api/v1/jobs/${id}`)).json.job.status;
    return ['succeeded', 'failed', 'rolled_back', 'stopped', 'cancelled'].includes(status);
  });
  say(`the job ended ${status} after ${Math.round((Date.now() - started) / 1000)} s`);
}

const [cmd, arg] = process.argv.slice(2);
const commands = {
  inspect: checkInspect, 'no-way-out': checkNoWayOut, breakout: checkBreakout, edge: checkEdge, reset: checkReset,
  ready: () => ready(arg), stats: () => stats(Number(arg ?? 60)), 'patch-stats': patchStats,
};
if (!commands[cmd]) {
  console.error('usage: node scripts/public-demo-check.mjs inspect | no-way-out | breakout | edge | reset | ready <ISO time> | stats <seconds> | patch-stats');
  process.exit(2);
}
await commands[cmd]();
if (problems.length) {
  say(`PROBLEMS:\n${problems.join('\n')}`);
  process.exitCode = 1;
}
