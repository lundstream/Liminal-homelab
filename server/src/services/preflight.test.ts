// Item 20: the owner's read-only preflight of a target, through the HTTP route,
// against the fake homelab. It reuses the connection test, checks what a patch job
// will need, names what to change and where, and changes nothing.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestContext, type TestContext } from '../test/helpers';
import { addFakeTarget } from '../test/fixtures';
import { FAKE_HELPER_VERSION, seedDemoWorld } from '../providers/fake/world';
import { auditLog, users } from '../db/schema';
import { buildApp } from '../http/app';
import { ensureSetupToken } from '../auth/sessions';
import { discoverAll } from './inventory';
import type { TargetRow } from './targets';
import type { PreflightResult } from './preflight';
import { guestDisks, linuxReadinessLines } from '../providers/readiness';

let ctx: TestContext;
let app: FastifyInstance;
let cookie = '';
let userId: string;
const t: Record<string, TargetRow> = {};

before(async () => {
  ctx = await createTestContext();
  seedDemoWorld(ctx.world);
  app = await buildApp(ctx, { logger: false });
  const token = ensureSetupToken(ctx.cfg.dataDir);
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/setup', headers: { 'x-liminal': '1' }, payload: { token, username: 'owner', password: 'correct horse battery' } });
  cookie = String(res.headers['set-cookie']).split(';')[0];
  [{ id: userId }] = await ctx.db.select({ id: users.id }).from(users);
  t.pve = await addFakeTarget(ctx, userId, 'proxmox', 'pve');
  t.docker01 = await addFakeTarget(ctx, userId, 'linux', 'docker01');
  t.dc01 = await addFakeTarget(ctx, userId, 'windows', 'dc01');
  t.pbs = await addFakeTarget(ctx, userId, 'linux', 'pbs');
  t.lab = await addFakeTarget(ctx, userId, 'linux', 'web-lab');
  t.dockerHost = await addFakeTarget(ctx, userId, 'docker', 'docker01', 'docker01 containers');
  await discoverAll(ctx);
});
after(async () => {
  await app.close();
  await ctx.close();
});
beforeEach(() => {
  for (const h of ctx.world.hosts.values()) {
    h.missingGuestPrivileges = [];
    h.packageLocked = false;
    h.reachable = true;
  }
  for (const g of ctx.world.cluster.guests) {
    g.snapshotCapable = true;
    g.agent = true;
  }
  ctx.world.backupStorages = [{ id: 'pbs', type: 'pbs', shared: false }];
});

async function preflight(target: TargetRow): Promise<PreflightResult> {
  const res = await app.inject({ method: 'POST', url: `/api/v1/targets/${target.id}/preflight`, headers: { cookie, 'x-liminal': '1' } });
  assert.equal(res.statusCode, 200, res.body);
  return (res.json() as { result: PreflightResult }).result;
}
const line = (r: PreflightResult, name: string) => {
  const l = r.checks.find((c) => c.name === name);
  assert.ok(l, `no line "${name}" in ${r.checks.map((c) => c.name).join(', ')}`);
  return l;
};
const CHANGES = /createSnapshot|rollbackSnapshot|deleteSnapshot|backupGuest|restoreBackup|startGuest|applyUpdates|reboot|maintenance|prepareSafetyNet|applied/;

test('a linked Linux guest is ready, and the preflight changes nothing', async () => {
  const before = ctx.world.calls.length;
  const r = await preflight(t.docker01);
  assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => !c.ok)));
  assert.match(r.summary, /^Ready for a patch job.*Nothing was changed on the target\.$/);
  assert.ok(r.connection.ok, 'the connection test ran first');
  for (const name of ['sudo for the patch commands', 'Package manager free', 'Reboot possible', 'Token privileges for the guest', 'Token privileges on the node', 'Snapshot possible', 'QEMU guest agent']) {
    assert.equal(line(r, name).ok, true, name);
  }
  assert.match(line(r, 'Token privileges for the guest').detail, /VM\.Snapshot\.Rollback.* on \/vms\/101/);
  assert.match(line(r, 'Free space on local-lvm').detail, /180 GiB free of 500 GiB \(lvmthin\); the guest's disks there: 32 GiB$/);
  const calls = ctx.world.calls.slice(before);
  assert.ok(calls.some((c) => c === 'linux:readiness:docker01'));
  assert.deepEqual(calls.filter((c) => CHANGES.test(c)), [], 'nothing that changes a target or a guest');
  const [entry] = await ctx.db.select().from(auditLog).where(and(eq(auditLog.action, 'target.preflight'), eq(auditLog.subjectId, t.docker01.id)));
  assert.equal((entry.details as { ok: boolean }).ok, true);
});

