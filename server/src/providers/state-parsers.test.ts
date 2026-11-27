import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildLinuxState, parseAptSimulation, parseDnf } from './linux-state';
import { buildProxmoxState } from './proxmox-state';
import { buildWindowsState } from './windows-state';
import { lifecycleFor } from '../lib/eol';
import { compareVersions, newest } from '../lib/version';

const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');
const NOW = new Date('2026-11-20T12:00:00Z');

test('apt simulation: upgrades, new packages and security origin', () => {
  const updates = parseAptSimulation(fixture('debian-state.txt'));
  assert.equal(updates.length, 6);
  const ssl = updates.find((u) => u.name === 'libssl3t64')!;
  assert.deepEqual([ssl.currentVersion, ssl.newVersion, ssl.security], ['3.5.1-1', '3.5.4-1~deb13u1', true]);
  const docker = updates.find((u) => u.name === 'docker-ce')!;
  assert.equal(docker.security, false);
  const kernel = updates.find((u) => u.name.startsWith('linux-image'))!;
  assert.equal(kernel.currentVersion, null);
  assert.match(String(kernel.title), /new package/);
  // Conf lines are not updates.
  assert.equal(updates.filter((u) => u.name === 'libc6').length, 1);
});

test('item 47: each update gets its source package and versions, installed and candidate', () => {
  const raw = [
    '##os', 'ID=debian', 'VERSION_ID="13"', 'VERSION_CODENAME=trixie',
    '##pm', 'apt',
    '##sim',
    'Inst bsdutils [1:2.41-5] (1:2.41.5-0+deb13u1 Debian-Security:13/stable-security [amd64])',
    'Inst bash [5.2.37-2+b5] (5.2.37-2+b10 Debian:13.8/stable [amd64])',
    'Inst libssl3t64 [3.5.1-1] (3.5.4-1~deb13u1 Debian-Security:13/stable-security [amd64])',
    'Inst linux-image-amd64 [6.12.41-1] (6.12.57-1 Debian-Security:13/stable-security [amd64])',
    'Inst linux-image-6.12.57+deb13-amd64 (6.12.57-1 Debian-Security:13/stable-security [amd64])',
    '##installed-src',
    'bsdutils\t1:2.41-5\tutil-linux\t2.41-5',
    'bash\t5.2.37-2+b5\tbash\t5.2.37-2',
    'libssl3t64\t3.5.1-1\topenssl\t3.5.1-1',
    'linux-image-amd64\t6.12.41-1\tlinux-signed-amd64\t6.12.41+1',
    '##candidate-src',
    'Package: bsdutils', 'Version: 1:2.41.5-0+deb13u1', 'Source: util-linux (2.41.5-0+deb13u1)',
    'Package: bash', 'Version: 5.2.37-2+b10', 'Source: bash (5.2.37-2)',
    'Package: libssl3t64', 'Version: 3.5.4-1~deb13u1', 'Source: openssl',
    'Package: linux-image-amd64', 'Version: 6.12.57-1', 'Source: linux-signed-amd64 (6.12.57+1)',
    'Package: linux-image-6.12.57+deb13-amd64', 'Version: 6.12.57-1', 'Source: linux-signed-amd64 (6.12.57+1)',
    '##end',
  ].join('\n');
  const { state } = buildLinuxState(raw, NOW);
  const by = Object.fromEntries(state.pendingUpdates.map((u) => [u.name, u.source]));
  assert.deepEqual(by.bsdutils, { name: 'util-linux', version: '2.41.5-0+deb13u1', currentVersion: '2.41-5' }, 'the epoch of the binary is not the source\'s');
  assert.deepEqual(by.bash, { name: 'bash', version: '5.2.37-2', currentVersion: '5.2.37-2' }, 'a binNMU: same source version');
  assert.deepEqual(by.libssl3t64, { name: 'openssl', version: '3.5.4-1~deb13u1', currentVersion: '3.5.1-1' }, 'Source without a version: the package\'s');
  assert.deepEqual(by['linux-image-amd64'], { name: 'linux', version: '6.12.57-1', currentVersion: '6.12.41-1' }, 'the signed kernel is tracked as linux, by its binary version');
  assert.deepEqual(by['linux-image-6.12.57+deb13-amd64'], { name: 'linux', version: '6.12.57-1', currentVersion: null }, 'a new package has no installed version');
  // An older collection without the sections still parses, without sources.
  const old = buildLinuxState(raw.replace(/##installed-src[\s\S]*##end/, '##end'), NOW);
  assert.equal(old.state.pendingUpdates[0].source, undefined);
});

test('Debian state: reboot required from a newer installed kernel, OS and EOL', () => {
  const { state, extra } = buildLinuxState(fixture('debian-state.txt'), NOW);
  assert.equal(state.packageManager, 'apt');
  assert.equal(state.rebootRequired, true, 'kernel 6.12.57 is installed, 6.12.48 is running');
  assert.equal(state.os?.name, 'Debian GNU/Linux 13 (trixie)');
  assert.equal(state.os?.eol?.isEol, false);
  assert.equal(state.os?.eol?.date, '2030-06-30');
  assert.equal(state.uptimeSeconds, 1036842);
  assert.equal(state.pendingUpdates.filter((u) => u.security).length, 5);
  assert.deepEqual(extra.removals, ['linux-image-6.12.38+deb13-amd64']);
  assert.equal(extra.hostname, 'docker01');
});

test('Proxmox node state: kernel pending, ext4 root, no major upgrade', () => {
  const s = buildProxmoxState(fixture('pve-state.txt'), NOW);
  assert.equal(s.proxmox?.pveVersion, '9.0.11');
  assert.equal(s.proxmox?.pveMajor, 9);
  assert.equal(s.proxmox?.runningKernel, '6.14.11-4-pve');
  assert.equal(s.proxmox?.newestKernel, '6.14.11-5-pve');
  assert.equal(s.proxmox?.kernelUpgradePending, true);
  assert.equal(s.proxmox?.rootIsZfs, false);
  assert.equal(s.proxmox?.rootSource, '/dev/mapper/pve-root');
  assert.equal(s.proxmox?.majorUpgradeAvailable, null);
  assert.equal(s.rebootRequired, true);
  assert.match(String(s.os?.name), /^Proxmox VE 9\.0\.11/);
  assert.equal(s.os?.eol?.date, '2028-08-31');
});

test('Proxmox: a ZFS root and an offered major upgrade are reported', () => {
  const zfs = fixture('pve-state.txt')
    .replace('ext4 /dev/mapper/pve-root', 'zfs rpool/ROOT/pve-1')
    .replace('Candidate=9.0.15', 'Candidate=10.0.1');
  const s = buildProxmoxState(zfs, NOW);
  assert.equal(s.proxmox?.rootIsZfs, true);
  assert.equal(s.proxmox?.majorUpgradeAvailable, '10.0.1');
  assert.ok(s.warnings.some((w) => /never performed automatically/.test(w)));
});

test('dnf: check-update joined with security advisories', () => {
  const check = [
    'Last metadata expiration check: 0:10:00 ago.',
    'openssl-libs.x86_64          1:3.2.2-6.el9_5        baseos',
    'kernel.x86_64                5.14.0-503.40.1.el9_5  baseos',
    'vim-minimal.x86_64           2:8.2.2637-21.el9      baseos',
    'rc=100',
  ].join('\n');
  const sec = [
    'RLSA-2026:1234 Important/Sec. openssl-libs-1:3.2.2-6.el9_5.x86_64',
    'RLSA-2026:1240 Moderate/Sec.  kernel-5.14.0-503.40.1.el9_5.x86_64',
  ].join('\n');
  const u = parseDnf(check, sec);
  assert.equal(u.length, 3);
  assert.deepEqual(u.find((x) => x.name === 'openssl-libs'), {
    name: 'openssl-libs', currentVersion: null, newVersion: '1:3.2.2-6.el9_5', security: true, severity: 'Important', advisories: ['RLSA-2026:1234'],
  });
  assert.equal(u.find((x) => x.name === 'vim-minimal')?.security, false);
});

test('Windows Update Agent results map to updates with KB, severity and CVEs', () => {
  const s = buildWindowsState({
    caption: 'Microsoft Windows Server 2022 Standard', version: '10.0.20348', build: 20348, ubr: 4294, productType: 2,
    uptimeSeconds: 864000, rebootPending: true, lastInstall: '2026-10-15T03:12:00.0000000+02:00', searchError: null,
    updates: [
      { title: '2026-11 Cumulative Update (KB5068787)', kb: ['KB5068787'], severity: 'Critical', categories: ['Security Updates'], cves: ['CVE-2026-1'], rebootBehavior: 1, released: null },
      { title: 'Update for Microsoft Defender (KB2267602)', kb: ['KB2267602'], severity: '', categories: ['Definition Updates'], cves: [], rebootBehavior: 0, released: null },
    ],
  }, NOW);
  assert.equal(s.os?.build, '20348.4294');
  assert.equal(s.os?.eol?.date, '2031-10-14');
  assert.equal(s.rebootRequired, true);
  assert.equal(s.pendingUpdates[0].name, 'KB5068787');
  assert.equal(s.pendingUpdates[0].security, true);
  assert.deepEqual(s.pendingUpdates[0].cves, ['CVE-2026-1']);
  assert.equal(s.pendingUpdates[1].security, false);
  // PowerShell turns one-element arrays into scalars; the mapper copes.
  const single = buildWindowsState({ caption: 'X', version: '10.0.17763', build: 17763, ubr: null, productType: 3, uptimeSeconds: 1, rebootPending: false, lastInstall: null, searchError: null,
    updates: { title: 'T', kb: 'KB1' as unknown as string[], severity: null, categories: 'Security Updates' as unknown as string[], cves: null as unknown as string[], rebootBehavior: 0, released: null } as never }, NOW);
  assert.equal(single.pendingUpdates.length, 1);
  assert.equal(single.pendingUpdates[0].name, 'KB1');
  assert.equal(single.os?.eol?.date, '2029-01-09');
});

test('end-of-life table and version ordering', () => {
  assert.equal(lifecycleFor('debian', '11', NOW)?.isEol, true);
  assert.equal(lifecycleFor('debian', '12', NOW)?.isEol, false);
  assert.equal(lifecycleFor('ubuntu', '24.04', NOW)?.date, '2029-05-31');
  assert.equal(lifecycleFor('rocky', '9.6', NOW)?.date, '2032-05-31');
  assert.equal(lifecycleFor('plan9', '4', NOW), null);
  assert.ok(compareVersions('6.12.57+deb13-amd64', '6.12.48+deb13-amd64') > 0);
  assert.ok(compareVersions('6.14.11-5-pve', '6.14.11-4-pve') > 0);
  assert.equal(newest(['6.14.8-2-pve', '6.14.11-4-pve', '6.14.11-5-pve']), '6.14.11-5-pve');
});
