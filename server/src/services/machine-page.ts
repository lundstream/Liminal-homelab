// Item 53: one page per machine that gathers everything the app knows about it, from the services that already
// know each part (nothing is probed for it and nothing is computed a second way): the state and why (the Status
// page's own row), the ring and the next window (the policy the planner uses), the safety net a job would get, the
// health checks, the newest backup, certificates on its address, the installed list, the schedules that include it,
// and its history as one timeline (jobs, events, changes made outside the app). Each part is read on its own, so a
// part that fails says so and the rest still shows.
import { and, desc, eq, gte } from 'drizzle-orm';
import type { AppContext } from '../context';
import { events, healthChecks, installedChanges, inventoryItems, jobs, rings, targets } from '../db/schema';
import { getTargetRow, type TargetRow } from './targets';
import { machineStatus, type MachineRow } from './machine-status';
import { evaluateAll } from './rings';
import { backupOverview, type GuestBackup } from './backups';
import { certificateOverview, type CertificateView } from './certificates';
import { installedOverview, type MachineInventory } from './installed';
import { listScheduleViews } from './schedules';
import { getSetting } from './settings';
import { errorMessage } from '../lib/log';
import { safeAddress } from '../lib/redact';

const DAY = 86400_000;

export interface Part<T> { data: T | null; error: string | null }
async function part<T>(fn: () => Promise<T>): Promise<Part<T>> {
  try {
    return { data: await fn(), error: null };
  } catch (err) {
    return { data: null, error: errorMessage(err) };
  }
}

export interface SafetyNetView {
  /** What a patch or script job would take first, in plain words. */
  text: string;
  /** none: a job stops before changing anything (or runs without one only when the owner allows it). */
  kind: 'snapshot' | 'container' | 'none' | 'not_patched';
  detail: string | null;
}

export interface PolicyView {
  ring: { id: string; name: string; mode: string; delayDays: number; deadlineDays: number; fastKev: boolean; window: { days: number[]; start: string; durationMinutes: number } } | null;
  excluded: boolean;
  excludeReason: string | null;
  status: string;
  due: number;
  waiting: number;
  held: number;
  nextDueAt: string | null;
  deadline: string | null;
  nextWindowStart: string | null;
  inWindow: boolean;
  approvalRequired: boolean;
}

export interface TimelineEntry {
  at: string;
  kind: 'job' | 'event' | 'outside';
  /** For a job: its status; for an event: its severity; for changes outside the app: "info". */
  tone: string;
  title: string;
  text: string | null;
  jobId: string | null;
}

export interface MachinePage {
  target: TargetRow;
  guest: { vmid: number | null; node: string | null; type: string; hypervisor: string | null; status: string | null; vanished: boolean } | null;
  status: Part<{ row: MachineRow | null; containers: MachineRow[] }>;
  policy: Part<PolicyView | null>;
  safetyNet: Part<SafetyNetView>;
  checks: Part<Array<{ id: string; kind: string; subject: string; config: Record<string, unknown> }>>;
  backup: Part<{ configured: boolean; guest: GuestBackup | null }>;
  certificates: Part<CertificateView[]>;
  installed: Part<MachineInventory | null>;
  schedules: Part<Array<{ id: string; name: string; what: string; timing: string; nextRunAt: string | null; enabled: boolean; lastRun: string | null }>>;
  timeline: Part<TimelineEntry[]>;
}