test('each missing token privilege is named, with what it is for and how to add it', async () => {
  ctx.world.host('pve').missingGuestPrivileges = ['VM.Snapshot.Rollback', 'VM.Backup'];
  const r = await preflight(t.docker01);
  assert.equal(r.ok, false);
  const l = line(r, 'Token privileges for the guest');
  assert.equal(l.ok, false);
  assert.match(l.detail, /^Missing on \/vms\/101: VM\.Snapshot\.Rollback \(to roll the guest back when its health check fails\); VM\.Backup \(to take a backup/);
  assert.match(String(l.fix), /pveum role modify LiminalPatch -append 1 -privs "VM\.Snapshot\.Rollback VM\.Backup"/);
  assert.match(String(l.fix), /on \/vms\/101 or a parent path/);
  assert.match(r.summary, /^1 thing to fix before the first patch job/);
});

test('storage without snapshots: a backup is the safety net, and without a backup storage it fails with a fix', async () => {
  ctx.world.guest(101).snapshotCapable = false;
  const withBackup = await preflight(t.docker01);
  assert.equal(line(withBackup, 'Snapshot possible').ok, false);
  assert.equal(line(withBackup, 'Snapshot possible').warning, true, 'a backup can take its place');
  assert.match(line(withBackup, 'Backup storage').detail, /pbs \(pbs\).*this backup is the safety net/);
  assert.equal(line(withBackup, 'Token privileges on pbs').ok, true);
  assert.equal(withBackup.ok, true);

  ctx.world.backupStorages = [];
  const none = await preflight(t.docker01);
  const b = line(none, 'Backup storage');
  assert.equal(b.ok, false);
  assert.match(String(b.fix), /Datacenter > Storage/);
  assert.equal(none.ok, false);
});

test('the backup server may not use a backup: no snapshot is a failure there', async () => {
  ctx.world.guest(100).snapshotCapable = false;
  const r = await preflight(t.pbs);
  const s = line(r, 'Snapshot possible');
  assert.equal(s.ok, false);
  assert.ok(!s.warning);
  assert.match(s.detail, /may not use a backup as its safety net/);
  assert.match(String(s.fix), /Move Storage/);
});

test('a guest agent that is off is a warning with the way to turn it on', async () => {
  ctx.world.guest(101).agent = false;
  const r = await preflight(t.docker01);
  const a = line(r, 'QEMU guest agent');
  assert.equal(a.ok, false);
  assert.equal(a.warning, true);
  assert.match(String(a.fix), /Options > QEMU Guest Agent/);
  assert.equal(r.ok, true, 'a warning does not block');
});

test('a target not linked to a guest, and a busy package manager, say what to change', async () => {
  ctx.world.host('web-lab').packageLocked = true;
  const r = await preflight(t.lab);
  assert.equal(r.ok, false);
  const net = line(r, 'Safety net');
  assert.equal(net.ok, false);
  assert.match(String(net.fix), /Targets > Edit this target > Runs in Proxmox guest/);
  assert.match(String(line(r, 'Package manager free').fix), /ps -ef/);
  assert.match(r.summary, /^2 things to fix/);
});

test('Windows: the helper is required, with where to install it', async () => {
  ctx.world.host('dc01').helperVersion = null;
  const r = await preflight(t.dc01);
  const h = line(r, 'Windows helper');
  assert.equal(h.ok, false);
  assert.match(String(h.fix), /Helper > Install/);
  // An older helper (before item 16's runner) is named as older, with the version expected (item 16.4).
  ctx.world.host('dc01').helperVersion = '1.0.0';
  const old = line(await preflight(t.dc01), 'Windows helper');
  assert.equal(old.ok, false);
  assert.match(old.detail, new RegExp(`Version 1\\.0\\.0 installed, ${FAKE_HELPER_VERSION.replace(/\./g, '\\.')} expected`));
  ctx.world.host('dc01').helperVersion = FAKE_HELPER_VERSION;
  assert.equal(line(await preflight(t.dc01), 'Windows helper').ok, true);
});

test('Docker: compose projects are listed; Proxmox: every linked guest is checked', async () => {
  const d = await preflight(t.dockerHost);
  assert.equal(d.ok, true);
  assert.ok(d.checks.some((c) => c.name === 'Compose project proxy'));
  const p = await preflight(t.pve);
  assert.ok(p.checks.some((c) => c.name === 'docker01: Snapshot possible'));
  assert.ok(p.checks.some((c) => c.name === 'dc01: Token privileges for the guest'));
  assert.ok(!p.checks.some((c) => c.name.startsWith('app01:')), 'only guests linked to a target');
});

test('when the connection fails, the preflight stops there and says so', async () => {
  ctx.world.host('docker01').reachable = false;
  const r = await preflight(t.docker01);
  assert.equal(r.ok, false);
  assert.equal(r.connection.ok, false);
  assert.deepEqual(r.checks, []);
  assert.match(r.summary, /connection test failed/);
});

test('guest disks are read from the configuration; CD drives and bind mounts are not disks', () => {
  assert.deepEqual(guestDisks({
    scsi0: 'local-lvm:vm-104-disk-0,iothread=1,size=32G', efidisk0: 'local-lvm:vm-104-disk-1,efitype=4m,size=4M',
    ide2: 'local:iso/debian-13.iso,media=cdrom,size=630M', ide0: 'none,media=cdrom', unused0: 'local-lvm:vm-104-disk-9',
    mp0: '/mnt/data,mp=/data', rootfs: 'zfs:subvol-200-disk-0,size=8G',
  }), [
    { key: 'scsi0', storage: 'local-lvm', bytes: 32 * 1024 ** 3 },
    { key: 'efidisk0', storage: 'local-lvm', bytes: 4 * 1024 ** 2 },
    { key: 'rootfs', storage: 'zfs', bytes: 8 * 1024 ** 3 },
  ]);
});

test('the Linux answer becomes lines: sudo denied, a lock, unfinished dpkg work, a container', () => {
  const out = [
    '##user', 'patcher', '##pm', 'apt', '##virt', 'docker', '##systemd', 'no',
    '##sudo', 'ok sh /usr/bin/sh', 'no apt-get /usr/bin/apt-get', 'ok reboot /usr/sbin/reboot',
    '##locks', 'held /var/lib/dpkg/lock-frontend', 'proc 812 unattended-upgr',
    '##audit', 'The following packages are only half configured:', ' libc6',
    '##df', '/=2097152', '/boot=51200', '##pending', 'yes', '',
  ].join('\n');
  const lines = linuxReadinessLines(out, 'web01.lan');
  const by = (n: string) => lines.find((l) => l.name === n)!;
  assert.equal(by('sudo for the patch commands').ok, false);
  assert.match(by('sudo for the patch commands').detail, /Not allowed without a password: \/usr\/bin\/apt-get$/);
  assert.equal(by('sudo for the patch commands').fix, "On web01.lan, as root: echo 'patcher ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/patcher && chmod 440 /etc/sudoers.d/patcher");
  assert.match(by('Package manager free').detail, /812 unattended-upgr, lock \/var\/lib\/dpkg\/lock-frontend/);
  assert.match(String(by('Package database').fix), /dpkg --configure -a/);
  assert.equal(by('Free space on /').ok, true);
  assert.equal(by('Free space on /boot').ok, false);
  assert.match(String(by('Free space on /boot').fix), /apt autoremove --purge/);
  assert.equal(by('Reboot possible').ok, false);
  assert.match(by('Reboot possible').detail, /docker container: it cannot be rebooted/);
});
