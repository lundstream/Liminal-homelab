// D-169, found on the lab's Windows Server 2025 during scenario C: the app's poll of a helper
// job never answered once the helper's log had lines. These run the app's real PowerShell in
// this workstation's Windows PowerShell 5.1, against a temporary folder: read only, nothing is
// installed, no task is created, nothing runs as SYSTEM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { ExecResult, SshSession } from '../transport/ssh';
import { POWERSHELL_COMMAND, powershellInput } from '../transport/powershell';
import { HELPER_ROOT, helperOver } from './windows-helper';
import { WINDOWS_BASELINE_SERVICES } from './windows-patch';

const onWindows = process.platform === 'win32';
const encoded = POWERSHELL_COMMAND.split(' ').pop()!;

/** An SSH session that runs the app's PowerShell here, with the helper's folder moved to `root`. */
function localSession(root: string): SshSession {
  return {
    hostKey: 'SHA256:local',
    async exec(_command: string, opts: { stdin?: string; timeoutMs?: number } = {}): Promise<ExecResult> {
      const script = String(opts.stdin ?? '').split(HELPER_ROOT).join(root);
      const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { input: powershellInput(script), encoding: 'utf8', timeout: 90_000 });
      return { code: r.status, signal: null, stdout: r.stdout ?? '', stderr: r.stderr ?? '', truncated: false };
    },
    close() {},
  } as unknown as SshSession;
}

