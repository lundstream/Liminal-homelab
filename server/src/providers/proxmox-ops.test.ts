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

test('read-only calls for the preflight: permissions per path, storage status, the guest agent', async () => {
  const calls: string[] = [];
  const stub = {
    setTrace() {},
    async get(path: string, params?: Record<string, string>) {
      calls.push(`GET ${path}${params?.path ? `?path=${params.path}` : ''}`);
      if (path === '/access/permissions') return { [String(params?.path)]: { 'VM.Audit': 1, 'VM.Snapshot': 1, 'VM.Backup': 0 } };
      if (path.endsWith('/storage/gone/status')) throw Object.assign(new Error('Proxmox API 500: storage \'gone\' does not exist'), { status: 500 });
      if (path.endsWith('/status')) return { type: 'lvmthin', total: 1000, avail: 400, active: 1 };
      if (path.endsWith('/agent/info')) throw new Error('Proxmox API 500: QEMU guest agent is not running');
      return {};
    },
  };
  const ops = proxmoxOps(stub as unknown as ProxmoxApi);
  assert.deepEqual(await ops.permissions('/vms/104'), { 'VM.Audit': true, 'VM.Snapshot': true, 'VM.Backup': false });
  assert.deepEqual(await ops.storageStatus('pve', 'local-lvm'), { type: 'lvmthin', totalBytes: 1000, availBytes: 400, active: true });
  assert.equal(await ops.storageStatus('pve', 'gone'), null);
  assert.deepEqual(await ops.agentAnswers('pve', 104), { ok: false, reason: 'Proxmox API 500: QEMU guest agent is not running' });
  assert.ok(calls.every((c) => c.startsWith('GET ')), 'only GET requests');
  assert.ok(calls.includes('GET /access/permissions?path=/vms/104'));
});

test('deleting a snapshot that was already removed by hand succeeds without a call', async () => {
  const calls: string[] = [];
  const stub = {
    setTrace() {},
    async get(path: string) {
      calls.push(`GET ${path}`);
      return path.endsWith('/snapshot') ? [{ name: 'current' }, { name: 'before-test' }] : {};
    },
    async del(path: string) {
      calls.push(`DELETE ${path}`);
      return UPID;
    },
    async waitTask() {
      return { ok: true, exitstatus: 'OK' };
    },
  };
  const ops = proxmoxOps(stub as unknown as ProxmoxApi);
  await ops.deleteSnapshot('pve', 'qemu', 104, 'liminal_0123456789ab');
  assert.ok(!calls.some((c) => c.startsWith('DELETE')), 'gone already: no delete call');
  await ops.deleteSnapshot('pve', 'qemu', 104, 'before-test');
  assert.ok(calls.includes('DELETE /nodes/pve/qemu/104/snapshot/before-test'));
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

test('what the token lacks to restore over a guest: SDN.Use on each bridge, from Proxmox VE 8 (item 29)', async () => {
  // As on the lab: Proxmox VE 9.2, a VM on vmbr0, the guide's role without SDN.Use.
  const stub = (version: string, sdnUse: boolean, net: Record<string, string>) => ({
    setTrace() {},
    async get(path: string, params?: Record<string, string>) {
      if (path === '/version') return { version };
      if (path.endsWith('/config')) return { scsi0: 'lab-nosnap:9004/vm-9004-disk-0.raw,size=4G', ...net };
      if (path === '/access/permissions') return { [params!.path]: sdnUse ? { 'SDN.Use': 1, 'VM.Audit': 1 } : { 'VM.Audit': 1 } };
      return {};
    },
  }) as unknown as ProxmoxApi;
  const vm = { net0: 'virtio=BC:24:11:06:71:92,bridge=vmbr0' };
  assert.deepEqual(await proxmoxOps(stub('9.2.26', false, vm)).restoreBlockers('pve-p1', 'qemu', 9004), ['SDN.Use on /sdn/zones/localnetwork/vmbr0']);
  assert.deepEqual(await proxmoxOps(stub('9.2.26', true, vm)).restoreBlockers('pve-p1', 'qemu', 9004), []);
  assert.deepEqual(await proxmoxOps(stub('7.4-3', false, vm)).restoreBlockers('pve', 'qemu', 104), [], 'no SDN.Use before Proxmox VE 8');
  const ct = { net0: 'name=eth0,bridge=vmbr0,ip=dhcp', net1: 'name=eth1,bridge=lab,ip=dhcp' };
  assert.deepEqual(await proxmoxOps(stub('9.2.26', false, ct)).restoreBlockers('pve-p1', 'lxc', 9006), ['SDN.Use on /sdn/zones/localnetwork/vmbr0', 'SDN.Use on /sdn/zones']);
});
