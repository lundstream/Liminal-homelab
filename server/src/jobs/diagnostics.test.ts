// Item 18d: a failed Windows helper install, Windows patch step or Proxmox call
// leaves the exact call, the full error text and the exit code in the job log;
// the whole job can be fetched as text; secrets never appear in it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { seedDemoWorld } from '../providers/fake/world';
import { jobLogs, jobs, jobSteps, users } from '../db/schema';
import { discoverAll } from '../services/inventory';
import { getTargetRow, type TargetRow } from '../services/targets';
import { jobLog, JobRunner } from './engine';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { proxmoxOps } from '../providers/proxmox-ops';
import { describeParams, type ProxmoxApi } from '../transport/proxmox-api';
import { PowerShellError } from '../transport/powershell';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let dc01: TargetRow;
let runner: JobRunner;

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  const [owner] = await ctx.db.select().from(users).where(eq(users.username, 'owner'));
  await addFakeTarget(ctx, owner.id, 'proxmox', 'pve');
  dc01 = await addFakeTarget(ctx, owner.id, 'windows', 'dc01');
  await discoverAll(ctx);
  dc01 = await getTargetRow(ctx, dc01.id);
  runner = new JobRunner(ctx, { pollScale: 0 });
});
after(async () => {
  await app.close();
  await ctx.close();
});

const call = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie, 'x-liminal': '1' }, payload: payload as object });

async function startHelperJob(): Promise<string> {
  const res = await call('POST', `/api/v1/targets/${dc01.id}/helper`);
  assert.equal(res.statusCode, 200, res.body);
  await runner.drain();
  return res.json().jobId as string;
}

test('installing the helper runs as a job: check, install, verify', async () => {
  ctx.world.host('dc01').helperVersion = null;
  const id = await startHelperJob();
  const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
  assert.equal(j.status, 'succeeded', j.summary ?? '');
  assert.equal(j.type, 'windows_helper');
  assert.match(j.summary ?? '', /installed and verified/);
  const steps = await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, id));
  assert.deepEqual(steps.sort((a, b) => a.seq - b.seq).map((s) => `${s.key}:${s.status}`), ['check:succeeded', 'install:succeeded', 'verify:succeeded']);
  assert.ok(ctx.world.calls.includes('windows:maintenance:install-helper:dc01'));
  const log = (await ctx.db.select().from(jobLogs).where(eq(jobLogs.jobId, id))).map((l) => l.message).join('\n');
  assert.match(log, /Running PowerShell "Windows helper: install"/);
});

test('a failed helper install records the call, the exit code and the full output; the text export carries it', async () => {
  const h = ctx.world.host('dc01');
  h.helperVersion = null;
  h.helperInstallFails = 'New-Item : Access to the path C:\\ProgramData\\LiminalHelper\\bin is denied.\nAt line:12 char:3\n    + CategoryInfo : PermissionDenied';
  try {
    const id = await startHelperJob();
    const [j] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
    assert.equal(j.status, 'failed');
    // The summary is one line; the error keeps everything.
    assert.equal((j.summary ?? '').includes('\n'), false);
    assert.match(j.summary ?? '', /Install the helper failed: PowerShell "Windows helper: install" failed with exit code 1/);
    assert.match(j.error ?? '', /Command: powershell\.exe .*-EncodedCommand/);
    assert.match(j.error ?? '', /stderr:\nNew-Item : Access to the path .* is denied\.\nAt line:12 char:3/);
    assert.match(j.error ?? '', /stdout:\nCreating C:\\ProgramData\\LiminalHelper/);
    const [step] = await ctx.db.select().from(jobSteps).where(eq(jobSteps.jobId, id)).then((r) => r.filter((s) => s.key === 'install'));
    assert.equal(step.status, 'failed');
    assert.match(step.error ?? '', /exit code 1/);

    const txt = await call('GET', `/api/v1/jobs/${id}/log.txt`);
    assert.equal(txt.statusCode, 200);
    assert.match(String(txt.headers['content-type']), /^text\/plain/);
    assert.match(txt.body, /Type:     Windows helper install \(windows_helper\)/);
    assert.match(txt.body, /2\. Install the helper: failed/);
    assert.match(txt.body, /PermissionDenied/);
    assert.match(txt.body, /ERROR \[step 2 Install the helper\] Install the helper failed: PowerShell/);
  } finally {
    h.helperInstallFails = null;
  }
});

test('a second helper job is refused while the target has an active job', async () => {
  const first = await call('POST', `/api/v1/targets/${dc01.id}/helper`);
  assert.equal(first.statusCode, 200);
  const second = await call('POST', `/api/v1/targets/${dc01.id}/helper`);
  assert.equal(second.statusCode, 409);
  await runner.drain();
});

