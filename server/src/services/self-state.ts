// Item 38: the app's own patch state, shown as openly as a guest's. What runs (version, commit,
// the image digests of its containers as deploy/update.sh recorded them), when its own image was
// last scanned with the bundled Trivy, and what that scan found, by severity; and, as for guests,
// said plainly when the scan is stale, failed, or used an old database.
import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { settings, type Severity } from '../db/schema';
import { VERSION } from '../config';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { redactSecrets } from '../lib/redact';
import { severityRank } from '../scanner/types';
import type { SelfVuln } from '../scanner/types';

const SCAN_KEY = 'self.scan';
const DAY = 86400_000;
/** A scan older than this is stale; the background scans once a day. */
export const SCAN_STALE_MS = 2 * DAY;
/** Trivy's database is rebuilt every few hours; older than this, new CVEs are missing. */
export const DB_STALE_MS = 7 * DAY;
const SEVERITIES: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];

export interface RunningContainer { service: string; name: string; image: string; imageId: string; repoDigests: string[]; started: string | null }
export interface RunningRecord { writtenAt: string; commit: string | null; containers: RunningContainer[] }

interface StoredScan {
  at: string;
  ok: boolean;
  error: string | null;
  dbUpdatedAt: string | null;
  vulns: SelfVuln[];
  /** When the last scan failed: the last one that worked, so its findings stay visible with their date. */
  lastGood: { at: string; dbUpdatedAt: string | null; vulns: SelfVuln[] } | null;
}

export type Counts = Record<Severity, number>;
export interface SelfState {
  version: string;
  commit: string | null;
  builtAt: string | null;
  running: RunningRecord | null;
  /** Why the record of the running containers may not be this build's, if it may not. */
  runningNote: string | null;
  scanning: boolean;
  scan: {
    at: string; ok: boolean; error: string | null; dbUpdatedAt: string | null; stale: boolean; dbStale: boolean;
    /** The findings shown: this scan's, or after a failed scan the last good one's (`from`). */
    from: string | null;
    counts: Counts; byPlace: Record<'os' | 'dependencies' | 'other', Counts>; withFix: { critical: number; high: number };
    findings: Array<SelfVuln & { place: 'os' | 'dependencies' | 'other' }>;
  } | null;
  verdict: { tone: 'ok' | 'warn' | 'bad'; headline: string; detail: string };
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length < 600;

/** The record update.sh writes after it started the containers; anything malformed is ignored. */
export function readRunning(file: string): RunningRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (!r || typeof r !== 'object' || !isStr(r.writtenAt) || !Array.isArray(r.containers)) return null;
  const containers = (r.containers as unknown[]).slice(0, 20).flatMap((c) => {
    const x = c as Record<string, unknown>;
    if (!x || !isStr(x.service) || !isStr(x.image) || !isStr(x.imageId)) return [];
    return [{
      service: x.service, name: isStr(x.name) ? x.name : x.service, image: x.image, imageId: x.imageId,
      repoDigests: Array.isArray(x.repoDigests) ? (x.repoDigests as unknown[]).filter(isStr).slice(0, 5) : [],
      started: isStr(x.started) ? x.started : null,
    }];
  });
  return { writtenAt: r.writtenAt, commit: isStr(r.commit) && /^[0-9a-f]{7,40}$/.test(r.commit) ? r.commit : null, containers };
}

async function readScan(ctx: Pick<AppContext, 'db'>): Promise<StoredScan | null> {
  const [row] = await ctx.db.select().from(settings).where(eq(settings.key, SCAN_KEY));
  return (row?.value as StoredScan | undefined) ?? null;
}
async function writeScan(ctx: Pick<AppContext, 'db' | 'clock'>, value: StoredScan) {
  await ctx.db.insert(settings).values({ key: SCAN_KEY, value: value as object, updatedBy: null, updatedAt: ctx.clock.now() })
    .onConflictDoUpdate({ target: settings.key, set: { value: value as object, updatedAt: ctx.clock.now() } });
}

let running: Promise<void> | null = null;

/** One scan of the app's own image (offline); a second request while one runs waits for it. */
export async function scanSelf(ctx: AppContext, userId: string | null): Promise<void> {
  if (running) return running;
  running = (async () => {
    const prev = await readScan(ctx);
    const at = ctx.clock.now().toISOString();
    try {
      if (!ctx.scanner.scanSelf) throw new Error('This scanner cannot scan the app itself');
      const r = await ctx.scanner.scanSelf();
      await writeScan(ctx, { at, ok: true, error: null, dbUpdatedAt: r.dbUpdatedAt, vulns: r.vulnerabilities.slice(0, 3000), lastGood: null });
      ctx.log.info('own image scanned', { findings: r.vulnerabilities.length });
    } catch (err) {
      const lastGood = prev?.ok ? { at: prev.at, dbUpdatedAt: prev.dbUpdatedAt, vulns: prev.vulns } : prev?.lastGood ?? null;
      await writeScan(ctx, { at, ok: false, error: redactSecrets(errorMessage(err)).slice(0, 600), dbUpdatedAt: null, vulns: [], lastGood });
      ctx.log.warn('own image scan failed', { err: errorMessage(err) });
    }
    if (userId) await audit(ctx, { userId, action: 'self.scan', subjectType: 'settings', subjectId: null, details: {} });
  })()
    // Never rejects: it runs in the background, and an unhandled rejection would end the process with
    // every job in it (found in review: a database error here escaped).
    .catch((err: unknown) => { ctx.log.warn('own image scan could not be recorded', { err: errorMessage(err) }); })
    .finally(() => { running = null; });
  return running;
}

/** The background asks this every few hours: scan when the last scan (good or not) is a day old. */
export async function selfScanDue(ctx: AppContext): Promise<boolean> {
  const s = await readScan(ctx);
  return !s || ctx.clock.now().getTime() - Date.parse(s.at) >= DAY;
}

