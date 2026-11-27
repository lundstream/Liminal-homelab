// A scanner for tests: returns scripted vulnerabilities per image reference.
import type { ImageScanRequest, ImageScanResult, ScannedVuln, SelfScanResult, VulnScanner } from '../scanner/types';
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

  /** Item 38: what a scan of the app's own file system returns, or the error it fails with. */
  self: SelfScanResult | Error = { vulnerabilities: [], dbUpdatedAt: null };
  selfScans = 0;
  async scanSelf(): Promise<SelfScanResult> {
    this.selfScans++;
    if (this.self instanceof Error) throw this.self;
    return { ...this.self, vulnerabilities: this.self.vulnerabilities.map((v) => ({ ...v })) };
  }

  async scanImage(req: ImageScanRequest): Promise<ImageScanResult> {
    this.scanned.push(req.ref);
    const repo = req.ref.split('@')[0];
    if (this.failFor.has(repo)) throw new Error('Trivy failed (exit 1): MANIFEST_UNKNOWN');
    return { vulnerabilities: (this.byRepo.get(repo) ?? []).map((v) => ({ ...v })) };
  }
}