test('secrets stay out of the job log and its text export', async () => {
  const [anyJob] = await ctx.db.select().from(jobs).limit(1);
  const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gt\n-----END OPENSSH PRIVATE KEY-----';
  await jobLog(ctx, anyJob.id, null, `curl -H "Authorization: PVEAPIToken=liminal@pve!patch=0b9d1c3e-1111-4222-8333-444455556666" failed\n${key}\npassword=hunter2hunter2`);
  const stored = (await ctx.db.select().from(jobLogs).where(eq(jobLogs.jobId, anyJob.id))).map((l) => l.message).join('\n');
  for (const secret of ['0b9d1c3e-1111-4222-8333-444455556666', 'b3BlbnNzaC1rZXktdjE', 'hunter2hunter2']) {
    assert.equal(stored.includes(secret), false, `stored log contains ${secret}`);
  }
  const txt = await call('GET', `/api/v1/jobs/${anyJob.id}/log.txt`);
  for (const secret of ['0b9d1c3e-1111-4222-8333-444455556666', 'b3BlbnNzaC1rZXktdjE', 'hunter2hunter2']) {
    assert.equal(txt.body.includes(secret), false, `text export contains ${secret}`);
  }
  assert.match(txt.body, /\[redacted\]/);
});

test('PowerShellError names the call, the exit code and both output streams', () => {
  const err = new PowerShellError('Windows helper: submit job x', { code: 5, signal: null, stdout: 'partial', stderr: 'Access is denied.', truncated: false });
  assert.match(err.message, /^PowerShell "Windows helper: submit job x" failed with exit code 5\./);
  assert.match(err.message, /Command: powershell\.exe/);
  assert.match(err.message, /stderr:\nAccess is denied\./);
  assert.match(err.message, /stdout:\npartial/);
  const long = new PowerShellError('x', { code: 1, signal: null, stdout: '', stderr: 'e'.repeat(10_000), truncated: false });
  assert.match(long.message, /more characters/);
  assert.match(long.message, /stdout:\n\(empty\)/);
});

/** A stand-in for the Proxmox API: records calls and lets one task fail. */
function stubApi(opts: { failTask?: string; taskLog?: string[] }) {
  const calls: string[] = [];
  let trace: ((line: string) => void | Promise<void>) | null = null;
  const note = async (line: string) => {
    if (trace) await trace(line);
  };
  const api = {
    setTrace(fn: typeof trace) {
      trace = fn;
    },
    async get(path: string, params?: Record<string, string | number>) {
      calls.push(`GET ${path}`);
      await note(`Proxmox API: GET /api2/json${path}${describeParams(params)}`);
      if (path.endsWith('/storage')) return [{ storage: 'local', type: 'dir', active: 1, enabled: 1 }];
      if (path.endsWith('/content')) return [];
      return {};
    },
    async post(path: string, params?: Record<string, string | number>) {
      calls.push(`POST ${path}`);
      await note(`Proxmox API: POST /api2/json${path}${describeParams(params)}`);
      return `UPID:pve:0001:${path.split('/').pop()}:`;
    },
    async del(path: string) {
      calls.push(`DELETE ${path}`);
      return 'UPID:pve:0002:del:';
    },
    async waitTask(_node: string, upid: string) {
      return opts.failTask && upid.includes(opts.failTask) ? { ok: false, exitstatus: 'snapshot feature is not available' } : { ok: true, exitstatus: 'OK' };
    },
    async taskLog() {
      return (opts.taskLog ?? []).join('\n');
    },
  };
  return { api: api as unknown as ProxmoxApi, calls };
}

test('a failed Proxmox task reports the call, the task id, its exit status and the task log', async () => {
  const { api } = stubApi({ failTask: 'snapshot', taskLog: ['snapshot create failed: starting cleanup', 'TASK ERROR: snapshot feature is not available'] });
  const ops = proxmoxOps(api);
  const lines: string[] = [];
  ops.setTrace?.((l) => {
    lines.push(l);
  });
  await assert.rejects(ops.createSnapshot('pve', 'qemu', 103, 'liminal_abc', 'Safety net'), (err: Error) => {
    assert.match(err.message, /^Snapshot liminal_abc failed: task UPID:pve:0001:snapshot: ended with exit status "snapshot feature is not available"/);
    assert.match(err.message, /TASK ERROR: snapshot feature is not available/);
    // The overview and the summaries show the first line only: it is a whole sentence (found on the lab).
    assert.equal(err.message.split('\n')[0], 'Snapshot liminal_abc failed: task UPID:pve:0001:snapshot: ended with exit status "snapshot feature is not available".');
    return true;
  });
  assert.ok(lines.some((l) => l === 'Proxmox API: POST /api2/json/nodes/pve/qemu/103/snapshot snapname=liminal_abc description=Safety net vmstate=0'), lines.join('\n'));
});

test('a failed backup stops the job with the vzdump log', async () => {
  const { api } = stubApi({ failTask: 'vzdump', taskLog: ['INFO: starting new backup job', 'ERROR: Backup of VM 103 failed - no space left on device'] });
  const ops = proxmoxOps(api);
  const r = await ops.backupGuest('pve', 'qemu', 103, { storage: 'local', notes: 'n' });
  assert.equal(r.ok, false);
  assert.match(r.log, /no space left on device/);
});

test('API parameters that look like secrets are never written out', () => {
  assert.equal(describeParams({ vmid: 103, password: 'p', 'token-secret': 's', sshkeys: 'k' }), ' vmid=103 password=[redacted] token-secret=[redacted] sshkeys=[redacted]');
});