const zero = (): Counts => ({ CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 });
const place = (type: string): 'os' | 'dependencies' | 'other' =>
  ['debian', 'ubuntu', 'alpine', 'redhat', 'rocky', 'alma', 'wolfi'].includes(type) ? 'os' : ['node-pkg', 'npm', 'yarn', 'pnpm'].includes(type) ? 'dependencies' : 'other';
const days = (ms: number) => Math.max(1, Math.round(ms / DAY));

export async function selfState(ctx: AppContext): Promise<SelfState> {
  const now = ctx.clock.now().getTime();
  const { commit, builtAt } = ctx.cfg.build;
  const rec = readRunning(ctx.cfg.runningStateFile);
  let runningNote: string | null = null;
  if (!rec) runningNote = 'Not recorded: deploy/update.sh writes it when it starts the containers (an install from before this version has no record until its next update)';
  else if (commit && rec.commit && rec.commit !== commit) runningNote = `Recorded by an update for commit ${rec.commit.slice(0, 7)}, while this image was built from ${commit.slice(0, 7)}: the digests may be an earlier update's`;
  const stored = await readScan(ctx);
  let scan: SelfState['scan'] = null;
  if (stored) {
    const shown = stored.ok ? { at: stored.at, dbUpdatedAt: stored.dbUpdatedAt, vulns: stored.vulns } : stored.lastGood;
    const counts = zero();
    const byPlace = { os: zero(), dependencies: zero(), other: zero() };
    const withFix = { critical: 0, high: 0 };
    // One row per CVE and package: Trivy reports a package once per path it is found in.
    const seen = new Set<string>();
    const findings: NonNullable<SelfState['scan']>['findings'] = [];
    for (const v of shown?.vulns ?? []) {
      const k = `${v.vulnId}|${v.pkg}|${v.installedVersion}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const p = place(v.type);
      counts[v.severity]++;
      byPlace[p][v.severity]++;
      if (v.fixedVersion && v.severity === 'CRITICAL') withFix.critical++;
      if (v.fixedVersion && v.severity === 'HIGH') withFix.high++;
      findings.push({ ...v, place: p });
    }
    findings.sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || Number(!a.fixedVersion) - Number(!b.fixedVersion) || a.pkg.localeCompare(b.pkg));
    const db = stored.ok ? stored.dbUpdatedAt : shown?.dbUpdatedAt ?? null;
    scan = {
      at: stored.at, ok: stored.ok, error: stored.error, dbUpdatedAt: db,
      stale: now - Date.parse(stored.ok ? stored.at : shown?.at ?? stored.at) > SCAN_STALE_MS,
      dbStale: !!db && now - Date.parse(db) > DB_STALE_MS,
      from: stored.ok ? stored.at : shown?.at ?? null, counts, byPlace, withFix, findings: findings.slice(0, 200),
    };
  }

  // The verdict, as plain as a guest's: what is wrong first.
  let verdict: SelfState['verdict'];
  const serious = scan ? scan.counts.CRITICAL + scan.counts.HIGH : 0;
  const fixable = scan ? scan.withFix.critical + scan.withFix.high : 0;
  /** "2 critical and 3 high", "52 high": only the severities there are. */
  const sev = (c: number, h: number) => [c ? `${c} critical` : "", h ? `${h} high` : ""].filter(Boolean).join(" and ");
  // Item 44: the demo starts no program, so it has no scan of its own image, and says so (D-206).
  if (!scan && ctx.cfg.demo) verdict = { tone: 'ok', headline: 'Not in the demo: the scan of its own image', detail: 'An installed app scans its own image once a day with the bundled Trivy. The demo starts no program, so it has no such scan.' };
  else if (!scan) verdict = { tone: 'warn', headline: 'Its own image has not been scanned yet', detail: 'The first scan runs within a few hours of a start, or now from Settings, This app.' };
  else if (!scan.ok) verdict = { tone: 'bad', headline: 'The last scan of its own image failed', detail: `${scan.error ?? ''}${scan.from ? ` The findings shown are from the scan of ${scan.from.slice(0, 10)}.` : ' No earlier scan to show.'}` };
  else if (scan.stale) verdict = { tone: 'warn', headline: `The last scan of its own image is ${days(now - Date.parse(scan.at))} days old`, detail: 'It scans itself once a day while it runs; scan now from Settings, This app.' };
  else if (scan.dbStale) verdict = { tone: 'warn', headline: `Trivy's database is ${days(now - Date.parse(scan.dbUpdatedAt!))} days old`, detail: 'CVEs published since are not known to this scan. The image scans of your Docker hosts keep the database current; this scan never downloads it.' };
  else if (fixable) verdict = { tone: 'warn', headline: `${sev(scan.withFix.critical, scan.withFix.high)} ${fixable === 1 ? 'finding has' : 'findings have'} a fix`, detail: 'A newer version of the app or its base image carries the fix: update the app (git pull, then deploy/update.sh, which pulls the newest base image).' };
  else if (serious) verdict = { tone: 'ok', headline: `Nothing to install: ${sev(scan.counts.CRITICAL, scan.counts.HIGH)} ${serious === 1 ? 'finding has' : 'findings have'} no fix released yet`, detail: 'As for your machines, only a finding with a fix asks something of you. These show with a fix here as soon as one is released.' };
  else verdict = { tone: 'ok', headline: 'No critical or high findings in its own image', detail: `${SEVERITIES.slice(2).map((s) => `${scan!.counts[s]} ${s.toLowerCase()}`).join(', ')}.` };

  return { version: VERSION, commit, builtAt, running: rec, runningNote, scanning: !!running, scan, verdict };
}
