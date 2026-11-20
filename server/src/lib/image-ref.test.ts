import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestFor, familiarName, parseImageRef } from './image-ref';

test('image references normalise like Docker', () => {
  assert.deepEqual(parseImageRef('nginx'), { registry: 'docker.io', repository: 'library/nginx', tag: 'latest', digest: null });
  assert.deepEqual(parseImageRef('portainer/portainer-ce:2.21.4'), { registry: 'docker.io', repository: 'portainer/portainer-ce', tag: '2.21.4', digest: null });
  assert.deepEqual(parseImageRef('ghcr.io/home-assistant/home-assistant:stable'), { registry: 'ghcr.io', repository: 'home-assistant/home-assistant', tag: 'stable', digest: null });
  assert.deepEqual(parseImageRef('localhost:5000/app@sha256:abc'), { registry: 'localhost:5000', repository: 'app', tag: null, digest: 'sha256:abc' });
  assert.deepEqual(parseImageRef('nginx:1.27@sha256:def'), { registry: 'docker.io', repository: 'library/nginx', tag: '1.27', digest: 'sha256:def' });
  assert.equal(parseImageRef('registry-1.docker.io/library/redis:7').registry, 'docker.io');
});

test('familiar names and digest lookup', () => {
  assert.equal(familiarName(parseImageRef('nginx')), 'nginx:latest');
  assert.equal(familiarName(parseImageRef('ghcr.io/a/b:1')), 'ghcr.io/a/b:1');
  const ref = parseImageRef('nginx:1.27');
  assert.equal(digestFor(ref, ['redis@sha256:111', 'nginx@sha256:222']), 'sha256:222');
  assert.equal(digestFor(ref, []), null);
});
