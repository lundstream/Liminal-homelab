// The owner's read-only preflight (item 20): will a patch job work on this target?
// Everything here only reads: GET calls to the Proxmox API, and shell or PowerShell
// commands that list, test or print. Each failed line says what to change and where.
// The connection test runs first and is not repeated here (SSH, API, TLS pin, OS,
// package manager, sudo -n, the Windows service start type, the Docker socket).
import type { Access, CheckLine, HypervisorOps, ReadinessOptions } from './types';
import { PACKAGE_PROCESSES } from './linux-patch';

const GiB = 1024 ** 3;
const gib = (bytes: number) => `${(bytes / GiB).toFixed(bytes < 10 * GiB ? 1 : 0)} GiB`;

/** What the safety net needs from the Proxmox token, by the path it is checked on. */
export const GUEST_PRIVILEGES: Array<{ priv: string; why: string }> = [
  { priv: 'VM.Audit', why: 'read the guest and check that the snapshot exists' },
  { priv: 'VM.Snapshot', why: 'take the snapshot before patching, and delete it after its retention' },
  { priv: 'VM.Snapshot.Rollback', why: 'roll the guest back when its health check fails' },
  { priv: 'VM.Backup', why: 'take a backup when the storage cannot snapshot, and restore it' },
  { priv: 'VM.PowerMgmt', why: 'start the guest after a rollback or a restore' },
];
export const STORAGE_PRIVILEGES: Array<{ priv: string; why: string }> = [
  { priv: 'Datastore.AllocateSpace', why: 'write the backup and the restored disks' },
  { priv: 'Datastore.Audit', why: 'find the new backup on the storage to verify it' },
];
export const NODE_PRIVILEGES: Array<{ priv: string; why: string }> = [
  { priv: 'Sys.Audit', why: 'read the status and log of each Proxmox task' },
];

/** How to add a missing privilege, where. The role name is the one docs/least-privilege.md creates. */
export function privilegeFix(missing: string[], path: string): string {
  return `In a shell on the Proxmox node, as root: pveum role modify LiminalPatch -append 1 -privs "${missing.join(' ')}" ` +
    `(or, in the web UI, Datacenter > Permissions > Roles > LiminalPatch > Edit). The role must apply on ${path} or a parent path such as /; ` +
    'with a token created with --privsep 1, the token needs the role itself (Datacenter > Permissions > Add > API Token Permission).';
}

/** One line per path: every privilege present, or each missing one with what it is for. */
export async function privilegeLine(ops: HypervisorOps, name: string, path: string, wanted: Array<{ priv: string; why: string }>): Promise<CheckLine> {
  const have = await ops.permissions(path);
  const missing = wanted.filter((w) => !have[w.priv]);
  if (!missing.length) return { name, ok: true, detail: `${wanted.map((w) => w.priv).join(', ')} on ${path}` };
  return {
    name, ok: false,
    detail: `Missing on ${path}: ${missing.map((m) => `${m.priv} (to ${m.why})`).join('; ')}`,
    fix: privilegeFix(missing.map((m) => m.priv), path),
  };
}

/** The disks in a guest's configuration, with their storage and size. Bind mounts and CD drives have no storage. */
export function guestDisks(config: Record<string, unknown>): Array<{ key: string; storage: string; bytes: number }> {
  const units: Record<string, number> = { '': 1, K: 1024, M: 1024 ** 2, G: GiB, T: 1024 ** 4 };
  const out: Array<{ key: string; storage: string; bytes: number }> = [];
  for (const [key, raw] of Object.entries(config)) {
    if (!/^(scsi|sata|virtio|ide|efidisk|tpmstate)\d+$|^rootfs$|^mp\d+$/.test(key)) continue;
    const v = String(raw);
    if (/(^|,)media=cdrom/.test(v) || /^none(,|$)/.test(v)) continue;
    const m = /^([A-Za-z0-9._-]+):([^,]+)/.exec(v);
    if (!m) continue;
    const size = /(?:^|,)size=(\d+(?:\.\d+)?)([KMGT]?)/.exec(v);
    out.push({ key, storage: m[1], bytes: size ? Math.round(Number(size[1]) * (units[size[2]] ?? 1)) : 0 });
  }
  return out;
}

export interface GuestRef {
  node: string;
  vmid: number;
  type: 'qemu' | 'lxc';
  name?: string;
}

/**
 * The safety net of one guest, read only: the token's privileges on the paths the
 * snapshot, rollback, backup and restore use; snapshot capability; free space on
 * the storages involved; the QEMU guest agent. Lines are prefixed with `prefix`.
 */