test('the poll returns the helper\'s log lines as plain text, quickly (D-169)', { skip: !onWindows && 'needs Windows PowerShell' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liminal-poll-'));
  try {
    for (const d of ['logs', 'running', 'done', 'inbox']) fs.mkdirSync(path.join(root, d));
    const lines = Array.from({ length: 8 }, (_, i) => `2026-11-25T22:27:51Z [info] Selected: update ${i + 1}`);
    fs.writeFileSync(path.join(root, 'logs', 'job1.log'), `${lines.join('\r\n')}\r\n`);
    fs.writeFileSync(path.join(root, 'running', 'job1.job.json'), '{}');
    const t0 = Date.now();
    const r = await helperOver(localSession(root)).poll('job1', 2);
    const ms = Date.now() - t0;
    assert.equal(r.state, 'running');
    // Before the fix each line came back as an object with PSPath, PSDrive and PSProvider, and
    // on the lab the poll did not finish within its 60 s.
    assert.deepEqual(r.log, lines.slice(2));
    assert.ok(ms < 30_000, `the poll took ${ms} ms`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a result written by a helper before 1.1.2 is still read: its helperVersion object becomes the version (D-169)', { skip: !onWindows && 'needs Windows PowerShell' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liminal-oldresult-'));
  try {
    for (const d of ['logs', 'running', 'done', 'inbox', 'bin']) fs.mkdirSync(path.join(root, d));
    fs.writeFileSync(path.join(root, 'bin', 'VERSION'), '1.1.1\r\n');
    // Exactly what runner.ps1 1.1.1 (and 1.0.0) did: $Version from Get-Content, the result at depth 6.
    const write = `$Version = (Get-Content '${path.join(root, 'bin', 'VERSION')}' | Select-Object -First 1); $r = [ordered]@{ state = 'failed'; exitCode = 1; installed = @('KB1'); failed = @('KB890830'); summary = '1 installed, 1 failed'; helperVersion = $Version }; $r | ConvertTo-Json -Depth 6 | Set-Content -Path '${path.join(root, 'done', 'job2.result.json')}' -Encoding UTF8`;
    const w = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', write], { encoding: 'utf8', timeout: 120_000 });
    assert.equal(w.status, 0, w.stderr);
    assert.ok(fs.statSync(path.join(root, 'done', 'job2.result.json')).size > 100_000, 'the old result is as bloated as on the lab');
    const r = await helperOver(localSession(root)).poll('job2', 0);
    assert.equal(r.state, 'done');
    assert.equal((r.result as unknown as { helperVersion?: unknown } | undefined)?.helperVersion, '1.1.1');
    assert.deepEqual(r.result?.failed, ['KB890830']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the Windows health baseline leaves out delayed and trigger-started services (D-173)', { skip: !onWindows && 'needs Windows PowerShell' }, () => {
  // Read only: lists this workstation's services.
  const script = `$b = ${WINDOWS_BASELINE_SERVICES}; $all = @(Get-CimInstance Win32_Service | Where-Object { $_.StartMode -eq 'Auto' -and $_.State -eq 'Running' }); [ordered]@{ baseline = $b; delayed = @($all | Where-Object { $_.DelayedAutoStart } | ForEach-Object { $_.Name }); triggered = @($all | Where-Object { Test-Path ("HKLM:\\SYSTEM\\CurrentControlSet\\Services\\" + $_.Name + "\\TriggerInfo") } | ForEach-Object { $_.Name }) } | ConvertTo-Json -Compress`;
  const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr);
  const { baseline, delayed, triggered } = JSON.parse(r.stdout) as { baseline: string[]; delayed: string[]; triggered: string[] };
  assert.ok(baseline.length > 0, 'some services start with the machine');
  assert.ok(delayed.length + triggered.length > 0, 'this machine runs delayed or trigger-started services, so the filter is tested');
  for (const s of [...delayed, ...triggered]) assert.equal(baseline.includes(s), false, `${s} starts late or on demand and must not be in the baseline`);
});

test('winget\'s framework packages go on PATH before it starts as SYSTEM, the newest of each (D-175)', { skip: !onWindows && 'needs Windows PowerShell' }, () => {
  // A WindowsApps folder laid out like lab-win's: App Installer and the packages its manifest names.
  const apps = fs.mkdtempSync(path.join(os.tmpdir(), 'liminal-apps-'));
  try {
    const ai = path.join(apps, 'Microsoft.DesktopAppInstaller_1.29.380.0_x64__8wekyb3d8bbwe');
    fs.mkdirSync(ai);
    fs.writeFileSync(path.join(ai, 'winget.exe'), '');
    fs.writeFileSync(path.join(ai, 'AppxManifest.xml'), '<?xml version="1.0" encoding="utf-8"?><Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"><Dependencies>'
      + '<PackageDependency Name="Microsoft.WindowsAppRuntime.1.8" MinVersion="8000.616.304.0" />'
      + '<PackageDependency Name="Microsoft.VCLibs.140.00.UWPDesktop" MinVersion="14.0.33728.0" /></Dependencies></Package>');
    for (const d of ['Microsoft.WindowsAppRuntime.1.8_8000.616.304.0_x64__8wekyb3d8bbwe', 'Microsoft.WindowsAppRuntime.1.8_8000.994.2142.0_x64__8wekyb3d8bbwe',
      'Microsoft.VCLibs.140.00.UWPDesktop_14.0.33728.0_x64__8wekyb3d8bbwe', 'Microsoft.VCLibs.140.00.UWPDesktop_14.0.33728.0_x86__8wekyb3d8bbwe']) fs.mkdirSync(path.join(apps, d));
    const runner = path.resolve(import.meta.dirname, '..', '..', '..', 'deploy', 'windows', 'helper', 'runner.ps1');
    const script = `. '${runner}'; $added = Add-WingetDependencies '${path.join(ai, 'winget.exe')}'; [ordered]@{ added = @($added | ForEach-Object { Split-Path -Leaf $_ }); pathStart = @($env:PATH.Split(';') | Select-Object -First 3 | ForEach-Object { Split-Path -Leaf $_ }) } | ConvertTo-Json -Compress`;
    const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', timeout: 90_000 });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout) as { added: string[]; pathStart: string[] };
    assert.deepEqual(out.added, ['Microsoft.WindowsAppRuntime.1.8_8000.994.2142.0_x64__8wekyb3d8bbwe', 'Microsoft.VCLibs.140.00.UWPDesktop_14.0.33728.0_x64__8wekyb3d8bbwe']);
    assert.deepEqual(out.pathStart, ['Microsoft.DesktopAppInstaller_1.29.380.0_x64__8wekyb3d8bbwe', ...out.added]);
  } finally {
    fs.rmSync(apps, { recursive: true, force: true });
  }
});

test('the runner reads its version as plain text (D-169)', { skip: !onWindows && 'needs Windows PowerShell' }, () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'liminal-runner-'));
  try {
    fs.mkdirSync(path.join(data, 'LiminalHelper', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(data, 'LiminalHelper', 'bin', 'VERSION'), '9.9.9\r\n');
    const runner = path.resolve(import.meta.dirname, '..', '..', '..', 'deploy', 'windows', 'helper', 'runner.ps1');
    // Dot-sourced, the runner only defines its functions and variables (as deploy/dev/helper-check.ps1 uses it).
    const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `. '${runner}'; $Version | ConvertTo-Json -Compress`], {
      encoding: 'utf8', timeout: 90_000, env: { ...process.env, ProgramData: data },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '"9.9.9"');
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
});
