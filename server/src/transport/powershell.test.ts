// D-166, found when the app installed the Windows helper on the lab's Windows Server 2025.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { POWERSHELL_COMMAND, PowerShellError, powershellInput, readablePowerShellText } from './powershell';

// What the failed install printed on stderr, as PowerShell 5.1 sent it over SSH.
const CLIXML = '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T></TN><MS><I64 N="SourceId">1</I64><PR N="Record"><AV>Preparing modules for first use.</AV></PR></MS></Obj>'
  + '<S S="Error">Split-Path : Cannot bind argument to parameter \'Path\' because it is null._x000D__x000A_</S><S S="Error">At line:15 char:30_x000D__x000A_</S><S S="Error">+   $here = Split-Path -Parent $MyInvocation.MyCommand.Path_x000D__x000A_</S><S S="Warning">disk &amp; &lt;C:&gt; is &quot;fine&quot;</S></Objs>';

test('PowerShell\'s CLIXML error stream reads as plain lines in errors and job logs (D-166)', () => {
  assert.equal(readablePowerShellText(CLIXML), "Split-Path : Cannot bind argument to parameter 'Path' because it is null.\nAt line:15 char:30\n+   $here = Split-Path -Parent $MyInvocation.MyCommand.Path\nWarning: disk & <C:> is \"fine\"");
  assert.equal(readablePowerShellText('plain text\r\nstays'), 'plain text\r\nstays');
  const err = new PowerShellError('Windows helper: install', { code: 1, signal: null, stdout: '', stderr: CLIXML, truncated: false });
  assert.doesNotMatch(err.message, /CLIXML|<Objs|_x000D_/);
  assert.match(err.message, /stderr:\nSplit-Path : Cannot bind argument/);
});

test('install.ps1 can run again over an earlier install: the files keep their permissions (D-176)', { skip: process.platform !== 'win32' && 'needs Windows PowerShell' }, () => {
  // The script's own ACL lines, run twice on a temporary folder as an update does. To run
  // without elevation, SYSTEM and Administrators are replaced by this user's SID; nothing else changes.
  const install = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', '..', 'deploy', 'windows', 'helper', 'install.ps1'), 'utf8');
  const acl = install.slice(install.indexOf('# BEGIN acl'), install.indexOf('# END acl'));
  assert.ok(acl.includes('icacls.exe'), 'install.ps1 has its ACL block');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liminal-acl-'));
  try {
    const script = [
      '$ErrorActionPreference = "Stop"',
      `$Root = '${root}'`,
      '$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
      'New-Item -ItemType Directory -Force -Path (Join-Path $Root "bin") | Out-Null',
      `$acl = @'\n${acl}\n'@ -replace 'S-1-5-18', $me -replace 'S-1-5-32-544', $me`,
      // First install: then the runner is written; the update runs the ACL lines again and writes it again.
      'Invoke-Expression $acl; Set-Content -Path (Join-Path $Root "bin\\runner.ps1") -Value "v1"',
      'Invoke-Expression $acl; Set-Content -Path (Join-Path $Root "bin\\runner.ps1") -Value "v2"',
      '(Get-Content (Join-Path $Root "bin\\runner.ps1")) + " " + @((Get-Acl (Join-Path $Root "bin\\runner.ps1")).Access).Count',
    ].join('\r\n');
    const file = path.join(os.tmpdir(), `liminal-acl-${process.pid}.ps1`);
    fs.writeFileSync(file, script);
    const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 90_000 });
    fs.rmSync(file, { force: true });
    assert.equal(r.status, 0, readablePowerShellText(r.stderr));
    assert.match(r.stdout.trim(), /^v2 [1-9]/, 'the update wrote the runner, and the file has access entries');
  } finally {
    spawnSync('icacls.exe', [root, '/reset', '/T', '/C', '/Q']);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** Runs the app's bootstrap in this workstation's powershell.exe, writes `input`, and leaves stdin open unless told to close it. */
function bootstrapRun(input: string, closeStdin: boolean): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  const encoded = POWERSHELL_COMMAND.split(' ').pop()!;
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded]);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { timedOut = true; p.kill(); }, 45_000);
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
    p.stdin.write(Buffer.from(input, 'utf8'));
    if (closeStdin) p.stdin.end();
  });
}

test('the bootstrap runs a large script without waiting for the end of its input (item 29, D-184)', { skip: process.platform !== 'win32' && 'needs Windows PowerShell' }, async () => {
  // On the lab, Windows OpenSSH sometimes never passed the end of the 38 KB helper install on to
  // PowerShell, which read stdin to its end and waited until the app's timeout. With stdin left
  // open here, the old bootstrap waits the same way.
  const blob = 'x'.repeat(40_000);
  const script = `$blob = '${blob}'\nWrite-Output ("length=" + $blob.Length + " name=Ölandsgården")\n`;
  const r = await bootstrapRun(powershellInput(script), false);
  assert.equal(r.timedOut, false, 'PowerShell ran the script although stdin stayed open');
  assert.equal(r.code, 0, readablePowerShellText(r.stderr));
  assert.match(r.stdout, /length=40000 name=Ölandsgården/);
  // Input that ends before the announced length is refused with a sentence, not waited on.
  const short = await bootstrapRun(powershellInput(script).slice(0, 2000), true);
  assert.equal(short.code, 97);
  assert.match(readablePowerShellText(short.stderr), /The script arrived incomplete: \d+ of \d+ characters/);
  // Input that ends before the length line ran an empty script and exited 0 (found in review).
  const empty = await bootstrapRun('', true);
  assert.equal(empty.code, 97);
  assert.match(readablePowerShellText(empty.stderr), /The script arrived without its length/);
});

test('install.ps1 finds the runner the app sets before it, through the app\'s own bootstrap (D-166)', { skip: process.platform !== 'win32' && 'needs Windows PowerShell' }, () => {
  // Only the part of install.ps1 before it creates anything: read only, nothing installed.
  const install = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', '..', 'deploy', 'windows', 'helper', 'install.ps1'), 'utf8');
  const head = install.slice(0, install.indexOf("foreach ($d in 'bin'"));
  assert.ok(head.includes('RunnerContent'), 'the head of install.ps1 decides where the runner comes from');
  const script = `$RunnerContent = 'the runner'\n$HelperVersion = '9.9.9'\n${head}\nWrite-Output "runner=$RunnerContent version=$HelperVersion"\n`;
  const encoded = POWERSHELL_COMMAND.split(' ').pop()!;
  const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { input: powershellInput(script), encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, readablePowerShellText(r.stderr));
  assert.match(r.stdout, /runner=the runner version=9\.9\.9/);
});
