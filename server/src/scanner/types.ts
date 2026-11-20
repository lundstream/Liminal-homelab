// The vulnerability scanner sits behind this interface; Trivy is the default
// implementation (scanner/trivy.ts). Liminal does not contain a CVE engine.
import type { Severity } from '../db/schema';

export interface ImageScanRequest {
  /** Fully qualified, pinned to the running digest: "docker.io/library/nginx@sha256:..." */
  ref: string;
  /** Platform of the Docker host, e.g. "linux/amd64". */
  platform: string | null;
}

export interface ScannedVuln {
  vulnId: string;
  pkg: string;
  installedVersion: string | null;
  fixedVersion: string | null;
  severity: Severity;
  title: string | null;
  /** Scanner status, e.g. fixed, affected, will_not_fix. */
  status: string | null;
}

export interface ImageScanResult {
  vulnerabilities: ScannedVuln[];
}

export interface VulnScanner {
  readonly id: string;
  /** The version that must be installed (pinned); scans refuse to run on a mismatch. */
  readonly pinnedVersion: string;
  installedVersion(): Promise<string>;
  scanImage(req: ImageScanRequest): Promise<ImageScanResult>;
}

const ORDER: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
export const severityRank = (s: Severity) => ORDER.indexOf(s);

/** Maps vendor severities (MSRC, Red Hat, Trivy) to one scale. */
export function normaliseSeverity(s: string | null | undefined): Severity {
  switch ((s ?? '').trim().toLowerCase()) {
    case 'critical':
      return 'CRITICAL';
    case 'high':
    case 'important':
      return 'HIGH';
    case 'medium':
    case 'moderate':
      return 'MEDIUM';
    case 'low':
      return 'LOW';
    default:
      return 'UNKNOWN';
  }
}
