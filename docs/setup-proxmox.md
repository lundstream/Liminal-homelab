# Proxmox VE: setup

Liminal uses the Proxmox API (with a token) to see your guests and to take the
snapshot or backup that makes patching a guest safe, and SSH to the node to read
the node's own package and kernel state. Add the node before its guests: the
guests are linked to their VMs through it.

## 1. A user, a role and a token

In a shell on the node, as root:

```sh
pveum user add liminal@pve --comment "Liminal Homelab"
pveum role add LiminalPatch -privs "Sys.Audit VM.Audit VM.Snapshot VM.Snapshot.Rollback VM.Backup VM.PowerMgmt Datastore.Audit Datastore.AllocateSpace SDN.Use VM.GuestAgent.Audit VM.Migrate"
pveum acl modify / -user liminal@pve -role LiminalPatch
pveum user token add liminal@pve patch --privsep 0
```

The last command prints the token secret once; copy it. On Proxmox VE 8 use
`VM.Monitor` instead of `VM.GuestAgent.Audit`. Why each privilege is needed:
docs/least-privilege.md.

## 2. The credential and the target

1. **Machines, Credentials, Add credential**: type *Proxmox API token*, a name of
   your choice (for example `proxmox token`), token id `liminal@pve!patch`, the
   secret.
2. **Machines, Add machine**: type *Proxmox node*, a name (the node's, for example
   `pve`), its address, API port 8006, the token you just saved, and *New key for
   this node* for SSH (or *None* for inventory only).
3. If you chose a new key, the app shows its public half. Put it in
   `/root/.ssh/authorized_keys` on the node, ideally limited to the Liminal VM:
   `from="192.168.1.50" ssh-ed25519 AAAA... liminal-homelab`.
4. **Test.** The first test stops at two identities you confirm once:
   - the TLS certificate of the API. Compare the fingerprint with the node:
     `openssl x509 -in /etc/pve/local/pve-ssl.pem -noout -fingerprint -sha256`
     (or `pveproxy-ssl.pem` if you installed your own certificate);
   - the SSH host key: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`.

   After that the test checks the token's privileges and reports any that are
   missing.

Within a minute, discovery lists the node, its VMs and LXC containers on the
overview.

## What makes a guest safe to patch

Before any change to a guest, Liminal takes a **snapshot without RAM state**. If
the guest's disks are on storage that cannot snapshot (LVM-thick, raw files on a
directory storage), it takes a **backup** instead and checks the backup exists on
the storage before going on. If neither is possible, the job stops and changes
nothing.

- Snapshot-capable storage: ZFS, LVM-thin, Ceph RBD, qcow2 on directory or NFS.
- The backup goes to the storage set under Settings, Patching and schedules, or
  the first backup storage (a Proxmox Backup Server first).
- The Proxmox Backup Server guest is never its own safety net.
- Snapshots are deleted 24 hours after a successful job (configurable); after a
  rollback they are kept 7 days.

## Linking guests to their VMs

Each Linux or Windows target is matched to its VM or LXC container by IP address
or host name. VMs report their addresses through the QEMU guest agent (install
`qemu-guest-agent` in the guest and enable the agent in the VM's options);
otherwise matching uses the name. If it does not match, set it by hand: Machines,
the machine, Edit, *Runs in Proxmox guest*. A guest without a link has no safety
net, and its patch jobs stop before changing anything.

## The node itself

The node's pending updates, kernel and Proxmox version are shown. Patching the
node is not in this version: nothing on the node is changed.

## Backup status (Proxmox Backup Server, optional)

The app can show, for each guest, its newest backup on a Proxmox Backup Server, how old it is and
whether the server has verified it (Settings, Backups). It reads the list of backups and nothing else:
it never reads backup data, and never prunes, deletes or changes anything on the server.

As root on the backup server, a user with one token and the role **DatastoreAudit** on each datastore
it should read. Proxmox Backup Server gives a token at most what its user has, so both get the role:

```sh
proxmox-backup-manager user create liminal@pbs
proxmox-backup-manager user generate-token liminal@pbs status      # prints the secret once
proxmox-backup-manager acl update /datastore/<datastore> DatastoreAudit --auth-id liminal@pbs
proxmox-backup-manager acl update /datastore/<datastore> DatastoreAudit --auth-id 'liminal@pbs!status'
proxmox-backup-manager cert info | grep Fingerprint                # to compare in the app
```

In the app, Settings, Backups: the server's address, port 8007, the token id `liminal@pbs!status` and its
secret, and how many days old a guest's newest backup may be (default 7). **Test the server** shows the
server's certificate: compare it with the fingerprint above and **Trust and continue**. The test then checks
that the token is accepted, that it sees a datastore, and that it has **no more rights than it needs**: any
privilege other than `Datastore.Audit` (DatastoreBackup, DatastorePowerUser, Admin and the like) fails
the line *Token rights*, naming each one. Backups are read every hour, and on **Read the backups now**.
Guests are matched by their type and VMID (`vm/9002`, `ct/105`), in every namespace of every datastore
the token can see.
When the same type and VMID belongs to two guests the app knows (two standalone nodes), or its
backups are in more than one namespace (several nodes sharing one server), the app cannot tell whose
they are: it says *Backup unclear* for that guest instead of calling it backed up or not. A guest's
backups in two datastores of the same namespace (a mirror) are fine.