export async function guestReadiness(ops: HypervisorOps, g: GuestRef, opts: { backupStorage?: string | null; allowBackup?: boolean; prefix?: string }): Promise<CheckLine[]> {
  const p = opts.prefix ?? '';
  const where = `${g.type === 'qemu' ? 'VM' : 'container'} ${g.vmid} on ${g.node}`;
  const lines: CheckLine[] = [];
  lines.push(await privilegeLine(ops, `${p}Token privileges for the guest`, `/vms/${g.vmid}`, GUEST_PRIVILEGES));
  lines.push(await privilegeLine(ops, `${p}Token privileges on the node`, `/nodes/${g.node}`, NODE_PRIVILEGES));

  const cap = await ops.canSnapshot(g.node, g.type, g.vmid);
  lines.push(cap.ok
    ? { name: `${p}Snapshot possible`, ok: true, detail: `Every disk of ${where} is on storage that can snapshot` }
    : {
        name: `${p}Snapshot possible`, ok: false, warning: opts.allowBackup !== false,
        detail: `No: ${cap.reason}. ${opts.allowBackup !== false ? 'A verified backup will be the safety net instead (slower; restoring it replaces the whole guest).' : 'This guest may not use a backup as its safety net, so a patch job will stop.'}`,
        fix: `Move the guest's disks to storage that can snapshot (LVM-thin, ZFS, Ceph RBD, or qcow2 on a directory): in Proxmox, ${where} > Hardware > the disk > Disk Action > Move Storage.`,
      });

  let config: Record<string, unknown> = {};
  try {
    config = await ops.guestConfig(g.node, g.type, g.vmid);
  } catch (err) {
    lines.push({ name: `${p}Guest configuration`, ok: false, detail: `Could not read it: ${(err as Error).message}`, fix: 'Give the token VM.Audit on the guest (see the privileges line).' });
  }
  const disks = guestDisks(config);
  const totalBytes = disks.reduce((s, d) => s + d.bytes, 0);
  const byStorage = new Map<string, number>();
  for (const d of disks) byStorage.set(d.storage, (byStorage.get(d.storage) ?? 0) + d.bytes);
  for (const [storage, bytes] of byStorage) {
    const st = await ops.storageStatus(g.node, storage).catch(() => null);
    if (!st) {
      lines.push({ name: `${p}Free space on ${storage}`, ok: true, warning: true, detail: `Could not read the status of ${storage}` });
      continue;
    }
    // A snapshot on thin storage grows with every change the upgrade writes.
    const low = st.availBytes < Math.max(5 * GiB, st.totalBytes * 0.1);
    const none = st.availBytes < GiB;
    lines.push({
      name: `${p}Free space on ${storage}`, ok: !none, warning: low && !none,
      detail: `${gib(st.availBytes)} free of ${gib(st.totalBytes)} (${st.type}); the guest's disks there: ${gib(bytes)}`,
      fix: low ? `Free space on ${storage} (Proxmox: Datacenter > Storage, or the node's Disks page): a snapshot grows with every block the upgrade changes.` : undefined,
    });
  }

  // The backup storage: the safety net when a snapshot is impossible, and in any case the owner's fallback.
  const storages = await ops.backupStorages(g.node);
  const wanted = opts.backupStorage ? storages.find((s) => s.id === opts.backupStorage) : storages[0];
  const needed = !cap.ok && opts.allowBackup !== false;
  if (!wanted) {
    lines.push({
      name: `${p}Backup storage`, ok: !needed, warning: !needed,
      detail: opts.backupStorage ? `${opts.backupStorage} (set in Settings) is not available on ${g.node}` : `No storage on ${g.node} accepts backups`,
      fix: needed ? 'Add a backup storage (Proxmox Backup Server, or a directory or NFS storage with content "VZDump backup file") in Datacenter > Storage, or move the guest to storage that can snapshot.' : undefined,
    });
  } else {
    const st = await ops.storageStatus(g.node, wanted.id).catch(() => null);
    const enough = !st || st.availBytes >= totalBytes;
    lines.push({
      name: `${p}Backup storage`, ok: !needed || enough, warning: !enough && !needed,
      detail: `${wanted.id} (${wanted.type})${st ? `: ${gib(st.availBytes)} free; the guest's disks are ${gib(totalBytes)} before compression` : ''}${needed ? '; this backup is the safety net' : '; only a fallback, the snapshot comes first'}`,
      fix: enough ? undefined : `Free space on ${wanted.id}, or choose another backup storage in Settings, Patching.`,
    });
    if (needed) {
      lines.push(await privilegeLine(ops, `${p}Token privileges on ${wanted.id}`, `/storage/${wanted.id}`, STORAGE_PRIVILEGES));
      // The restore checks the guest's network bridges too (Proxmox VE 8 and later, item 29).
      const blockers = await ops.restoreBlockers(g.node, g.type, g.vmid);
      lines.push(blockers.length
        ? {
            name: `${p}Token privileges to restore`, ok: false,
            detail: `Missing ${blockers.join(', ')} (to restore the backup over the guest: Proxmox checks every bridge it uses)`,
            fix: privilegeFix([...new Set(blockers.map((b) => b.split(' ')[0]))], blockers[0].split(' on ')[1] ?? '/'),
          }
        : { name: `${p}Token privileges to restore`, ok: true, detail: 'The backup can be restored over the guest (bridge access included)' });
    }
  }

  if (g.type === 'qemu') {
    const enabled = /^(1|enabled=1)/.test(String(config.agent ?? '0'));
    const answers = enabled ? await ops.agentAnswers(g.node, g.vmid) : { ok: false, reason: 'not enabled in the VM options' };
    lines.push({
      name: `${p}QEMU guest agent`, ok: answers.ok, warning: !answers.ok,
      detail: answers.ok
        ? 'Answers: snapshots and backups freeze the file systems first, and the guest IP can be read'
        : `${enabled ? 'Enabled but not answering' : 'Not enabled'} (${answers.reason}): snapshots still work, but without a file-system freeze, and the guest cannot be matched by IP`,
      fix: answers.ok ? undefined : `In the guest: install and start qemu-guest-agent (Debian: apt install qemu-guest-agent; Windows: the VirtIO guest tools). In Proxmox: ${where} > Options > QEMU Guest Agent > Enabled, then shut the VM down and start it again.`,
    });
  }
  return lines;
}

