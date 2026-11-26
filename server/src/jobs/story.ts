// What a job did, in a form the job page can tell in plain words (item 21): its
// safety net, and its outcome once it has one. Built from the job's memo and the
// safety_nets table; the memo itself never leaves the server.
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { safetyNets } from '../db/schema';
import type { JobRow, StepRow } from './engine';
import type { HealthResult, SafetyNet } from '../providers/types';

export interface JobSafetyNet {
  kind: 'snapshot' | 'backup' | 'image';
  /** Snapshot name, backup volume id, or the recorded image (short id). */
  name: string;
  /** Where it lives: "VM 104 on pve", or the container. */
  where: string;
  takenAt: string | null;
  /** Snapshots are deleted after their retention; null for backups and recorded images. */
  keptUntil: string | null;
  deletedAt: string | null;
  /** Why the cleanup could not delete it yet (it tries again); null when nothing failed. */
  deleteError: string | null;
  /** Container jobs: a snapshot of the Docker host VM taken as well. */
  hostSnapshot: string | null;
}

export interface JobOutcome {
  /** What the header says. */
  kind: 'running' | 'waiting' | 'queued' | 'approval' | 'dry_run' | 'succeeded' | 'nothing' | 'rolled_back' | 'rolled_back_unhealthy' | 'failed' | 'stopped' | 'cancelled';
  /** Why a rollback happened. */
  cause: 'health' | 'apply' | 'reboot' | null;
  /** The checks that failed and caused the rollback. */
  failedChecks: string[];
}

/**
 * The plan's sentence about the safety net. When the preflight found that the guest's storage
 * cannot snapshot, the plan says it will be a backup, where, and that a backup is kept by its
 * storage's retention (D-075). Item 29: on the lab, a guest on a raw directory disk read "Proxmox
 * snapshot ...; kept 24 h after success" in its plan while the job took a backup.
 */
export function safetyNetPlanText(
  g: { type: string; vmid: number; node: string },
  netLine: { ok: boolean; detail: string } | undefined,
  pbs: boolean,
  retentionHours: number,
): string {
  const storage = netLine?.ok && /^Snapshot not possible/.test(netLine.detail) ? /a backup to (\S+) will be taken/.exec(netLine.detail)?.[1] : null;
  if (storage) {
    return `A verified backup of ${g.type} ${g.vmid} on ${g.node} to ${storage}, because its storage cannot snapshot; restoring it replaces the whole guest; the backup is kept by the storage's own retention`;
  }
  return `Proxmox snapshot of ${g.type} ${g.vmid} on ${g.node} without RAM state${pbs ? '' : '; if the storage cannot snapshot, a verified backup instead'}; kept ${retentionHours} h after success`;
}

const failedLines = (h: HealthResult | undefined) => (h?.checks ?? []).filter((c) => !c.ok && !c.warning).map((c) => `${c.name}: ${c.detail}`);

export function jobOutcome(job: JobRow): JobOutcome {
  const m = (job.memo ?? {}) as Record<string, unknown>;
  const none = { cause: null, failedChecks: [] };
  switch (job.status) {
    case 'queued': return { kind: 'queued', ...none };
    case 'awaiting_approval': return { kind: 'approval', ...none };
    case 'running': return { kind: 'running', ...none };
    case 'waiting': return { kind: 'waiting', ...none };
    case 'cancelled': return { kind: 'cancelled', ...none };
    case 'stopped': return { kind: 'stopped', ...none };
    case 'failed': return { kind: 'failed', ...none };
    case 'rolled_back': {
      const cause = m.applyError ? 'apply' : m.rebootError ? 'reboot' : 'health';
      const healthy = (m.recheck as HealthResult | undefined)?.ok === true;
      return { kind: healthy ? 'rolled_back' : 'rolled_back_unhealthy', cause, failedChecks: cause === 'health' ? failedLines(m.health as HealthResult | undefined) : [] };
    }
    case 'succeeded':
      if (job.dryRun) return { kind: 'dry_run', ...none };
      return { kind: m.nothingToDo || m.unchanged ? 'nothing' : 'succeeded', ...none };
    default:
      return { kind: 'failed', ...none };
  }
}

export async function jobSafetyNet(ctx: AppContext, job: JobRow, steps: StepRow[]): Promise<JobSafetyNet | null> {
  const rows = await ctx.db.select().from(safetyNets).where(eq(safetyNets.jobId, job.id));
  const m = (job.memo ?? {}) as Record<string, unknown>;
  const net = m.safetyNet as SafetyNet | undefined;
  const stepDone = steps.find((s) => s.key === 'safety_net')?.finishedAt ?? null;
  const where = (r: typeof rows[number]) => `${r.guestType === 'lxc' ? 'container' : 'VM'} ${r.vmid} on ${r.node}`;
  if (net?.kind === 'image') {
    const host = rows[0];
    return {
      kind: 'image', name: String(net.ref.imageId ?? '').replace(/^sha256:/, '').slice(0, 12), where: `container ${String(net.ref.name ?? job.subject)}`,
      takenAt: stepDone?.toISOString() ?? null, keptUntil: null, deletedAt: null, deleteError: host?.deletedAt ? null : host?.deleteError ?? null,
      hostSnapshot: host ? `${host.ref} of ${where(host)}` : null,
    };
  }
  const r = rows[0];
  if (r) {
    return {
      kind: r.kind, name: r.ref, where: where(r), takenAt: r.createdAt.toISOString(),
      keptUntil: r.kind === 'snapshot' ? r.expiresAt.toISOString() : null, deletedAt: r.deletedAt?.toISOString() ?? null,
      deleteError: r.deletedAt ? null : r.deleteError ?? null, hostSnapshot: null,
    };
  }
  return null;
}
