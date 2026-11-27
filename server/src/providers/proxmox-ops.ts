// Proxmox guest operations through the API (token, pinned TLS): the safety net
// for guests. Every task is awaited and its exit status checked.
import type { ProxmoxApi } from '../transport/proxmox-api';
import type { HypervisorOps } from './types';

const enc = encodeURIComponent;

/**
 * When a task started, by the node's clock: the fifth field of a UPID
 * ("UPID:node:pid:pstart:starttime:type:id:user:") is the start time in hex seconds.
 */
export function upidStartTime(upid: string): number | null {
  const parts = upid.split(':');
  if (parts[0] !== 'UPID' || parts.length < 6) return null;
  const n = parseInt(parts[4], 16);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The bridges a guest's network devices use (net0: "virtio=...,bridge=vmbr0" or "name=eth0,bridge=vmbr0,..."). */
export function guestBridges(config: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const [key, raw] of Object.entries(config)) {
    if (!/^net\d+$/.test(key)) continue;
    const m = /(?:^|,)bridge=([^,]+)/.exec(String(raw));
    if (m) out.add(m[1]);
  }
  return [...out];
}

/** Waits for a Proxmox task; on failure the error carries the task id, exit status and log. */
async function task(api: ProxmoxApi, node: string, upid: string, what: string, timeoutMs = 30 * 60_000) {
  const r = await api.waitTask(node, upid, { timeoutMs });
  if (!r.ok) {
    const log = await api.taskLog(node, upid, 500).catch((e: Error) => `(task log unavailable: ${e.message})`);
    const tail = log.split('\n').slice(-60).join('\n');
    // The first line is whole, since the overview and summaries show only that line (found on the lab).
    throw new Error(`${what} failed: task ${upid} ended with exit status "${r.exitstatus}".\nTask log (last lines):\n${tail}`);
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
      // Already removed by hand (the owner cleaned up in Proxmox, or rolled back past it):
      // nothing to do, so the cleanup does not fail on it at every run (item 20).
      const list = await this.listSnapshots(node, type, vmid);
      if (!list.some((s) => s.name === name)) return;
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
      // Our own clock, five minutes early, only if the task id cannot be read.
      const fallbackStart = Math.floor(Date.now() / 1000) - 300;
      const upid = await api.post<string>(`/nodes/${enc(node)}/vzdump`, params);
      const startedAt = upidStartTime(upid) ?? fallbackStart;
      const r = await api.waitTask(node, upid, { timeoutMs: 4 * 3600_000, pollMs: 5000 });
      const log = await api.taskLog(node, upid, 200).catch(() => '');
      if (!r.ok) return { ok: false, volid: null, storage: opts.storage, log };
      // Verify the backup exists on the storage, not only that the task said OK, and that
      // it is the one this task made: an older backup of the guest must never pass for it,
      // because a rollback restores whatever is named here (item 19).
      const content = await api.get<Array<{ volid: string; ctime: number; vmid?: number }>>(`/nodes/${enc(node)}/storage/${enc(opts.storage)}/content`, { content: 'backup', vmid });
      const ours = content
        .filter((c) => (c.vmid === undefined || Number(c.vmid) === vmid) && c.ctime >= startedAt - 5)
        .sort((a, b) => b.ctime - a.ctime)[0];
      void type;
      if (!ours) {
        const older = content.filter((c) => c.vmid === undefined || Number(c.vmid) === vmid).sort((a, b) => b.ctime - a.ctime)[0];
        const note = `No backup made by this task was found on ${opts.storage}${older ? ` (the newest there is ${older.volid}, made before this task started)` : ''}.`;
        return { ok: false, volid: null, storage: opts.storage, log: `${log}\n${note}` };
      }
      return { ok: true, volid: ours.volid, storage: opts.storage, log };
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
    async restoreBlockers(node, type, vmid) {
      const v = await api.get<{ version: string }>('/version');
      if (Number(String(v.version).split('.')[0]) < 8) return [];
      const config = await api.get<Record<string, unknown>>(`${base(node, type, vmid)}/config`);
      const missing: string[] = [];
      for (const bridge of guestBridges(config)) {
        // A plain Linux bridge lives in the built-in zone "localnetwork"; an SDN VNet in its own
        // zone, which needs SDN.Audit to look up, so a VNet is checked at /sdn/zones as a whole.
        const path = /^vmbr\d+$/.test(bridge) ? `/sdn/zones/localnetwork/${bridge}` : '/sdn/zones';
        const all = await api.get<Record<string, Record<string, number>>>('/access/permissions', { path });
        if (!all[path]?.['SDN.Use']) missing.push(`SDN.Use on ${path}`);
      }
      return missing;
    },
    async guestStatus(node, type, vmid) {
      const s = await api.get<{ status: string }>(`${base(node, type, vmid)}/status/current`);
      return s.status === 'running' ? 'running' : s.status === 'stopped' ? 'stopped' : 'unknown';
    },
    async startGuest(node, type, vmid) {
      const upid = await api.post<string>(`${base(node, type, vmid)}/status/start`);
      await task(api, node, upid, 'Starting the guest');
    },
    // Read-only calls for the target preflight (item 20).
    async permissions(path) {
      const all = await api.get<Record<string, Record<string, number>>>('/access/permissions', { path });
      const privs = all[path] ?? {};
      return Object.fromEntries(Object.entries(privs).map(([k, v]) => [k, !!v]));
    },
    async guestConfig(node, type, vmid) {
      return api.get<Record<string, unknown>>(`${base(node, type, vmid)}/config`);
    },
    // Item 56: the app's own VM.
    async allGuests() {
      const list = await api.get<Array<{ type: string; node: string; vmid: number; name?: string; template?: number }>>('/cluster/resources', { type: 'vm' });
      return list.filter((g) => g.type === 'qemu' || g.type === 'lxc')
        .map((g) => ({ node: g.node, vmid: Number(g.vmid), type: g.type as 'qemu' | 'lxc', name: g.name ?? '', template: !!g.template }));
    },
    async setSnapshotDescription(node, type, vmid, name, description) {
      await api.request('PUT', `${base(node, type, vmid)}/snapshot/${enc(name)}/config`, { description });
    },
    async rollbackAndStart(node, type, vmid, name) {
      // `start`: Proxmox starts the guest itself once the rollback is done (Proxmox VE 8 and later).
      return api.post<string>(`${base(node, type, vmid)}/snapshot/${enc(name)}/rollback`, { start: 1 });
    },
    async storageStatus(node, storage) {
      try {
        const s = await api.get<{ type: string; total?: number; avail?: number; active?: number }>(`/nodes/${enc(node)}/storage/${enc(storage)}/status`);
        return { type: s.type, totalBytes: Number(s.total ?? 0), availBytes: Number(s.avail ?? 0), active: s.active !== 0 };
      } catch (err) {
        if ((err as { status?: number }).status === 404 || /\b(404|500)\b|does not exist/i.test((err as Error).message)) return null;
        throw err;
      }
    },
    async agentAnswers(node, vmid) {
      try {
        await api.get(`/nodes/${enc(node)}/qemu/${vmid}/agent/info`);
        return { ok: true, reason: '' };
      } catch (err) {
        return { ok: false, reason: (err as Error).message.split('\n')[0] };
      }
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
