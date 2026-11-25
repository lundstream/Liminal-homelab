// The pure parts of scripts and installs on Linux (item 16): the command lines, the
// package database answer, why a package manager failed, and where the parameters go.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpreterOf, packageCommand, parsePackageState, scriptCommand } from './linux-action';
import { failureLines } from './linux-patch';

test('why apt failed: its "E:" line, not "Reading package lists" (found in the real run)', () => {
  // The tail of the real run against the dev Debian container (item 16.3).
  const tail = [
    'Hit:1 http://deb.debian.org/debian trixie InRelease',
    'Reading package lists...',
    'Reading package lists...',
    'Building dependency tree...',
    'Reading state information...',
    'E: Unable to locate package liminal-no-such-package-mwvyeoab',
  ].join('\n');
  assert.equal(failureLines(tail), 'E: Unable to locate package liminal-no-such-package-mwvyeoab');
  assert.equal(failureLines('Error: Unable to find a match: nope\n'), 'Error: Unable to find a match: nope');
  assert.equal(failureLines('a\nb\nc\nd\ne\nf\n'), 'b | c | d | e | f');
});

test('package commands: apt keeps local configuration, dnf by name and version; nothing else reaches the shell', () => {
  assert.equal(packageCommand('apt', { kind: 'package', op: 'install', name: 'tree', version: null, timeoutSeconds: 60 }),
    'export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a && apt-get update -q && apt-get install -y -q -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold tree');
  assert.match(packageCommand('apt', { kind: 'package', op: 'install', name: 'tree', version: '2.2.1-1', timeoutSeconds: 60 }), / tree=2\.2\.1-1$/);
  assert.equal(packageCommand('apt', { kind: 'package', op: 'uninstall', name: 'tree', version: null, timeoutSeconds: 60 }), 'export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a && apt-get remove -y -q tree');
  assert.equal(packageCommand('dnf', { kind: 'package', op: 'install', name: 'htop', version: '3.3.0-1.fc41', timeoutSeconds: 60 }), 'dnf -y install htop-3.3.0-1.fc41');
  assert.equal(packageCommand('dnf', { kind: 'package', op: 'uninstall', name: 'htop', version: null, timeoutSeconds: 60 }), 'dnf -y remove htop');
  assert.throws(() => packageCommand('apt', { kind: 'package', op: 'install', name: 'tree; rm -rf /', version: null, timeoutSeconds: 60 }), /not a package name/);
  assert.throws(() => packageCommand('apt', { kind: 'package', op: 'install', name: 'tree', version: '$(id)', timeoutSeconds: 60 }), /not a package name/);
});

test('the package database answer: installed, not installed, candidate', () => {
  const apt = parsePackageState('##pm\napt\n##status\ninstall ok installed\t2.2.1-1\n##candidate\ntree:\n  Installed: 2.2.1-1\n  Candidate: 2.2.1-1\n');
  assert.deepEqual(apt, { pm: 'apt', installed: '2.2.1-1', candidate: '2.2.1-1' });
  const absent = parsePackageState('##pm\napt\n##status\n##candidate\ntree:\n  Installed: (none)\n  Candidate: 2.2.1-1\n');
  assert.deepEqual(absent, { pm: 'apt', installed: null, candidate: '2.2.1-1' });
  const removedConfig = parsePackageState('##pm\napt\n##status\ndeinstall ok config-files\t2.2.1-1\n##candidate\n');
  assert.equal(removedConfig.installed, null);
  const unknown = parsePackageState('##pm\napt\n##status\n##candidate\n');
  assert.equal(unknown.candidate, null);
  assert.deepEqual(parsePackageState('##pm\ndnf\n##status\n3.3.0-1.fc41\n##candidate\n'), { pm: 'dnf', installed: '3.3.0-1.fc41', candidate: null });
  assert.equal(parsePackageState('##pm\ndnf\n##status\npackage htop is not installed\n##candidate\n').installed, null);
});

test('a script: parameters only in a root-only file, the interpreter from its first line', () => {
  assert.deepEqual(interpreterOf('#!/usr/bin/env bash\necho'), { check: "command -v 'bash' >/dev/null 2>&1", label: 'bash' });
  assert.deepEqual(interpreterOf('#!/bin/bash -e\necho'), { check: "[ -x '/bin/bash' ]", label: '/bin/bash' });
  assert.equal(interpreterOf('echo hi'), null);
  const secret = "it's-a-$ecret";
  const r = scriptCommand('/var/lib/liminal-jobs/abc-action', {
    kind: 'script', language: 'sh', name: 's', version: 1, body: 'echo "$TOKEN"', expectedExitCodes: [0], timeoutSeconds: 30,
    params: [{ name: 'TOKEN', value: secret, secret: true }, { name: 'DAYS', value: '7', secret: false }],
  });
  assert.equal(r.command.includes(secret), false, 'never on the command line');
  assert.equal(r.display.includes(secret), false);
  const env = r.files.find((f) => f.name === 'params.env')!;
  assert.equal(env.content, "TOKEN='it'\\''s-a-$ecret'\nDAYS='7'\n");
  assert.match(r.command, /set -a; \. \/var\/lib\/liminal-jobs\/abc-action\/params\.env; set \+a; rm -f \/var\/lib\/liminal-jobs\/abc-action\/params\.env/);
  assert.match(r.command, /timeout -k 30 30 \/bin\/sh \/var\/lib\/liminal-jobs\/abc-action\/script/);
  const none = scriptCommand('/d', { kind: 'script', language: 'sh', name: 's', version: 1, body: '#!/bin/bash\nls', expectedExitCodes: [0], timeoutSeconds: 30, params: [] });
  assert.deepEqual(none.files.map((f) => f.name), ['script']);
  assert.match(none.command, /chmod 700 \/d\/script/);
  assert.match(none.command, /timeout -k 30 30 \/d\/script/);
});
