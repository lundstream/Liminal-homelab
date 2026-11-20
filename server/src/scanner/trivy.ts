// Trivy as the image scanner. The binary is installed in the app image at a
// pinned version with a verified checksum (Dockerfile, decisions D-018). Images
// are scanned straight from their registry by digest; nothing is pulled onto the
// Docker hosts and no target is contacted.
import { spawn } from 'node:child_process';
import type { ImageScanRequest, ImageScanResult, ScannedVuln, VulnScanner } from './types';
import { normaliseSeverity } from './types';

export const PINNED_TRIVY_VERSION = '0.76.2';

interface TrivyReport {
  Results?: Array<{
    Target: string;
    Vulnerabilities?: Array<{
      VulnerabilityID: string;
      PkgName: string;
      InstalledVersion?: string;
      FixedVersion?: string;
      Severity?: string;
      Title?: string;
      Status?: string;
    }>;
  }>;
}

export function parseTrivyReport(json: string): ImageScanResult {
  const report = JSON.parse(json) as TrivyReport;
  const vulns: ScannedVuln[] = [];
  for (const r of report.Results ?? []) {
    for (const v of r.Vulnerabilities ?? []) {
      vulns.push({
        vulnId: v.VulnerabilityID,
        pkg: v.PkgName,
        installedVersion: v.InstalledVersion ?? null,
        fixedVersion: v.FixedVersion || null,
        severity: normaliseSeverity(v.Severity),
        title: v.Title ?? null,
        status: v.Status ?? null,
      });
    }
  }
  return { vulnerabilities: vulns };
}

function run(cmd: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const [exe, ...args] = cmd;
    const p = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => err.push(d));
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      reject(new Error(`scanner timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`scanner could not start (${e.message}); is Trivy installed?`));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    });
  });
}

export class TrivyScanner implements VulnScanner {
  readonly id = 'trivy';
  readonly pinnedVersion = PINNED_TRIVY_VERSION;
  private readonly base: string[];

  /**
   * @param command the trivy executable, or a command prefix such as a
   *   `docker run ... liminal-homelab:local` line in development.
   */
  constructor(command: string, private readonly cacheDir: string) {
    this.base = command.trim().split(/\s+/);
  }

  async installedVersion(): Promise<string> {
    const r = await run([...this.base, '--version'], 30_000);
    const m = /Version:\s*(\S+)/.exec(r.stdout);
    if (!m) throw new Error(`could not read the Trivy version: ${(r.stderr || r.stdout).slice(0, 200)}`);
    return m[1];
  }

  async scanImage(req: ImageScanRequest): Promise<ImageScanResult> {
    const args = [
      'image', '--quiet', '--format', 'json', '--scanners', 'vuln', '--no-progress',
      '--cache-dir', this.cacheDir, '--timeout', '15m', '--image-src', 'remote',
    ];
    if (req.platform) args.push('--platform', req.platform);
    args.push(req.ref);
    const r = await run([...this.base, ...args], 20 * 60_000);
    if (r.code !== 0) throw new Error(`Trivy failed (exit ${r.code}): ${r.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400)}`);
    return parseTrivyReport(r.stdout);
  }
}
