// Item 53: one search from any page. It finds what the app already stores by name: machines and containers,
// installed packages, CVEs (in findings and in what pending updates fix), jobs, scripts, schedules and rings.
// Pages and settings tabs are matched by the web app itself (they are not data). Read only, bounded: at most a
// few hits per group, a term of at most 100 characters matched with ILIKE on a literal (no pattern from the user).
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context';
import { findings, installedPackages, inventoryItems, jobs, pendingUpdates, rings, schedules, scripts, targets, updateFixes } from '../db/schema';

export interface SearchHit {
  group: 'Machines' | 'Containers' | 'Packages' | 'CVEs' | 'Jobs' | 'Scripts' | 'Schedules' | 'Rings';
  title: string;
  detail: string | null;
  link: string;
}

const PER_GROUP = 6;
/** A LIKE pattern that matches the term literally anywhere (%, _ and \ in it are not wildcards). */
export const likeAny = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const CVE = /^cve-\d{4}-\d{1,7}$/i;

export async function search(ctx: AppContext, raw: string): Promise<{ q: string; hits: SearchHit[] }> {
  const q = raw.trim().slice(0, 100);
  if (!q) return { q, hits: [] };
  const like = likeAny(q);
  const hits: SearchHit[] = [];

  const machines = await ctx.db.select({ id: targets.id, name: targets.name, kind: targets.kind, address: targets.address }).from(targets)
    .where(or(ilike(targets.name, like), ilike(targets.address, like))).orderBy(targets.name).limit(PER_GROUP);
  for (const m of machines) hits.push({ group: 'Machines', title: m.name, detail: `${KIND[m.kind] ?? m.kind} · ${m.address}`, link: `/machines/${m.id}` });

  const containers = await ctx.db.select({ name: inventoryItems.name, hostId: inventoryItems.targetId, host: targets.name }).from(inventoryItems)
    .innerJoin(targets, eq(targets.id, inventoryItems.targetId))
    .where(and(eq(inventoryItems.kind, 'container'), isNull(inventoryItems.vanishedAt), ilike(inventoryItems.name, like))).orderBy(inventoryItems.name).limit(PER_GROUP);
  for (const c of containers) hits.push({ group: 'Containers', title: c.name, detail: `container on ${c.host}`, link: `/machines/${c.hostId}#containers` });

  const pkgs = await ctx.db.select({ name: installedPackages.name, machines: sql<number>`count(distinct ${installedPackages.targetId})::int` }).from(installedPackages)
    .where(ilike(installedPackages.name, like)).groupBy(installedPackages.name)
    .orderBy(sql`position(lower(${q}) in lower(${installedPackages.name}))`, installedPackages.name).limit(PER_GROUP);
  for (const p of pkgs) hits.push({ group: 'Packages', title: p.name, detail: `installed on ${p.machines} machine${p.machines === 1 ? '' : 's'}`, link: `/installed?name=${encodeURIComponent(p.name)}` });

  // CVEs: only a term that looks like the start of a CVE id is looked for (the lists hold tens of thousands).
  if (/^cve-?\d*/i.test(q) && q.length >= 8) {
    const want = q.toUpperCase();
    const exact = CVE.test(q);
    const cond = exact ? sql`${updateFixes.cves} @> jsonb_build_array(${want}::text)` : sql`exists (select 1 from jsonb_array_elements_text(${updateFixes.cves}) c where c like ${`${want.replace(/[\\%_]/g, (c) => `\\${c}`)}%`})`;
    const fixed = await ctx.db.select({ cves: updateFixes.cves, kev: updateFixes.kev, pkg: pendingUpdates.name, targetId: pendingUpdates.targetId, machine: targets.name })
      .from(updateFixes).innerJoin(pendingUpdates, eq(pendingUpdates.id, updateFixes.pendingUpdateId)).innerJoin(targets, eq(targets.id, pendingUpdates.targetId))
      .where(and(isNull(pendingUpdates.resolvedAt), cond)).limit(200);
    const byCve = new Map<string, { kev: boolean; where: Array<{ pkg: string; machine: string; targetId: string }> }>();
    for (const f of fixed) {
      for (const c of f.cves) {
        if (!(exact ? c === want : c.startsWith(want))) continue;
        const e = byCve.get(c) ?? { kev: false, where: [] };
        e.kev ||= f.kev.includes(c);
        e.where.push({ pkg: f.pkg, machine: f.machine, targetId: f.targetId });
        byCve.set(c, e);
      }
    }
    const found = await ctx.db.select({ id: findings.id, vulnId: findings.vulnId, pkg: findings.pkg, subject: findings.subject, machine: targets.name }).from(findings)
      .innerJoin(targets, eq(targets.id, findings.targetId))
      .where(and(isNull(findings.resolvedAt), exact ? eq(findings.vulnId, want) : ilike(findings.vulnId, `${want.replace(/[\\%_]/g, (c) => `\\${c}`)}%`))).limit(50);
    for (const [cve, e] of [...byCve].sort((a, b) => a[0].localeCompare(b[0])).slice(0, PER_GROUP)) {
      const first = e.where[0];
      const others = e.where.length - 1;
      hits.push({ group: 'CVEs', title: cve, detail: `${e.kev ? 'known exploited; ' : ''}a pending update fixes it: ${first.pkg} on ${first.machine}${others > 0 ? ` and ${others} more` : ''}`, link: `/machines/${first.targetId}#updates` });
    }
    const seen = new Set(hits.filter((h) => h.group === 'CVEs').map((h) => h.title));
    for (const f of found) {
      if (seen.has(f.vulnId) || hits.filter((h) => h.group === 'CVEs').length >= PER_GROUP) continue;
      seen.add(f.vulnId);
      hits.push({ group: 'CVEs', title: f.vulnId, detail: `an open finding: ${f.pkg || 'package'} on ${f.subject ? `${f.subject} (${f.machine})` : f.machine}`, link: `/findings?finding=${f.id}` });
    }
  }

  // Jobs: by the start of their id, or by machine, container or summary, newest first.
  const idStart = /^[0-9a-f]{4,36}$/i.test(q.replace(/-/g, '')) ? sql`${jobs.id}::text like ${`${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`}` : sql`false`;
  const jobRows = await ctx.db.select({ id: jobs.id, type: jobs.type, status: jobs.status, dryRun: jobs.dryRun, subject: jobs.subject, summary: jobs.summary, createdAt: jobs.createdAt, machine: targets.name })
    .from(jobs).leftJoin(targets, eq(targets.id, jobs.targetId))
    .where(or(idStart, ilike(targets.name, like), ilike(jobs.subject, like), ilike(jobs.summary, like))).orderBy(desc(jobs.createdAt)).limit(PER_GROUP);
  for (const j of jobRows) {
    hits.push({ group: 'Jobs', title: `${j.dryRun ? 'Dry run' : JOB[j.type] ?? j.type}: ${j.subject || j.machine || 'no machine'}`, detail: `${j.status.replace(/_/g, ' ')} · ${j.createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC${j.summary ? ` · ${j.summary}` : ''}`, link: `/jobs/${j.id}` });
  }

  for (const s of await ctx.db.select({ id: scripts.id, name: scripts.name, language: scripts.language }).from(scripts).where(and(isNull(scripts.archivedAt), ilike(scripts.name, like))).orderBy(scripts.name).limit(PER_GROUP)) {
    hits.push({ group: 'Scripts', title: s.name, detail: s.language === 'sh' ? 'shell script (Linux)' : 'PowerShell script (Windows)', link: `/schedules?tab=scripts&script=${s.id}` });
  }
  for (const s of await ctx.db.select({ id: schedules.id, name: schedules.name, enabled: schedules.enabled }).from(schedules).where(ilike(schedules.name, like)).orderBy(schedules.name).limit(PER_GROUP)) {
    hits.push({ group: 'Schedules', title: s.name, detail: s.enabled ? 'schedule' : 'schedule, paused', link: `/schedules/${s.id}` });
  }
  for (const r of await ctx.db.select({ id: rings.id, name: rings.name }).from(rings).where(ilike(rings.name, like)).orderBy(rings.name).limit(PER_GROUP)) {
    hits.push({ group: 'Rings', title: r.name, detail: 'ring', link: `/rings?ring=${r.id}` });
  }
  return { q, hits };
}

const KIND: Record<string, string> = { proxmox: 'Proxmox node', linux: 'Linux', windows: 'Windows', docker: 'Docker host' };
const JOB: Record<string, string> = { patch: 'Patch', container_update: 'Container update', script: 'Script', windows_helper: 'Windows helper' };