/** What a job would take as its safety net, from what the app knows (the preflight checks it for real). */
async function safetyNetFor(ctx: AppContext, t: TargetRow, guest: MachinePage['guest']): Promise<SafetyNetView> {
  if (t.kind === 'proxmox') return { kind: 'not_patched', text: 'Proxmox nodes are not patched in this version', detail: 'The node\'s updates are shown; patching the host itself is not built yet.' };
  if (t.kind === 'docker') {
    return {
      kind: 'container',
      text: 'Each container update keeps the old container and its image, and puts them back if the new one fails its check',
      detail: t.settings.snapshotHostBeforeBatch ? 'Also a snapshot of the Docker host\'s VM before each batch (the host\'s setting).' : 'The Docker host\'s VM is not snapshotted first (Edit: "Snapshot the Docker host VM before each batch").',
    };
  }
  if (!guest) return { kind: 'none', text: 'None: not linked to a Proxmox guest, so a patch job stops before it changes anything', detail: 'Link it to its guest under Edit; then the app takes a Proxmox snapshot first.' };
  if (guest.vanished) return { kind: 'none', text: 'None: its Proxmox guest is gone from the inventory', detail: 'A patch job stops before it changes anything until the guest is found again.' };
  const backupStorage = await getSetting(ctx, 'patch.backupStorage');
  const keep = await getSetting(ctx, 'patch.snapshotRetentionHours');
  const what = guest.type === 'lxc' ? 'container' : 'VM';
  return {
    kind: 'snapshot',
    text: `A Proxmox snapshot of ${what} ${guest.vmid ?? '?'} on ${guest.node ?? guest.hypervisor ?? '?'}, kept ${keep} h after a success and 7 days after trouble`,
    detail: backupStorage
      ? `If its storage cannot snapshot, a verified backup to ${backupStorage} instead. The preflight says which.`
      : 'If its storage cannot snapshot, there is no backup storage set (Settings, Patching), so the job would stop. The preflight says which.',
  };
}

