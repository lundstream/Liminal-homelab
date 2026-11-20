import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorMessage } from './log';

test('database errors are logged without their query parameters', () => {
  const err = Object.assign(new Error('Failed query: insert into "credentials" values ($1)\nparams: v1.SECRET-SEALED-VALUE'), {
    name: 'DrizzleQueryError',
    cause: new Error('relation "credentials" does not exist'),
  });
  const msg = errorMessage(err);
  assert.match(msg, /relation "credentials" does not exist/);
  assert.equal(msg.includes('SECRET'), false);
  assert.equal(msg.includes('params'), false);
});
