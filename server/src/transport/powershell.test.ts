// D-166, found when the app installed the Windows helper on the lab's Windows Server 2025.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { POWERSHELL_COMMAND, PowerShellError, readablePowerShellText } from './powershell';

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

test('install.ps1 finds the runner the app sets before it, through the app\'s own bootstrap (D-166)', { skip: process.platform !== 'win32' && 'needs Windows PowerShell' }, () => {
  // Only the part of install.ps1 before it creates anything: read only, nothing installed.
  const install = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', '..', 'deploy', 'windows', 'helper', 'install.ps1'), 'utf8');
  const head = install.slice(0, install.indexOf("foreach ($d in 'bin'"));
  assert.ok(head.includes('RunnerContent'), 'the head of install.ps1 decides where the runner comes from');
  const script = `$RunnerContent = 'the runner'\n$HelperVersion = '9.9.9'\n${head}\nWrite-Output "runner=$RunnerContent version=$HelperVersion"\n`;
  const encoded = POWERSHELL_COMMAND.split(' ').pop()!;
  const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { input: script, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, readablePowerShellText(r.stderr));
  assert.match(r.stdout, /runner=the runner version=9\.9\.9/);
});
