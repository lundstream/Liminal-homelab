// Item 49: the installed lists the state collection reads. The Debian fixture is the real output of
// the app's Linux state script in a throwaway debian:trixie container (hostname replaced); the Rocky
// one is written in the shape of `rpm -qa --qf` on Rocky Linux 9; the Windows entries in the shape of
// the script's ConvertTo-Json. The last tests run the real registry script on this workstation, read only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildLinuxState, linuxStateScript, parseDpkgInstalled, parseRpmInstalled } from './linux-state';
import { buildProxmoxState } from './proxmox-state';
import { buildWindowsState, installDateOf, parseWindowsInstalled, WINDOWS_INSTALLED_SCRIPT, WINDOWS_STATE_SCRIPT, type WindowsStateRaw } from './windows-state';
import { MAX_INSTALLED } from './types';
import { emitJson, POWERSHELL_COMMAND, powershellInput, runPowerShellJson } from '../transport/powershell';
import type { ExecResult, SshSession } from '../transport/ssh';

const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');
const NOW = new Date('2026-11-27T12:00:00Z');

test('the Linux state script reads dpkg and rpm in the same run, read only', () => {
  const script = linuxStateScript(false);
  assert.match(script, /echo "##installed-dpkg"; dpkg-query -W -f='\$\{db:Status-Abbrev\}\\t\$\{Package\}\\t\$\{Version\}\\t\$\{Architecture\}\\t\$\{source:Package\}\\n'/);
  assert.match(script, /echo "##installed-rpm"; rpm -qa --qf '%\{NAME\}\\t%\|EPOCH\?\{%\{EPOCH\}:\}:\{\}\|%\{VERSION\}-%\{RELEASE\}\\t%\{ARCH\}\\t%\{SOURCERPM\}\\n'/);
  // Nothing that reads the list needs root or changes anything.
  for (const line of script.split('\n').filter((l) => /installed-(dpkg|rpm)/.test(l))) assert.doesNotMatch(line, /SUDO|sudo|install |remove|-i /);
});

test('dpkg: the real list of a Debian 13 container, with source packages and architectures', () => {
  const { state } = buildLinuxState(fixture('debian-installed.txt'), NOW);
  const list = state.installed!;
  assert.equal(list.source, 'dpkg');
  assert.equal(list.error, null);
  assert.equal(list.truncated, false);
  assert.equal(list.packages.length, 78);
  const by = (n: string) => list.packages.find((p) => p.name === n)!;
  assert.deepEqual(by('bsdutils'), { name: 'bsdutils', version: '1:2.41.5-0+deb13u1', arch: 'amd64', source: 'util-linux' });
  assert.deepEqual(by('debconf'), { name: 'debconf', version: '1.5.91', arch: 'all', source: null });
  assert.equal(by('zlib1g').version, '1:1.3.dfsg+really1.3.1-1+b1');
  assert.equal(by('libapt-pkg7.0').source, 'apt');
  assert.deepEqual(state.warnings.filter((w) => /installed/.test(w)), []);
  // Proxmox nodes run the same script: their list comes along.
  assert.equal(buildProxmoxState(fixture('debian-installed.txt'), NOW).installed?.packages.length, 78);
});

test('dpkg: packages removed but not purged, or not installed, are left out; foreign architectures kept apart', () => {
  const list = parseDpkgInstalled([
    'ii \tlibc6\t2.41-12\tamd64\tglibc',
    'ii \tlibc6\t2.41-12\ti386\tglibc',
    'rc \tlibfoo1\t1.0-1\tamd64\tfoo',
    'un \tbar\t\t\tbar',
    'iU \thalf-done\t2.0-1\tamd64\thalf-done',
    'iF \thalf-configured\t3.0-1\tall\thalf-configured',
    'rc=0',
  ].join('\n'));
  assert.equal(list.error, null);
  assert.deepEqual(list.packages.map((p) => `${p.name}:${p.arch}=${p.version}`), ['libc6:amd64=2.41-12', 'libc6:i386=2.41-12', 'half-done:amd64=2.0-1', 'half-configured:all=3.0-1']);
});

