// Vulnerability findings (item 5). Two sources:
//  - container images, scanned by digest with the pinned scanner (Trivy);
//  - hosts, from pending security updates reported by the package manager or
//    Windows Update (the primary signal for hosts, as the brief requires).
// A finding without a fix can be acknowledged with a reason and an optional
// review date; it then leaves the default view but stays on record.
import { and, eq, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { AppContext } from '../context';
import { findings, imageScans, pendingUpdates, targets, targetStates, type Severity } from '../db/schema';
import { normaliseSeverity, severityRank, type ScannedVuln } from '../scanner/types';
import { parseImageRef } from '../lib/image-ref';
import { audit } from '../lib/audit';
import { errorMessage } from '../lib/log';
import { badRequest, notFound } from '../http/errors';

export interface FindingInput {
  vulnId: string;
  pkg: string;
  installedVersion: string | null;
  fixedVersion: string | null;
  severity: Severity;
  fixAvailable: boolean;
  title: string | null;
  data?: Record<string, unknown>;
}

/**
 * Makes the open findings of one scope (target, subject, sources) equal to
 * `items`: new ones get firstSeenAt, missing ones are resolved. A resolved finding
 * that reappears is reopened and keeps its first-seen date and acknowledgement.
 */
export async function syncFindings(
  ctx: Pick<AppContext, 'db'>,
  scope: { targetId: string; subject: string; sources: string[] },
  source: string,
  items: FindingInput[],
  now: Date,
) {
  return ctx.db.transaction(async (tx) => {
    const open = await tx.select().from(findings).where(and(
      eq(findings.targetId, scope.targetId), eq(findings.subject, scope.subject),
      inArray(findings.source, scope.sources), isNull(findings.resolvedAt),
    ));
    const key = (src: string, vulnId: string, pkg: string) => `${src}\u0000${vulnId}\u0000${pkg}`;
    const seen = new Set<string>();
    let added = 0;
    for (const f of items) {
      const k = key(source, f.vulnId, f.pkg);
      if (seen.has(k)) continue;
      seen.add(k);
      const values = {
        installedVersion: f.installedVersion, fixedVersion: f.fixedVersion, severity: f.severity,
        fixAvailable: f.fixAvailable, title: f.title, data: f.data ?? {}, lastSeenAt: now, resolvedAt: null,
      };
      const [row] = await tx.insert(findings).values({
        targetId: scope.targetId, subject: scope.subject, source, vulnId: f.vulnId, pkg: f.pkg, firstSeenAt: now, ...values,
      }).onConflictDoUpdate({
        target: [findings.targetId, findings.subject, findings.source, findings.vulnId, findings.pkg],
        set: values,
      }).returning({ firstSeenAt: findings.firstSeenAt });
      if (row.firstSeenAt.getTime() === now.getTime()) added++;
    }
    const gone = open.filter((o) => !seen.has(key(o.source, o.vulnId, o.pkg)));
    if (gone.length) await tx.update(findings).set({ resolvedAt: now }).where(inArray(findings.id, gone.map((g) => g.id)));
    return { added, resolved: gone.length };
  });
}

// ---------------------------------------------------------------------------
// Hosts: findings from pending security updates.
// ---------------------------------------------------------------------------
type UpdateRow = typeof pendingUpdates.$inferSelect;

export function hostFindingsFromUpdates(rows: UpdateRow[], packageManager: string | null): { source: string; items: FindingInput[] } {
  const source = packageManager === 'wua' ? 'wua' : packageManager === 'dnf' ? 'dnf' : 'apt';
  const items: FindingInput[] = [];
  for (const u of rows.filter((r) => r.security)) {
    const severity = normaliseSeverity(u.severity);
    const base = { pkg: u.name, installedVersion: u.currentVersion, fixedVersion: u.newVersion || null, severity, fixAvailable: true };
    const cves = u.data.cves ?? [];
    if (cves.length) {
      for (const cve of cves) items.push({ ...base, vulnId: cve, title: u.data.title ?? null, data: { advisories: u.data.advisories ?? [] } });
    } else if (u.data.advisories?.length) {
      items.push({ ...base, vulnId: u.data.advisories[0], title: u.data.title ?? `Security update for ${u.name}`, data: { advisories: u.data.advisories } });
    } else {
      // apt reports no CVE ids: the security update itself is the finding.
      items.push({ ...base, vulnId: `security-update:${u.name}`, title: `Security update for ${u.name}` });
    }
  }
  return { source, items };
}

export async function syncHostFindings(ctx: AppContext, targetId: string, packageManager: string | null, now: Date) {
  const rows = await ctx.db.select().from(pendingUpdates).where(and(eq(pendingUpdates.targetId, targetId), eq(pendingUpdates.subject, ''), isNull(pendingUpdates.resolvedAt)));
  const { source, items } = hostFindingsFromUpdates(rows, packageManager);
  return syncFindings(ctx, { targetId, subject: '', sources: ['apt', 'dnf', 'wua'] }, source, items, now);
}

// ---------------------------------------------------------------------------
// Container images: scanned once per digest, mapped to every container.
// ---------------------------------------------------------------------------
export function digestRef(image: string, digest: string): string {
  const ref = parseImageRef(image);
  return `${ref.registry}/${ref.repository}@${digest}`;
}

function toFindings(vulns: ScannedVuln[]): FindingInput[] {
  return vulns.map((v) => ({
    vulnId: v.vulnId,
    pkg: v.pkg,
    installedVersion: v.installedVersion,
    fixedVersion: v.fixedVersion,
    severity: v.severity,
    fixAvailable: !!v.fixedVersion,
    title: v.title,
    data: v.status ? { status: v.status } : {},
  }));
}

export interface ScanSummary {
  images: number;
  scanned: number;
  failed: number;
  error?: string;
}

/** Scans every running image not scanned in the last `maxAgeHours` and syncs container findings. */
export async function scanImages(ctx: AppContext, opts: { maxAgeHours?: number; targetId?: string } = {}): Promise<ScanSummary> {
  const now = ctx.clock.now();
  const maxAge = (opts.maxAgeHours ?? 24) * 3600_000;
  const dockerTargets = (await ctx.db.select().from(targets).where(eq(targets.kind, 'docker')))
    .filter((t) => !opts.targetId || t.id === opts.targetId);
  const states = await ctx.db.select().from(targetStates).where(inArray(targetStates.targetId, dockerTargets.map((t) => t.id).concat(['00000000-0000-0000-0000-000000000000'])));

  const work = new Map<string, { platform: string | null }>();
  for (const s of states) {
    const t = dockerTargets.find((x) => x.id === s.targetId);
    const arch = (t?.facts?.arch as string | undefined) ?? null;
    for (const c of s.state?.containers ?? []) {
      if (c.self || !c.runningDigest) continue;
      work.set(digestRef(c.image, c.runningDigest), { platform: arch ? `linux/${arch}` : null });
    }
  }

  const summary: ScanSummary = { images: work.size, scanned: 0, failed: 0 };
  if (work.size) {
    let version: string;
    try {
      version = await ctx.scanner.installedVersion();
    } catch (err) {
      return { ...summary, failed: work.size, error: errorMessage(err) };
    }
    if (version !== ctx.scanner.pinnedVersion) {
      return { ...summary, failed: work.size, error: `${ctx.scanner.id} ${version} is installed but ${ctx.scanner.pinnedVersion} is pinned; scans are refused until they match` };
    }
    for (const [ref, w] of work) {
      const [cached] = await ctx.db.select().from(imageScans).where(eq(imageScans.digestRef, ref));
      if (cached?.ok && now.getTime() - cached.scannedAt.getTime() < maxAge) continue;
      try {
        const res = await ctx.scanner.scanImage({ ref, platform: w.platform });
        await ctx.db.insert(imageScans).values({ digestRef: ref, scannedAt: now, scanner: ctx.scanner.id, scannerVersion: version, ok: true, vulnerabilities: res.vulnerabilities })
          .onConflictDoUpdate({ target: imageScans.digestRef, set: { scannedAt: now, scannerVersion: version, ok: true, error: null, vulnerabilities: res.vulnerabilities } });
        summary.scanned++;
      } catch (err) {
        summary.failed++;
        const error = errorMessage(err);
        await ctx.db.insert(imageScans).values({ digestRef: ref, scannedAt: now, scanner: ctx.scanner.id, scannerVersion: version, ok: false, error })
          .onConflictDoUpdate({ target: imageScans.digestRef, set: { scannedAt: now, ok: false, error } });
      }
    }
  }

  // Map scan results onto containers; containers that are gone resolve their findings.
  for (const t of dockerTargets) {
    const s = states.find((x) => x.targetId === t.id);
    const present = new Set<string>();
    for (const c of s?.state?.containers ?? []) {
      if (c.self || !c.runningDigest) continue;
      present.add(c.name);
      const [scan] = await ctx.db.select().from(imageScans).where(eq(imageScans.digestRef, digestRef(c.image, c.runningDigest)));
      if (!scan?.ok) continue; // no result yet: leave existing findings as they are
      await syncFindings(ctx, { targetId: t.id, subject: c.name, sources: ['trivy'] }, 'trivy', toFindings(scan.vulnerabilities as ScannedVuln[]), now);
    }
    const stale = await ctx.db.select({ subject: findings.subject }).from(findings)
      .where(and(eq(findings.targetId, t.id), eq(findings.source, 'trivy'), isNull(findings.resolvedAt)));
    for (const subject of new Set(stale.map((x) => x.subject).filter((x) => !present.has(x)))) {
      await syncFindings(ctx, { targetId: t.id, subject, sources: ['trivy'] }, 'trivy', [], now);
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Views and acknowledgement.
// ---------------------------------------------------------------------------
export type FindingView = 'open' | 'acknowledged' | 'resolved' | 'all';

function viewWhere(view: FindingView, now: Date): SQL | undefined {
  const due = or(isNull(findings.ackAt), and(isNotNull(findings.reviewAt), lte(findings.reviewAt, now)));
  switch (view) {
    case 'open':
      return and(isNull(findings.resolvedAt), due);
    case 'acknowledged':
      return and(isNull(findings.resolvedAt), isNotNull(findings.ackAt), or(isNull(findings.reviewAt), sql`${findings.reviewAt} > ${now}`));
    case 'resolved':
      return isNotNull(findings.resolvedAt);
    default:
      return undefined;
  }
}

export async function listFindings(ctx: AppContext, view: FindingView, opts: { targetId?: string; limit?: number } = {}) {
  const now = ctx.clock.now();
  const conds = [viewWhere(view, now), opts.targetId ? eq(findings.targetId, opts.targetId) : undefined].filter(Boolean) as SQL[];
  const rows = await ctx.db.select().from(findings).where(conds.length ? and(...conds) : undefined).limit(opts.limit ?? 2000);
  return rows.sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || Number(b.fixAvailable) - Number(a.fixAvailable) || a.vulnId.localeCompare(b.vulnId));
}

export async function findingCounts(ctx: AppContext) {
  const now = ctx.clock.now();
  const open = await ctx.db.select({ severity: findings.severity, fixAvailable: findings.fixAvailable, ackAt: findings.ackAt }).from(findings).where(viewWhere('open', now));
  const acked = await ctx.db.select({ id: findings.id }).from(findings).where(viewWhere('acknowledged', now));
  const bySeverity: Record<Severity, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 };
  for (const f of open) bySeverity[f.severity]++;
  return {
    open: open.length,
    withFix: open.filter((f) => f.fixAvailable).length,
    waitingUpstream: open.filter((f) => !f.fixAvailable).length,
    dueForReview: open.filter((f) => f.ackAt).length,
    acknowledged: acked.length,
    bySeverity,
  };
}

export async function acknowledgeFinding(ctx: AppContext, userId: string, id: string, input: { reason: string; reviewAt?: string | null }) {
  const [f] = await ctx.db.select().from(findings).where(eq(findings.id, id));
  if (!f) throw notFound('Finding not found');
  if (f.fixAvailable) throw badRequest('This finding has a fix: patch it, or exclude the target from its ring with a reason');
  const reason = input.reason?.trim() ?? '';
  if (reason.length < 5) throw badRequest('A written reason is required');
  const reviewAt = input.reviewAt ? new Date(input.reviewAt) : null;
  if (reviewAt && Number.isNaN(reviewAt.getTime())) throw badRequest('Review date is not a date');
  await ctx.db.update(findings).set({ ackBy: userId, ackAt: ctx.clock.now(), ackReason: reason, reviewAt }).where(eq(findings.id, id));
  await audit(ctx, { userId, action: 'finding.acknowledge', subjectType: 'finding', subjectId: id, details: { vulnId: f.vulnId, reason, reviewAt: reviewAt?.toISOString() ?? null } });
}

export async function unacknowledgeFinding(ctx: AppContext, userId: string, id: string) {
  const [f] = await ctx.db.update(findings).set({ ackBy: null, ackAt: null, ackReason: null, reviewAt: null }).where(eq(findings.id, id)).returning();
  if (!f) throw notFound('Finding not found');
  await audit(ctx, { userId, action: 'finding.unacknowledge', subjectType: 'finding', subjectId: id, details: { vulnId: f.vulnId } });
}