/** The safety-net part of a guest target's preflight: its Proxmox guest, or why there is none. */
export async function safetyNetReadiness(a: Access, opts: ReadinessOptions): Promise<CheckLine[]> {
  if (!a.guest) {
    return [{
      name: 'Safety net', ok: false,
      detail: 'Not linked to a Proxmox guest: no snapshot or backup can be taken, so a patch job stops before changing anything',
      fix: 'Machines, its page, Edit, Runs in Proxmox guest: choose its VM. It links by itself when the address or host name matches the guest\'s.',
    }];
  }
  const { ops, node, vmid, type } = a.guest;
  try {
    return await guestReadiness(ops, { node, vmid, type }, { backupStorage: opts.backupStorage, allowBackup: opts.allowBackup });
  } catch (err) {
    return [{ name: 'Proxmox API', ok: false, detail: `The safety net could not be checked: ${(err as Error).message.split('\n')[0]}`, fix: 'Run the connection test on the Proxmox target (Machines, its page, Test) and fix what it reports.' }];
  }
}

// ---------------------------------------------------------------------------
// Linux
// ---------------------------------------------------------------------------

/** Read-only: lists, tests and prints. Nothing is written, no lock is taken. */
export const LINUX_READINESS_SCRIPT = `
set +e
SUDO=""; [ "$(id -u)" != 0 ] && SUDO="sudo -n"
echo "##user"; id -un
echo "##pm"; if command -v apt-get >/dev/null 2>&1; then echo apt; elif command -v dnf >/dev/null 2>&1; then echo dnf; else echo none; fi
echo "##virt"
if [ -f /.dockerenv ]; then echo docker
elif [ -f /run/.containerenv ]; then echo podman
else c=$(systemd-detect-virt -c 2>/dev/null); if [ -n "$c" ] && [ "$c" != none ]; then echo "$c"; else v=$(systemd-detect-virt -v 2>/dev/null); echo "\${v:-none}"; fi; fi
echo "##systemd"; if [ -d /run/systemd/system ]; then echo yes; else echo no; fi
echo "##sudo"
if [ "$(id -u)" = 0 ]; then echo root; else
  for c in sh apt-get dnf systemctl systemd-run journalctl reboot; do
    p=$(command -v $c 2>/dev/null) || continue
    if sudo -n -l "$p" >/dev/null 2>&1; then echo "ok $c $p"; else echo "no $c $p"; fi
  done
fi
echo "##locks"
for f in /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock /var/cache/apt/archives/lock; do
  [ -e "$f" ] || continue
  if command -v fuser >/dev/null 2>&1 && $SUDO fuser "$f" >/dev/null 2>&1; then echo "held $f"; fi
done
${PACKAGE_PROCESSES} | head -n 5 | sed 's/^/proc /'
echo "##audit"; if command -v dpkg >/dev/null 2>&1; then $SUDO dpkg --audit 2>/dev/null | head -n 5; fi
echo "##df"; df -Pk / /var /boot 2>/dev/null | awk 'NR>1 {print $6"="$4}'
echo "##pending"; if [ -f /var/run/reboot-required ]; then echo yes; else echo no; fi
`;

export function parseSections(stdout: string): Record<string, string[]> {
  const sec: Record<string, string[]> = {};
  let cur = '';
  for (const line of stdout.split('\n')) {
    const m = /^##(\w+)$/.exec(line.trim());
    if (m) {
      cur = m[1];
      sec[cur] = [];
    } else if (cur && line.trim()) sec[cur].push(line.trim());
  }
  return sec;
}