test('dpkg: a failure or an empty answer is an error, never an empty machine; a cut-off answer is incomplete', () => {
  const failed = parseDpkgInstalled('sh: 1: dpkg-query: not found\nrc=127');
  assert.match(String(failed.error), /dpkg-query exited with 127: sh: 1: dpkg-query: not found/);
  assert.deepEqual(failed.packages, []);
  assert.match(String(parseDpkgInstalled('rc=0').error), /listed nothing/);
  // No "rc=" line: the output stopped in the middle.
  const cut = parseDpkgInstalled('ii \tbash\t5.2.37-2+b10\tamd64\tbash\nii \tcoreutils\t9.7-3\tamd64\tcoreutils');
  assert.equal(cut.truncated, true);
  assert.equal(cut.packages.length, 2);
  // The whole state without "##end" (the SSH output limit) is incomplete too.
  const raw = fixture('debian-installed.txt').replace(/##end\s*$/, '');
  assert.equal(buildLinuxState(raw, NOW).state.installed?.truncated, true);
  // A state from before item 49 has no list at all.
  assert.equal(buildLinuxState('##os\nID=debian\nVERSION_ID="13"\n##pm\napt\n##sim\n##end\n', NOW).state.installed, undefined);
});

test('dpkg: more than the limit is kept to the limit and marked incomplete', () => {
  const lines = Array.from({ length: MAX_INSTALLED + 5 }, (_, i) => `ii \tpkg${i}\t1.0-${i}\tamd64\tpkg${i}`);
  const list = parseDpkgInstalled(`${lines.join('\n')}\nrc=0`);
  assert.equal(list.packages.length, MAX_INSTALLED);
  assert.equal(list.truncated, true);
});

test('rpm: Rocky Linux 9, with epochs, several kernels, the source rpm and gpg keys', () => {
  const { state } = buildLinuxState(fixture('rocky-installed.txt'), NOW);
  assert.equal(state.packageManager, 'dnf');
  const list = state.installed!;
  assert.equal(list.source, 'rpm');
  assert.equal(list.error, null);
  assert.equal(list.packages.length, 17);
  const by = (n: string) => list.packages.filter((p) => p.name === n);
  assert.deepEqual(by('openssl-libs'), [{ name: 'openssl-libs', version: '1:3.2.2-6.el9_5', arch: 'x86_64', source: 'openssl' }]);
  assert.deepEqual(by('kernel-core').map((p) => p.version), ['5.14.0-503.14.1.el9_5', '5.14.0-570.17.1.el9_6']);
  assert.deepEqual(by('gpg-pubkey'), [{ name: 'gpg-pubkey', version: '350d275d-6279464b', arch: '', source: null }]);
  assert.equal(by('qemu-guest-agent')[0].source, 'qemu-kvm');
  assert.equal(by('bash')[0].source, null);
  // The pending update's version is written as dnf writes it, so they can be compared.
  assert.equal(state.pendingUpdates.find((u) => u.name === 'openssl-libs')?.newVersion, '1:3.2.2-6.el9_5.1');
  assert.match(String(parseRpmInstalled('error: rpmdb: BDB0113 Thread/process 1234 failed\nrc=1').error), /rpm -qa exited with 1: error: rpmdb/);
});

const entry = (name: string, version: string, publisher: string, installDate: string, arch = 'x64') => ({ name, version, publisher, installDate, arch });

test('Windows: the uninstall entries become the installed list, dates read, duplicates once', () => {
  const raw: Pick<WindowsStateRaw, 'installed' | 'installedError'> = {
    installed: [
      entry('7-Zip 25.01 (x64)', '25.01', 'Igor Pavlov', '20251112'),
      entry('Microsoft Edge', '142.0.3595.94', 'Microsoft Corporation', '20251120', 'x86'),
      entry('Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.44.35211', '14.44.35211.0', 'Microsoft Corporation', ''),
      entry('Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.44.35211', '14.44.35211.0', 'Microsoft Corporation', ''),
      entry('Notepad++ (64-bit x64)', '8.8.7', 'Notepad++ Team', '11/24/2025'),
      entry('QEMU guest agent', '', '', '20251001'),
    ],
    installedError: null,
  };
  const list = parseWindowsInstalled(raw)!;
  assert.equal(list.source, 'registry');
  assert.equal(list.error, null);
  assert.equal(list.packages.length, 5);
  assert.deepEqual(list.packages[0], { name: '7-Zip 25.01 (x64)', version: '25.01', arch: 'x64', publisher: 'Igor Pavlov', installedOn: '2025-11-12' });
  assert.equal(list.packages.find((p) => p.name === 'Microsoft Edge')?.arch, 'x86');
  assert.equal(list.packages.find((p) => p.name.startsWith('Notepad++'))?.installedOn, null, 'not YYYYMMDD: not trusted as a date');
  assert.deepEqual(list.packages.find((p) => p.name === 'QEMU guest agent'), { name: 'QEMU guest agent', version: '', arch: 'x64', publisher: null, installedOn: '2025-10-01' });
  // ConvertTo-Json writes one entry as an object, not an array.
  assert.equal(parseWindowsInstalled({ installed: entry('Only', '1', 'P', '') as never, installedError: null })!.packages.length, 1);
  assert.equal(installDateOf('20251399'), null);
});

test('Windows: a failed read is an error; an empty list is not; a script from before item 49 has none', () => {
  assert.deepEqual(parseWindowsInstalled({ installed: [], installedError: 'Requested registry access is not allowed.' }), { source: 'registry', packages: [], truncated: false, error: 'Requested registry access is not allowed.' });
  assert.deepEqual(parseWindowsInstalled({ installed: [], installedError: null }), { source: 'registry', packages: [], truncated: false, error: null });
  assert.equal(parseWindowsInstalled({}), null);
  const base = { caption: 'Microsoft Windows Server 2025 Standard', version: '10.0.26100', build: 26100, ubr: 7171, productType: 3, uptimeSeconds: 100, rebootPending: false, lastInstall: null, updates: [], searchError: null };
  const state = buildWindowsState({ ...base, installed: [], installedError: 'Access denied' }, NOW);
  assert.match(state.warnings.join('\n'), /The installed programs could not be read: Access denied/);
  assert.equal(buildWindowsState(base, NOW).installed, undefined);
  // The state script carries the registry block, read only: no Set-, New-Item or Remove- anywhere in it.
  assert.ok(WINDOWS_STATE_SCRIPT.includes(WINDOWS_INSTALLED_SCRIPT));
  assert.doesNotMatch(WINDOWS_INSTALLED_SCRIPT, /Set-|New-Item|Remove-|winget|HKCU/);
});

const onWindows = process.platform === 'win32';
const encoded = POWERSHELL_COMMAND.split(' ').pop()!;

/** Runs the app's PowerShell here through its bootstrap, as the SSH session would on a target. */
function localSession(exe: string): SshSession {
  return {
    hostKey: 'SHA256:local',
    async exec(_command: string, opts: { stdin?: string } = {}): Promise<ExecResult> {
      const r = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { input: powershellInput(String(opts.stdin ?? '')), encoding: 'utf8', timeout: 90_000 });
      return { code: r.status, signal: null, stdout: r.stdout ?? '', stderr: r.stderr ?? '', truncated: false };
    },
    close() {},
  } as unknown as SshSession;
}

const hasPwsh = onWindows && spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' }).status === 0;

for (const [exe, label, skip] of [['powershell.exe', 'Windows PowerShell 5.1', !onWindows], ['pwsh', 'PowerShell 7', !hasPwsh]] as const) {
  test(`the registry script runs in ${label} on this workstation, read only, and its answer parses`, { skip: skip && `needs ${label}` }, async () => {
    const t0 = Date.now();
    const raw = await runPowerShellJson<Pick<WindowsStateRaw, 'installed' | 'installedError'>>(localSession(exe), `${WINDOWS_INSTALLED_SCRIPT}\n$r = [ordered]@{ installed = $installed; installedError = $installedError }\n${emitJson('$r')}`, { label: 'installed programs (test)' });
    const ms = Date.now() - t0;
    const list = parseWindowsInstalled(raw)!;
    assert.equal(list.error, null);
    assert.ok(list.packages.length > 0, 'a Windows workstation has programs in its uninstall entries');
    assert.ok(list.packages.every((p) => p.name && typeof p.version === 'string' && ['x64', 'x86', 'arm64'].includes(p.arch)));
    assert.ok(ms < 60_000, `it took ${ms} ms`);
  });
}
