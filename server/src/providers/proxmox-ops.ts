// Proxmox guest operations through the API (token, pinned TLS): the safety net
// for guests. Every task is awaited and its exit status checked.
import type { ProxmoxApi } from '../transport/proxmox-api';
import type { HypervisorOps } from './types';

const enc = encodeURIComponent;

/** Waits for a Proxmox task; on failure the error carries the task id, exit status and log. */
async function task(api: ProxmoxApi, node: string, upid: string, what: string, timeoutMs = 30 * 60_000) {
  const r = await api.waitTask(node, upid, { timeoutMs });
  if (!r.ok) {
    const log = await api.taskLog(node, upid, 500).catch((e: Error) => `(task log unavailable: ${e.message})`);
    const tail = log.split('\n').slice(-60).join('\n');
    throw new Error(`${what} failed: task ${upid} ended with exit status "${r.exitstatus}". Task log (last lines):\n${tail}`);
  }
}

export function proxmoxOps(api: ProxmoxApi): HypervisorOps {
  const base = (node: string, type: 'qemu' | 'lxc', vmid: number) => `/nodes/${enc(node)}/${type}/${vmid}`;
  return {
    setTrace(fn) {
      api.setTrace(fn);
    },
    async canSnapshot(node, type, vmid) {
      const r = await api.get<{ hasFeature: number | boolean }>(`${base(node, type, vmid)}/feature`, { feature: 'snapshot' });
      return r.hasFeature ? { ok: true, reason: '' } : { ok: false, reason: 'a disk of this guest is on storage that cannot snapshot (for example LVM-thick or raw on a directory)' };
    },
    async createSnapshot(node, type, vmid, name, description) {
      const params: Record<string, string | number> = { snapname: name, description };
      if (type === 'qemu') params.vmstate = 0;
      const upid = await api.post<string>(`${base(node, type, vmid)}/snapshot`, params);
      await task(api, node, upid, `Snapshot ${name}`);
    },
    async rollbackSnapshot(node, type, vmid, name) {
      const upid = await api.post<string>(`${base(node, type, vmid)}/snapshot/${enc(name)}/rollback`);
      await task(api, node, upid, `Rollback to ${name}`);
    },
    async deleteSnapshot(node, type, vmid, name) {
      const upid = await api.del<string>(`${base(node, type, vmid)}/snapshot/${enc(name)}`);
      await task(api, node, upid, `Deleting snapshot ${name}`);
    },
    async listSnapshots(node, type, vmid) {
      const list = await api.get<Array<{ name: string; description?: string; snaptime?: number }>>(`${base(node, type, vmid)}/snapshot`);
      return list.filter((s) => s.name !== 'current').map((s) => ({ name: s.name, description: s.description ?? '', snaptime: s.snaptime ?? null }));
    },
    async backupStorages(node) {
      const list = await api.get<Array<{ storage: string; type: string; shared?: number; active?: number; enabled?: number }>>(`/nodes/${enc(node)}/storage`, { content: 'backup' });
      return list
        .filter((s) => s.active !== 0 && s.enabled !== 0)
        .map((s) => ({ id: s.storage, type: s.type, shared: !!s.shared }))
        .sort((a, b) => Number(b.type === 'pbs') - Number(a.type === 'pbs'));
    },
    async backupGuest(node, type, vmid, opts) {
      const storages = await this.backupStorages(node);
      const st = storages.find((s) => s.id === opts.storage);
      const params: Record<string, string | number> = { vmid, storage: opts.storage, mode: 'snapshot', 'notes-template': opts.notes };
      if (st?.type !== 'pbs') params.compress = 'zstd';
      const upid = await api.post<string>(`/nodes/${enc(node)}/vzdump`, params);
      const r = await api.waitTask(node, upid, { timeoutMs: 4 * 3600_000, pollMs: 5000 });
      const log = await api.taskLog(node, upid, 200).catch(() => '');
      if (!r.ok) return { ok: false, volid: null, storage: opts.storage, log };
      // Verify the backup exists on the storage, not only that the task said OK.
      const content = await api.get<Array<{ volid: string; ctime: number; vmid?: number }>>(`/nodes/${enc(node)}/storage/${enc(opts.storage)}/content`, { content: 'backup', vmid });
      const newest = content.filter((c) => c.vmid === undefined || c.vmid === vmid).sort((a, b) => b.ctime - a.ctime)[0];
      void type;
      return { ok: !!newest, volid: newest?.volid ?? null, storage: opts.storage, log };
    },
    async restoreBackup(node, type, vmid, volid) {
      if ((await this.guestStatus(node, type, vmid)) === 'running') {
        const upid = await api.post<string>(`${base(node, type, vmid)}/status/stop`);
        await task(api, node, upid, 'Stopping the guest');
      }
      const upid = type === 'qemu'
        ? await api.post<string>(`/nodes/${enc(node)}/qemu`, { vmid, archive: volid, force: 1 })
        : await api.post<string>(`/nodes/${enc(node)}/lxc`, { vmid, ostemplate: volid, restore: 1, force: 1 });
      await task(api, node, upid, `Restoring ${volid}`, 4 * 3600_000);
    },
    async guestStatus(node, type, vmid) {
      const s = await api.get<{ status: string }>(`${base(node, type, vmid)}/status/current`);
      return s.status === 'running' ? 'running' : s.status === 'stopped' ? 'stopped' : 'unknown';
    },
    async startGuest(node, type, vmid) {
      const upid = await api.post<string>(`${base(node, type, vmid)}/status/start`);
      await task(api, node, upid, 'Starting the guest');
    },
    async listGuests(node) {
      const [q, l] = await Promise.all([
        api.get<Array<{ vmid: number; name?: string; status: string }>>(`/nodes/${enc(node)}/qemu`),
        api.get<Array<{ vmid: number; name?: string; status: string }>>(`/nodes/${enc(node)}/lxc`),
      ]);
      return [
        ...q.map((g) => ({ vmid: g.vmid, type: 'qemu' as const, name: g.name ?? String(g.vmid), status: g.status })),
        ...l.map((g) => ({ vmid: g.vmid, type: 'lxc' as const, name: g.name ?? String(g.vmid), status: g.status })),
      ];
    },
  };
}
