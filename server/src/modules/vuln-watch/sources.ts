// What the vulnerability watch reads from its two sources, as pure functions (item 32): the
// NVD's CVE API 2.0 and CISA's catalogue of known exploited vulnerabilities. Ideas taken from the
// owner's earlier project SecurityDashboard (decisions D-188): periods fetched one by one with a
// ledger of what is complete, the NVD's 5-requests-in-30-seconds limit kept by spacing requests,
// the CVSS fallback chain (here newest version first and NVD's own "Primary" score first), and
// the KEV catalogue as a set by CVE id counted by the day it was added. Unlike it: rejected CVEs
// are dropped, and a CVE without a score has no severity rather than an invented one.

export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export const SEVERITIES: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
export const CVE_ID = /^CVE-\d{4}-\d{4,}$/;

/** The NVD's CVE API, relative to the endpoint the owner confirmed (https://services.nvd.nist.gov). */
export const NVD_PATH = '/rest/json/cves/2.0';
/** CISA's catalogue, relative to https://www.cisa.gov. */
export const KEV_PATH = '/sites/default/files/feeds/known_exploited_vulnerabilities.json';

/** One week, Monday 00:00 to Sunday 23:59:59.999 UTC. */
export interface Week {
  /** Its Monday, "2026-11-23". */
  start: string;
  /** Its Sunday. */
  end: string;
}

const DAY = 86_400_000;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The last `count` weeks up to and including the one `now` is in, oldest first. */
export function lastWeeks(now: Date, count: number): Week[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
  return Array.from({ length: count }, (_, i) => {
    const s = monday - (count - 1 - i) * 7 * DAY;
    return { start: ymd(s), end: ymd(s + 6 * DAY) };
  });
}

/** How many CVEs were published in a week, all or of one severity (CVSS v3, as NVD filters it). */
export function countPath(w: Week, severity?: Severity): string {
  const q = new URLSearchParams({ pubStartDate: `${w.start}T00:00:00.000`, pubEndDate: `${w.end}T23:59:59.999`, resultsPerPage: '1', startIndex: '0' });
  if (severity) q.set('cvssV3Severity', severity);
  return `${NVD_PATH}?${q.toString().replace(/%3A/g, ':')}`;
}

export const cvePath = (id: string) => `${NVD_PATH}?cveId=${encodeURIComponent(id)}`;

/** `totalResults` of a count query. */
export function parseCount(text: string): number {
  const j = JSON.parse(text) as { totalResults?: unknown };
  if (typeof j.totalResults !== 'number') throw new Error('The NVD answered without totalResults');
  return j.totalResults;
}

export interface CveInfo {
  id: string;
  /** null: no CVSS score yet (often for a few days after publication). */
  severity: Severity | null;
  score: number | null;
  cvssVersion: string | null;
  published: string | null;
  /** The first sentence of the English description, at most 200 characters. */
  summary: string;
  rejected: boolean;
}

interface NvdMetric { type?: string; cvssData?: { baseScore?: number; baseSeverity?: string; version?: string }; baseSeverity?: string }
interface NvdCve {
  id: string;
  published?: string;
  vulnStatus?: string;
  descriptions?: Array<{ lang: string; value: string }>;
  metrics?: Record<string, NvdMetric[] | undefined>;
}

/** The first sentence of a description, short enough for one line. */
export function firstSentence(text: string, max = 200): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  const s = m && m[1].length >= 20 ? m[1] : t;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** One CVE from a `cveId=` answer; null when the NVD does not know it. */
export function parseCve(text: string): CveInfo | null {
  const j = JSON.parse(text) as { vulnerabilities?: Array<{ cve: NvdCve }> };
  const cve = j.vulnerabilities?.[0]?.cve;
  if (!cve) return null;
  let severity: Severity | null = null;
  let score: number | null = null;
  let version: string | null = null;
  for (const key of ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30', 'cvssMetricV2']) {
    const list = cve.metrics?.[key];
    if (!list?.length) continue;
    const m = list.find((x) => x.type === 'Primary') ?? list[0];
    const sev = String(m.cvssData?.baseSeverity ?? m.baseSeverity ?? '').toUpperCase();
    if (!SEVERITIES.includes(sev as Severity)) continue;
    severity = sev as Severity;
    score = typeof m.cvssData?.baseScore === 'number' ? m.cvssData.baseScore : null;
    version = m.cvssData?.version ?? key.replace('cvssMetricV', '').replace(/^(\d)(\d)$/, '$1.$2');
    break;
  }
  const en = cve.descriptions?.find((d) => d.lang === 'en')?.value ?? '';
  return {
    id: cve.id,
    severity, score, cvssVersion: version,
    published: cve.published ? `${cve.published.slice(0, 19)}Z` : null,
    summary: firstSentence(en),
    rejected: cve.vulnStatus === 'Rejected' || /^\*\* REJECT \*\*/.test(en),
  };
}

export interface KevEntry { dateAdded: string; name: string; ransomware: boolean }

/** CISA's catalogue as a map from CVE id to when it was added. */
export function parseKev(text: string): { version: string | null; entries: Record<string, KevEntry> } {
  const j = JSON.parse(text) as { catalogVersion?: string; vulnerabilities?: Array<{ cveID?: string; dateAdded?: string; vulnerabilityName?: string; knownRansomwareCampaignUse?: string }> };
  if (!Array.isArray(j.vulnerabilities)) throw new Error('The catalogue has no vulnerabilities list');
  const entries: Record<string, KevEntry> = {};
  for (const v of j.vulnerabilities) {
    if (!v.cveID || !CVE_ID.test(v.cveID) || !v.dateAdded) continue;
    entries[v.cveID] = { dateAdded: v.dateAdded.slice(0, 10), name: (v.vulnerabilityName ?? '').slice(0, 160), ransomware: v.knownRansomwareCampaignUse === 'Known' };
  }
  return { version: j.catalogVersion ?? null, entries };
}

export const SEVERITY_RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };
