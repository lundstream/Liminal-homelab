// Integration test of the apt hold (item 18b) on the dev Debian container: the
// preferences file holdCommands writes must be accepted by real apt and pin the
// held version to priority -1, and removing the hold must remove the file.
// Changes only that container. Skipped unless LIMINAL_IT_SSH=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPair } from '../lib/sshkeys';
import { sshConnect } from '../transport/ssh';
import { holdCommands } from './linux-patch';

const enabled = process.env.LIMINAL_IT_SSH === '1';
const keysDir = path.resolve(import.meta.dirname, '..', '..', '..', '.dev', 'test-target');
const sudo = (cmd: string) => `if [ "$(id -u)" = 0 ]; then sh -c '${cmd}'; else sudo -n sh -c '${cmd}'; fi`;

test('real apt accepts the hold file and pins the held version to -1', { skip: !enabled && 'set LIMINAL_IT_SSH=1', timeout: 5 * 60_000 }, async () => {
  const pair = generateKeyPair('liminal-it-holds');
  fs.appendFileSync(path.join(keysDir, 'authorized_keys'), pair.publicKey + '\n');
  let hostKey = '';
  try {
    await sshConnect({ host: '127.0.0.1', port: 2222, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: null });
  } catch (e) {
    hostKey = (e as { hostKey: string }).hostKey;
  }
  const s = await sshConnect({ host: '127.0.0.1', port: 2222, username: 'liminal', privateKey: pair.privateKey, expectedHostKey: hostKey });
  try {
    const pkg = 'base-files';
    const v = (await s.exec(`dpkg-query -W -f='\${Version}' ${pkg}`)).stdout.trim();
    assert.ok(v, 'base-files is installed');

    const hold = holdCommands('apt', [{ name: pkg, version: v }]);
    const w = await s.exec(sudo(hold.before));
    assert.equal(w.code, 0, w.stderr);
    const policy = await s.exec(`apt-cache policy ${pkg}`);
    assert.equal(policy.code, 0, policy.stderr);
    // The version table lists the held version with priority -1.
    const line = policy.stdout.split('\n').find((l) => l.includes(v) && /\s-1\s*$/.test(l));
    assert.ok(line, `apt-cache policy does not show ${v} at priority -1:\n${policy.stdout}`);
    const check = await s.exec('apt-get -s -q dist-upgrade');
    assert.equal(check.code, 0, `apt rejects the preferences file: ${check.stderr}`);
    console.log(`  held ${pkg} ${v}: ${line.trim()}`);

    const release = holdCommands('apt', []);
    const r = await s.exec(sudo(release.before));
    assert.equal(r.code, 0, r.stderr);
    const gone = await s.exec('test -e /etc/apt/preferences.d/liminal-holds && echo present || echo absent');
    assert.equal(gone.stdout.trim(), 'absent');
  } finally {
    s.close();
  }
});
