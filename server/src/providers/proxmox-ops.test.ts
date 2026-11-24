// Proxmox guest operations against a stand-in for the API (no real node here).
// Item 19: a backup only counts as the safety net when the archive this task made
// is on the storage; an older backup of the same guest must never pass for it,
// because a rollback would restore it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proxmoxOps, upidStartTime } from './proxmox-ops';
import type { ProxmoxApi } from '../transport/proxmox-api';

// A real-looking UPID: node, pid, pstart, start time (hex epoch seconds), type, id, user.
const START = 1_795_000_000;
const UPID = `UPID:pve:0001A2B3:0C4D5E6F:${START.toString(16).toUpperCase()}:vzdump:104:liminal@pve!patch:`;

function api(content: Array<{ volid: string; ctime: number; vmid?: number }>, taskOk = true) {
  const calls: string[] = [];
  const stub = {
    setTrace() {},
    async get(path: string) {
      calls.push(`GET ${path}`);
      if (path.endsWith('/storage')) return [{ storage: 'nas', type: 'nfs', active: 1, enabled: 1 }];
      if (path.endsWith('/content')) return content;
      return {};
    },
    async post(path: string) {
      calls.push(`POST ${path}`);
      return UPID;
    },
    async del() {
      return UPID;
    },
    async waitTask() {
      return taskOk ? { ok: true, exitstatus: 'OK' } : { ok: false, exitstatus: 'job errors' };
    },
    async taskLog() {
      return 'INFO: Finished Backup of VM 104';
    },
  };
  return { api: stub as unknown as ProxmoxApi, calls };
}

test('the start time is read from the task id (the node clock, not ours)', () => {
  assert.equal(upidStartTime(UPID), START);
  assert.equal(upidStartTime('not a upid'), null);
});

test('an older backup of the guest does not count as the safety net', async () => {
  const { api: a } = api([{ volid: 'nas:backup/vzdump-qemu-104-2026_11_01-03_00_00.vma.zst', ctime: START - 20 * 86400, vmid: 104 }]);
  const r = await proxmoxOps(a).backupGuest('pve', 'qemu', 104, { storage: 'nas', notes: 'n' });
  assert.equal(r.ok, false);
  assert.equal(r.volid, null);
  assert.match(r.log, /no backup made by this task was found on nas/i);
});

test('the backup this task made is found, next to older ones', async () => {
  const mine = 'nas:backup/vzdump-qemu-104-2026_11_24-21_00_05.vma.zst';
  const { api: a } = api([
    { volid: 'nas:backup/vzdump-qemu-104-2026_11_01-03_00_00.vma.zst', ctime: START - 20 * 86400, vmid: 104 },
    { volid: mine, ctime: START + 95, vmid: 104 },
    { volid: 'nas:backup/vzdump-qemu-105-2026_11_24-21_10_00.vma.zst', ctime: START + 700, vmid: 105 },
  ]);
  const r = await proxmoxOps(a).backupGuest('pve', 'qemu', 104, { storage: 'nas', notes: 'n' });
  assert.equal(r.ok, true);
  assert.equal(r.volid, mine);
});
