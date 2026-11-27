// Item 56: the app's own VM, for its self-update (docs/self-update.md). One module for the real and the fake Proxmox,
// so both make the same check: a VM is this machine only when its SMBIOS UUID (`smbios1: uuid=...` in its
// configuration) equals the UUID root read from this machine (/sys/class/dmi/id/product_uuid). Every action that
// changes something checks that again first and refuses any other VM; nothing here acts on a VM by number alone.
import type { HypervisorOps } from './types';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SELF_SNAPSHOT = /^liminal_self_[0-9a-f]{12}$/;
/** What a failed self-update writes into its snapshot's description, before Proxmox is asked to roll back. */
export const ROLLED_BACK_MARK = 'LIMINAL SELF-UPDATE ROLLED BACK:';

export function smbiosUuid(config: Record<string, unknown>): string | null {
  const m = /(?:^|,)uuid=([0-9a-fA-F-]{36})(?:,|$)/.exec(String(config.smbios1 ?? ''));
  return m ? m[1].toLowerCase() : null;
}

function want(args: Record<string, unknown>, key: string, re: RegExp): string {
  const v = String(args[key] ?? '');
  if (!re.test(v)) throw new Error(`self-update: a bad ${key}`);
  return v;
}

/** Refuses unless this VM is the machine the app runs on. */
async function assertSelf(ops: HypervisorOps, node: string, vmid: number, uuid: string): Promise<void> {
  const found = smbiosUuid(await ops.guestConfig(node, 'qemu', vmid));
  if (found !== uuid) throw new Error(`Refused: VM ${vmid} on ${node} is not the machine this app runs on (its SMBIOS UUID ${found ?? 'is not set'}, this machine's ${uuid})`);
}

export async function selfAction(ops: HypervisorOps, action: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const uuid = want(args, 'uuid', UUID);
  if (action === 'self.find') {
    if (!ops.allGuests) throw new Error('This hypervisor cannot list its guests');
    const matches: Array<{ node: string; vmid: number; name: string }> = [];
    for (const g of await ops.allGuests()) {
      if (g.type !== 'qemu' || g.template) continue;
      if (smbiosUuid(await ops.guestConfig(g.node, 'qemu', g.vmid)) === uuid) matches.push({ node: g.node, vmid: g.vmid, name: g.name });
    }
    return { matches };
  }
  const node = want(args, 'node', /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/);
  const vmid = Number(want(args, 'vmid', /^[0-9]{3,9}$/));
  await assertSelf(ops, node, vmid, uuid);
  switch (action) {
    case 'self.check': {
      const cap = await ops.canSnapshot(node, 'qemu', vmid);
      const perms = await ops.permissions(`/vms/${vmid}`);
      const need = ['VM.Audit', 'VM.Snapshot', 'VM.Snapshot.Rollback', 'VM.PowerMgmt'];
      return { canSnapshot: cap.ok, reason: cap.reason, missing: need.filter((p) => !perms[p]) };
    }
    case 'self.snapshots':
      return { snapshots: await ops.listSnapshots(node, 'qemu', vmid) };
    case 'self.snapshot': {
      const name = want(args, 'name', SELF_SNAPSHOT);
      await ops.createSnapshot(node, 'qemu', vmid, name, String(args.description ?? '').slice(0, 500));
      const ok = (await ops.listSnapshots(node, 'qemu', vmid)).some((s) => s.name === name);
      if (!ok) throw new Error(`Snapshot ${name} was not found after creating it`);
      return { name };
    }
    case 'self.note': {
      const name = want(args, 'name', SELF_SNAPSHOT);
      if (!ops.setSnapshotDescription) throw new Error('This hypervisor cannot change a snapshot\'s description');
      await ops.setSnapshotDescription(node, 'qemu', vmid, name, String(args.description ?? '').slice(0, 1000));
      return { name };
    }
    case 'self.rollback': {
      const name = want(args, 'name', SELF_SNAPSHOT);
      if (!ops.rollbackAndStart) throw new Error('This hypervisor cannot roll back and start');
      if (!(await ops.listSnapshots(node, 'qemu', vmid)).some((s) => s.name === name)) throw new Error(`Snapshot ${name} does not exist on VM ${vmid}`);
      return { task: await ops.rollbackAndStart(node, 'qemu', vmid, name) };
    }
    case 'self.delete': {
      const name = want(args, 'name', SELF_SNAPSHOT);
      await ops.deleteSnapshot(node, 'qemu', vmid, name);
      return { name };
    }
    default:
      throw new Error(`Unknown action ${action}`);
  }
}
