// A scanner for tests: returns scripted vulnerabilities per image reference.
import type { ImageScanRequest, ImageScanResult, ScannedVuln, VulnScanner } from '../scanner/types';
import { PINNED_TRIVY_VERSION } from '../scanner/trivy';

export class FakeScanner implements VulnScanner {
  readonly id = 'trivy';
  readonly pinnedVersion = PINNED_TRIVY_VERSION;
  version = PINNED_TRIVY_VERSION;
  /** Vulnerabilities by repository ("docker.io/library/nginx"), applied to any digest. */
  readonly byRepo = new Map<string, ScannedVuln[]>();
  readonly scanned: string[] = [];
  failFor = new Set<string>();

  async installedVersion() {
    return this.version;
  }

  async scanImage(req: ImageScanRequest): Promise<ImageScanResult> {
    this.scanned.push(req.ref);
    const repo = req.ref.split('@')[0];
    if (this.failFor.has(repo)) throw new Error('Trivy failed (exit 1): MANIFEST_UNKNOWN');
    return { vulnerabilities: (this.byRepo.get(repo) ?? []).map((v) => ({ ...v })) };
  }
}
