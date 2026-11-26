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
  // A backup that cannot be restored is no safety net (item 29): check before taking it.
  const blockers = await ops.restoreBlockers(node, type, vmid);
  if (blockers.length) throw new StopJob(restoreBlockedText(storage.id, blockers), 'safety_net_failed');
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
  if (!storage) return { name: 'Safety net', ok: false, detail: `Snapshot not possible (${cap.reason}) and no backup storage is available` };
  const blockers = await ops.restoreBlockers(node, type, vmid);
  if (blockers.length) return { name: 'Safety net', ok: false, detail: restoreBlockedText(storage.id, blockers) };
  return { name: 'Safety net', ok: true, detail: `Snapshot not possible (${cap.reason}); a backup to ${storage.id} will be taken and verified` };
}

/**
 * Item 29, found on the lab: with the guide's role, Proxmox VE 9 took the backup and then refused
 * the restore ("403 Permission check failed (/sdn/zones/localnetwork/vmbr0, SDN.Use)"), after the
 * guest had been stopped for it. Such a backup is not a safety net, so nothing may change.
 */
export function restoreBlockedText(storage: string, blockers: string[]): string {
  const privs = [...new Set(blockers.map((b) => b.split(' ')[0]))];
  return `Snapshot not possible, and a backup to ${storage} could be taken but not restored: the token lacks ${blockers.join(', ')}. ` +
    `Add it to the role (as root on the node: pveum role modify LiminalPatch -append 1 -privs "${privs.join(' ')}") and run the job again`;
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
    // Restoring stops the guest first; never stop it for a restore Proxmox will refuse (item 29).
    const blockers = await ops.restoreBlockers(node, type, vmid);
    if (blockers.length) {
      throw new Error(`The backup ${volid} cannot be restored: the token lacks ${blockers.join(', ')}. The guest was left running as it is. ` +
        `Add the privilege (pveum role modify LiminalPatch -append 1 -privs "${[...new Set(blockers.map((b) => b.split(' ')[0]))].join(' ')}"), then restore the backup in Proxmox: the guest, Backup, ${volid}, Restore`);
    }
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
