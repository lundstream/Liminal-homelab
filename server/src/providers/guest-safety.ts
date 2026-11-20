// The safety net for Proxmox guests, shared by the Linux and Windows providers:
// a snapshot without RAM state, or, if the storage cannot snapshot, a backup
// that must complete and be found on the storage. If neither works the job stops.
import type { Access, JobIO, SafetyNet } from './types';

/** Thrown when a job must stop (not fail): the owner has to decide something. */
export class StopJob extends Error {
  constructor(message: string, public readonly eventType: string = 'job_stopped') {
    super(message);
  }
}

export interface GuestNetOptions {
  /** False for the PBS guest itself: PBS is never its own safety net. */
  allowBackup: boolean;
  /** Preferred backup storage id, if configured. */
  backupStorage?: string | null;
}

export async function guestSafetyNet(a: Access, io: JobIO, opts: GuestNetOptions): Promise<SafetyNet> {
  if (!a.guest) throw new StopJob('This target is not linked to a Proxmox guest, so there is no snapshot or backup to fall back on', 'safety_net_failed');
  // Resume: a safety net made before a restart is reused, never taken twice.
  const existing = io.memo.safetyNet as SafetyNet | undefined;
  if (existing) return existing;
  const { ops, node, vmid, type } = a.guest;
  ops.setTrace?.((line) => io.log(line));

  const cap = await ops.canSnapshot(node, type, vmid);
  if (cap.ok) {
    const name = `liminal_${io.jobId.replace(/-/g, '').slice(0, 12)}`;
    await io.log(`Creating snapshot ${name} of ${type} ${vmid} on ${node} (without RAM state)`);
    await ops.createSnapshot(node, type, vmid, name, `Safety net for job ${io.jobId}. Deleted automatically after its retention period.`);
    const snaps = await ops.listSnapshots(node, type, vmid);
    if (!snaps.some((s) => s.name === name)) throw new StopJob(`Snapshot ${name} was not found after creating it`, 'safety_net_failed');
    await io.log(`Snapshot ${name} verified`);
    return { kind: 'snapshot', description: `Proxmox snapshot ${name}`, ref: { name, node, vmid, type } };
  }

  await io.log(`Snapshots are not possible: ${cap.reason}`);
  if (!opts.allowBackup) {
    throw new StopJob(`The storage cannot snapshot this guest (${cap.reason}), and a backup is not allowed as its safety net (the backup server is never its own safety net)`, 'safety_net_failed');
  }
  const storages = await ops.backupStorages(node);
  const wanted = opts.backupStorage ?? (io.memo.backupStorage as string | null | undefined) ?? null;
  const storage = (wanted ? storages.find((s) => s.id === wanted) : null) ?? storages[0];
  if (!storage) throw new StopJob(`The storage cannot snapshot this guest (${cap.reason}) and no backup storage is configured`, 'safety_net_failed');
  await io.log(`Taking a backup to ${storage.id} instead`);
  const b = await ops.backupGuest(node, type, vmid, { storage: storage.id, notes: `Safety net for job ${io.jobId}` });
  if (!b.ok || !b.volid) {
    throw new StopJob(`The backup to ${storage.id} did not complete${b.ok ? ' (the task ended OK but no backup was found on the storage)' : ''}. vzdump log (last lines):\n${b.log.split('\n').slice(-40).join('\n')}`, 'safety_net_failed');
  }
  await io.log(`Backup ${b.volid} completed and found on ${storage.id}`);
  return { kind: 'backup', description: `Backup ${b.volid}`, ref: { volid: b.volid, storage: storage.id, node, vmid, type } };
}

/** Preflight line: can a safety net be made, and which kind? Changes nothing. */
export async function guestNetPreflight(a: Access, io: JobIO): Promise<{ name: string; ok: boolean; detail: string }> {
  if (!a.guest) return { name: 'Safety net', ok: false, detail: 'Not linked to a Proxmox guest' };
  const { ops, node, vmid, type } = a.guest;
  ops.setTrace?.((line) => io.log(line));
  const cap = await ops.canSnapshot(node, type, vmid);
  if (cap.ok) return { name: 'Safety net', ok: true, detail: `Snapshot of ${type} ${vmid} on ${node} is possible` };
  if (io.memo.allowBackup === false) return { name: 'Safety net', ok: false, detail: `Snapshot not possible (${cap.reason}) and a backup is not allowed for this guest` };
  const storages = await ops.backupStorages(node);
  const wanted = io.memo.backupStorage as string | null | undefined;
  const storage = (wanted ? storages.find((s) => s.id === wanted) : null) ?? storages[0];
  return storage
    ? { name: 'Safety net', ok: true, detail: `Snapshot not possible (${cap.reason}); a backup to ${storage.id} will be taken and verified` }
    : { name: 'Safety net', ok: false, detail: `Snapshot not possible (${cap.reason}) and no backup storage is available` };
}

export async function guestRollback(a: Access, net: SafetyNet, io: JobIO): Promise<void> {
  if (!a.guest) throw new Error('No Proxmox guest to roll back');
  const { ops, node, vmid, type } = a.guest;
  ops.setTrace?.((line) => io.log(line));
  if (net.kind === 'snapshot') {
    const name = String(net.ref.name);
    await io.log(`Rolling back ${type} ${vmid} to snapshot ${name}`);
    await ops.rollbackSnapshot(node, type, vmid, name);
  } else if (net.kind === 'backup') {
    const volid = String(net.ref.volid);
    await io.log(`Restoring ${type} ${vmid} from backup ${volid}`);
    await ops.restoreBackup(node, type, vmid, volid);
  } else {
    throw new Error(`Cannot roll back a ${net.kind}`);
  }
  if ((await ops.guestStatus(node, type, vmid)) !== 'running') {
    await io.log('Starting the guest');
    await ops.startGuest(node, type, vmid);
  }
}
