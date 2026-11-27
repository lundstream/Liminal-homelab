// Item 44 (D-206): the demo's image scanner. It answers from a fixed list instead of running Trivy
// (the demo starts no program), so the Findings page has something to show. It has no scan of the
// app's own image: Settings, This app says so instead of inventing a result.
import type { ImageScanRequest, ImageScanResult, ScannedVuln, VulnScanner } from '../scanner/types';
import { PINNED_TRIVY_VERSION } from '../scanner/trivy';

const v = (vulnId: string, pkg: string, installedVersion: string, fixedVersion: string | null, severity: ScannedVuln['severity'], title: string): ScannedVuln => ({
  vulnId, pkg, installedVersion, fixedVersion, severity, title, status: fixedVersion ? 'fixed' : 'affected',
});

/** Pretend findings by image repository. The ids are made up, with the impossible year 0000, so none is a real CVE. */
const BY_REPO: Record<string, ScannedVuln[]> = {
  'docker.io/library/nginx': [
    v('CVE-0000-0101', 'libexpat1', '2.7.1-2', '2.7.1-2+deb13u1', 'HIGH', 'expat: demo finding, a crafted document exhausts memory'),
    v('CVE-0000-0102', 'libxml2', '2.12.7+dfsg-3', null, 'MEDIUM', 'libxml2: demo finding, no fix published yet'),
  ],
  'ghcr.io/home-assistant/home-assistant': [
    v('CVE-0000-0201', 'aiohttp', '3.12.13', '3.12.15', 'MEDIUM', 'aiohttp: demo finding, request smuggling in the parser'),
  ],
  'docker.io/eclipse-mosquitto': [
    v('CVE-0000-0301', 'mosquitto', '2.0.20', '2.0.22', 'HIGH', 'mosquitto: demo finding, a broker crash on a malformed packet'),
  ],
};

export class DemoScanner implements VulnScanner {
  readonly id = 'trivy';
  readonly pinnedVersion = PINNED_TRIVY_VERSION;

  async installedVersion() {
    return PINNED_TRIVY_VERSION;
  }

  async scanImage(req: ImageScanRequest): Promise<ImageScanResult> {
    const repo = req.ref.split('@')[0];
    return { vulnerabilities: (BY_REPO[repo] ?? []).map((x) => ({ ...x })) };
  }
}
