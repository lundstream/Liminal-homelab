// Container health wording (item 19): a stopped container says how it ended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runningDetail } from './docker-update';

test('a container that is not running names its exit code and Docker error', () => {
  assert.equal(runningDetail({ Running: true, Status: 'running' }), 'running');
  assert.equal(runningDetail({ Running: false, Status: 'exited', ExitCode: 3 }), 'exited (exit code 3)');
  assert.equal(runningDetail({ Running: false, Status: 'created', ExitCode: 127, Error: 'exec: "app": executable file not found in $PATH' }),
    'created (exit code 127): exec: "app": executable file not found in $PATH');
  assert.equal(runningDetail({ Running: false, Status: 'exited' }), 'exited');
});