export async function machinePage(ctx: AppContext, id: string): Promise<MachinePage> {
  const t = await getTargetRow(ctx, id);
  const now = ctx.clock.now();
  let guest: MachinePage['guest'] = null;
  if (t.guestItemId) {
    const [g] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.id, t.guestItemId));
    if (g) {
      const [hv] = await ctx.db.select({ name: targets.name }).from(targets).where(eq(targets.id, g.targetId));
      guest = {
        vmid: g.data.vmid != null ? Number(g.data.vmid) : null, node: g.data.node != null ? String(g.data.node) : null,
        type: g.kind === 'lxc' || g.data.type === 'lxc' ? 'lxc' : 'qemu', hypervisor: hv?.name ?? null,
        status: g.data.status != null ? String(g.data.status) : null, vanished: !!g.vanishedAt,
      };
    }
  }

  const status = await part(async () => {
    const all = await machineStatus(ctx);
    const row = all.rows.find((r) => r.key === `target:${id}`) ?? null;
    const containers = all.rows.filter((r) => r.kind === 'container' && r.link.startsWith(`/machines/${id}`));
    return { row, containers };
  });

  const policy = await part(async (): Promise<PolicyView | null> => {
    if (t.kind === 'docker' || t.kind === 'proxmox') return null;
    const s = (await evaluateAll(ctx)).find((p) => p.subjectType === 'target' && p.id === id);
    if (!s) return null;
    const [r] = t.ringId ? await ctx.db.select().from(rings).where(eq(rings.id, t.ringId)) : [];
    const e = s.evaluation;
    return {
      ring: r ? { id: r.id, name: r.name, mode: r.mode, delayDays: r.delayDays, deadlineDays: r.deadlineDays, fastKev: r.fastKev, window: r.window } : null,
      excluded: s.excluded, excludeReason: s.excludeReason, status: e.status,
      due: e.due.length, waiting: e.waiting.length, held: e.held.length,
      nextDueAt: e.nextDueAt?.toISOString() ?? null, deadline: e.deadline?.toISOString() ?? null,
      nextWindowStart: e.nextWindowStart?.toISOString() ?? null, inWindow: e.inWindow, approvalRequired: e.approvalRequired,
    };
  });

  const safetyNet = await part(() => safetyNetFor(ctx, t, guest));

  const checks = await part(async () => (await ctx.db.select().from(healthChecks).where(eq(healthChecks.targetId, id)))
    // Item 65b: an HTTP check's address without its user part and query values.
    .map((c) => ({ id: c.id, kind: c.kind, subject: c.subject, config: c.kind === 'http' ? { ...(c.config as Record<string, unknown>), url: safeAddress(String((c.config as { url?: unknown }).url ?? '')) } : c.config as Record<string, unknown> })));

  const backup = await part(async () => {
    const o = await backupOverview(ctx);
    return { configured: !!o.config, guest: o.guests.find((g) => g.targetId === id || (!!t.guestItemId && g.itemId === t.guestItemId)) ?? null };
  });

  const certificates = await part(async () => {
    const o = await certificateOverview(ctx);
    const host = t.address.trim().toLowerCase();
    return o.certificates.filter((c) => c.targetId === id || (c.host != null && c.host.toLowerCase() === host));
  });

  const installed = await part(async () => (await installedOverview(ctx)).machines.find((m) => m.targetId === id) ?? null);

  const schedules = await part(async () => (await listScheduleViews(ctx))
    .filter((s) => s.confirmedTargetIds.includes(id))
    .map((s) => ({ id: s.id, name: s.name, what: s.whatLabel, timing: s.timingLabel, nextRunAt: s.nextRunAt, enabled: s.enabled, lastRun: s.lastRun?.createdAt ?? null })));

  const timeline = await part(async () => {
    const out: TimelineEntry[] = [];
    const jobRows = await ctx.db.select().from(jobs).where(eq(jobs.targetId, id)).orderBy(desc(jobs.createdAt)).limit(60);
    for (const j of jobRows) {
      out.push({
        at: (j.finishedAt ?? j.startedAt ?? j.createdAt).toISOString(), kind: 'job', tone: j.status,
        title: `${j.dryRun ? 'Dry run' : jobWord(j.type)}${j.subject ? `: ${j.subject}` : ''}`,
        text: j.summary ?? null, jobId: j.id,
      });
    }
    // Events that are not a job's own story (a job's events say what its entry already says).
    const evRows = await ctx.db.select().from(events).where(eq(events.targetId, id)).orderBy(desc(events.createdAt)).limit(60);
    const jobIds = new Set(jobRows.map((j) => j.id));
    for (const e of evRows) {
      if (e.jobId && jobIds.has(e.jobId)) continue;
      out.push({ at: e.createdAt.toISOString(), kind: 'event', tone: e.severity, title: e.title, text: null, jobId: e.jobId });
    }
    // Changes outside the app in the last 30 days, one entry per collection that saw them.
    const outside = await ctx.db.select().from(installedChanges)
      .where(and(eq(installedChanges.targetId, id), eq(installedChanges.byApp, false), gte(installedChanges.seenAt, new Date(now.getTime() - 30 * DAY))))
      .orderBy(desc(installedChanges.seenAt)).limit(500);
    const bySeen = new Map<string, typeof outside>();
    for (const c of outside) bySeen.set(c.seenAt.toISOString(), [...(bySeen.get(c.seenAt.toISOString()) ?? []), c]);
    for (const [at, list] of bySeen) {
      const names = list.slice(0, 4).map((c) => `${c.name} ${c.change}`).join(', ');
      out.push({ at, kind: 'outside', tone: 'info', title: `${list.length} change${list.length > 1 ? 's' : ''} outside the app`, text: `${names}${list.length > 4 ? ', …' : ''}`, jobId: null });
    }
    return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 80);
  });

  return { target: t, guest, status, policy, safetyNet, checks, backup, certificates, installed, schedules, timeline };
}

function jobWord(type: string): string {
  if (type === 'patch') return 'Patch';
  if (type === 'container_update') return 'Container update';
  if (type === 'script') return 'Script';
  if (type === 'windows_helper') return 'Windows helper';
  if (type.startsWith('software')) return 'Software';
  return type.replace(/[_.]/g, ' ');
}
