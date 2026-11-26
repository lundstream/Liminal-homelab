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

/** A finding in the app's own image (item 38), with where it is: the OS or a dependency. */
export interface SelfVuln extends ScannedVuln {
  /** Trivy's result class and type: "debian" (the OS), "node-pkg" (npm), "gobinary" (Trivy itself). */
  type: string;
  target: string;
}

export interface SelfScanResult {
  vulnerabilities: SelfVuln[];
  /** When the vulnerability database used was built, as the scanner says; null if it cannot tell. */
  dbUpdatedAt: string | null;
}

export interface VulnScanner {
  readonly id: string;
  /** The version that must be installed (pinned); scans refuse to run on a mismatch. */
  readonly pinnedVersion: string;
  installedVersion(): Promise<string>;
  scanImage(req: ImageScanRequest): Promise<ImageScanResult>;
  /**
   * Item 38: the app's own file system (its image as it runs: the OS packages and the npm
   * dependencies), offline, with the database the image scans already keep; never downloads.
   */
  scanSelf?(): Promise<SelfScanResult>;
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
