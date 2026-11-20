// Integration test with the real, pinned Trivy from the production image.
// Skipped unless LIMINAL_IT_TRIVY=1. Needs `docker build -t liminal-homelab:local .`
// and internet access (Trivy downloads its database and the image manifest).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TrivyScanner, PINNED_TRIVY_VERSION } from './trivy';

const enabled = process.env.LIMINAL_IT_TRIVY === '1';
const command = 'docker run --rm -u 0 -v liminal-dev-trivy-cache:/cache --entrypoint /usr/local/bin/trivy liminal-homelab:local';

test('real Trivy: pinned version, scans an image by digest', { skip: !enabled && 'set LIMINAL_IT_TRIVY=1', timeout: 20 * 60_000 }, async () => {
  const scanner = new TrivyScanner(command, '/cache');
  assert.equal(await scanner.installedVersion(), PINNED_TRIVY_VERSION);
  const res = await scanner.scanImage({
    ref: 'docker.io/library/nginx@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10',
    platform: 'linux/amd64',
  });
  assert.ok(Array.isArray(res.vulnerabilities));
  const bySev = res.vulnerabilities.reduce<Record<string, number>>((acc, v) => ({ ...acc, [v.severity]: (acc[v.severity] ?? 0) + 1 }), {});
  console.log(`  nginx:1.27-alpine: ${res.vulnerabilities.length} vulnerabilities ${JSON.stringify(bySev)}, with fix: ${res.vulnerabilities.filter((v) => v.fixedVersion).length}`);
  assert.ok(res.vulnerabilities.every((v) => /^(CVE|GHSA|ALAS|DLA|DSA|RUSTSEC|GO)-/.test(v.vulnId) || v.vulnId.length > 3));
});