/** Turns the script's answer into check lines. `host` and `user` name where to fix things. */
export function linuxReadinessLines(stdout: string, host: string): CheckLine[] {
  const sec = parseSections(stdout);
  const user = sec.user?.[0] ?? 'the user';
  const virt = sec.virt?.[0] ?? 'none';
  const systemd = sec.systemd?.[0] === 'yes';
  const packageManager = sec.pm?.[0] === 'dnf' ? 'dnf' : 'apt';
  const lines: CheckLine[] = [];

  // sudo for each command the patch run uses (D-076): its scripts through sh, the package manager, the reboot and the journal.
  const sudo = sec.sudo ?? [];
  const sudoFix = `On ${host}, as root: echo '${user} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/${user} && chmod 440 /etc/sudoers.d/${user}`;
  if (sudo[0] === 'root') {
    lines.push({ name: 'sudo for the patch commands', ok: true, detail: 'Connected as root' });
  } else {
    const entries = sudo.map((l) => l.split(' ')).map(([state, cmd, path]) => ({ state, cmd, path }));
    const needed = new Set(['sh', packageManager === 'dnf' ? 'dnf' : 'apt-get', ...(systemd ? ['systemctl', 'systemd-run', 'journalctl'] : ['reboot'])]);
    const relevant = entries.filter((e) => needed.has(e.cmd));
    const denied = relevant.filter((e) => e.state !== 'ok');
    const absent = [...needed].filter((c) => !entries.some((e) => e.cmd === c));
    lines.push(denied.length
      ? { name: 'sudo for the patch commands', ok: false, detail: `Not allowed without a password: ${denied.map((d) => d.path).join(', ')}`, fix: sudoFix }
      : { name: 'sudo for the patch commands', ok: true, detail: `Allowed without a password: ${relevant.map((e) => e.cmd).join(', ')}${absent.length ? ` (not installed: ${absent.join(', ')})` : ''}` });
  }

  const held = (sec.locks ?? []).filter((l) => l.startsWith('held ')).map((l) => l.slice(5));
  const procs = (sec.locks ?? []).filter((l) => l.startsWith('proc ')).map((l) => l.slice(5));
  lines.push(held.length || procs.length
    ? { name: 'Package manager free', ok: false, detail: `In use: ${[...procs, ...held.map((h) => `lock ${h}`)].join(', ')}`, fix: `Wait for it to finish (on ${host}: ps -ef | grep -E 'apt|dpkg|unattended'), or stop what holds the lock. A patch job finds the same and stops before changing anything.` }
    : { name: 'Package manager free', ok: true, detail: 'No package operation running, no lock held' });
  const audit = sec.audit ?? [];
  if (audit.length) {
    lines.push({ name: 'Package database', ok: false, detail: `dpkg reports unfinished work: ${audit.slice(0, 3).join(' ')}`, fix: `On ${host}: sudo dpkg --configure -a, then sudo apt-get -f install` });
  }

  const free = Object.fromEntries((sec.df ?? []).map((l) => l.split('=') as [string, string]));
  const need: Array<[string, number]> = [['/', 1024 * 1024], ['/var', 1024 * 1024], ['/boot', 150 * 1024]];
  for (const [mount, kb] of need) {
    if (free[mount] === undefined) continue;
    const have = Number(free[mount]);
    lines.push({
      name: `Free space on ${mount}`, ok: have >= kb, detail: `${Math.round(have / 1024)} MB free, ${Math.round(kb / 1024)} MB needed`,
      fix: have >= kb ? undefined : mount === '/boot' ? `On ${host}: remove old kernels (sudo apt autoremove --purge)` : `On ${host}: free space (sudo apt clean; sudo journalctl --vacuum-size=200M)`,
    });
  }

  const pending = sec.pending?.[0] === 'yes';
  if (['docker', 'podman', 'wsl', 'oci'].includes(virt)) {
    lines.push({
      name: 'Reboot possible', ok: false,
      detail: `This is a ${virt} container: it cannot be rebooted. If an update needs a reboot, the reboot step fails and the job rolls back.`,
      fix: 'Patch VMs and LXC containers this way. A Docker container is updated through its image instead, with the Update… button on the container in the overview tree.',
    });
  } else if (systemd) {
    lines.push({ name: 'Reboot possible', ok: true, detail: `systemctl reboot${virt !== 'none' ? ` (${virt})` : ''}${pending ? '; a reboot is already pending' : ''}` });
  } else {
    lines.push({ name: 'Reboot possible', ok: true, warning: true, detail: `No systemd: the job uses "reboot"${pending ? '; a reboot is already pending' : ''}` });
  }
  return lines;
}
