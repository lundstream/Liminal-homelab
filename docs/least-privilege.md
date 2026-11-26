# Least privilege for each credential

Liminal Homelab is agentless: it connects out with the credentials you give it.
Each credential should allow exactly what Liminal does with it and nothing more.
All secrets are encrypted at rest with a key stored outside the database
(`/etc/liminal/secret.key` on the Liminal VM).

## Proxmox VE: API token with a dedicated role

Liminal uses the API for inventory, snapshots, backups and starting guests.
Create a dedicated user, role and token on the node (as root, in a shell on the node):

```sh
pveum user add liminal@pve --comment "Liminal Homelab"
pveum role add LiminalPatch -privs "Sys.Audit VM.Audit VM.Snapshot VM.Snapshot.Rollback VM.Backup VM.PowerMgmt Datastore.Audit Datastore.AllocateSpace SDN.Use VM.GuestAgent.Audit VM.Migrate"
pveum acl modify / -user liminal@pve -role LiminalPatch
pveum user token add liminal@pve patch --privsep 0
```

The last command prints the token secret once. In Liminal, add a credential of
type *Proxmox API token* with token id `liminal@pve!patch` and that secret.

| Privilege | Why Liminal needs it |
| --- | --- |
| Sys.Audit | Node status, versions, task status and logs |
| VM.Audit | List guests and read their configuration |
| VM.Snapshot | Create and delete the safety-net snapshot before patching a guest |
| VM.Snapshot.Rollback | Roll a guest back when its health check fails |
| VM.Backup | Take a vzdump backup when the guest's storage cannot snapshot |
| VM.PowerMgmt | Start a guest after rollback; check guests are running after a host reboot |
| Datastore.Audit | Read backups on storages (freshness and verification before host patching) |
| Datastore.AllocateSpace | Write the vzdump backup and snapshot data to a storage |
| SDN.Use | Restore a backup over a guest: Proxmox VE 8 and later check it on every bridge the guest uses (`/sdn/zones/localnetwork/vmbr0`). Without it the backup is taken but cannot be restored, so the app treats such a backup as no safety net (found on the lab, item 29) |
| VM.GuestAgent.Audit | Optional. Read guest IP addresses through the QEMU guest agent, to match guests to targets (PVE 8: `VM.Monitor` instead) |
| VM.Migrate | Optional. Only for clusters: move guests away before a node is patched |

Notes:

- `--privsep 0` makes the token carry the user's permissions. With `--privsep 1`
  you must also grant the role to the token itself:
  `pveum acl modify / -token 'liminal@pve!patch' -role LiminalPatch`.
- The ACL is on `/` so new guests and storages are covered automatically. You can
  narrow it to `/vms` and `/storage` paths plus `/nodes/<node>` and `/sdn/zones` if you prefer.
- On Proxmox VE 8 replace `VM.GuestAgent.Audit` with `VM.Monitor`.
- The token cannot change node configuration, users, or the firewall.

## Proxmox VE: SSH to the node

Package upgrades on the node (`apt update`, `apt dist-upgrade`), kernel checks, the
host configuration backup and the reboot need root on the node. The API has no
safe equivalent. Use a dedicated key for Liminal in `/root/.ssh/authorized_keys`.
To narrow it further, prefix the key with `from="<Liminal VM IP>"` so it only
works from the Liminal VM:

```
from="192.168.1.50" ssh-ed25519 AAAA... liminal-homelab
```

## Linux guests (VMs and LXC)

A dedicated user with the key and passwordless sudo:

```sh
useradd -m -s /bin/bash liminal
install -d -m 700 -o liminal -g liminal /home/liminal/.ssh
echo 'from="192.168.1.50" ssh-ed25519 AAAA... liminal-homelab' > /home/liminal/.ssh/authorized_keys
chown liminal:liminal /home/liminal/.ssh/authorized_keys && chmod 600 /home/liminal/.ssh/authorized_keys
echo 'liminal ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/liminal && chmod 440 /etc/sudoers.d/liminal
```

Why full sudo rather than a list of commands: Liminal runs the package manager
non-interactively, reboots, and reads logs and service state. A command allowlist
for apt or dnf is not a real boundary (package scripts run as root), so it would
only add breakage without adding safety. The `from=` restriction on the key is the
meaningful control.

## Windows Server guests

OpenSSH Server with a key for a local or domain account in the local
Administrators group. Installing updates requires administrator rights; Windows
does not allow it from a remote session, so Liminal installs a small helper with an
on-demand scheduled task that runs as SYSTEM (no listener, no outbound
connections, no stored credentials). Keys for administrators go in
`C:\ProgramData\ssh\administrators_authorized_keys`. See `setup-windows.md`.

On a domain controller there are no local accounts: use a dedicated domain
account that is a member of the built-in Administrators group of the domain
(not Domain Admins or Enterprise Admins unless you have no other choice).

## Docker hosts

The SSH user must be able to use the Docker socket: membership in the `docker`
group. Be clear about what that means: access to the Docker socket is equivalent
to root on that host. Liminal reads containers and images, pulls images and
recreates containers, which all need that access. Use the same dedicated
`liminal` user as for the Linux guest and restrict the key with `from=`.

## SMTP

An account that can only send mail. A dedicated mailbox or an app password is
better than your main account password.

## AI backends (optional)

An API key limited to the model you chose, with a spending limit where the
provider supports one. A local Ollama server needs no key.

## Proxmox Backup Server (optional, read only)

| Credential | Rights | Why |
| --- | --- | --- |
| API token `liminal@pbs!status` (and its user) | role **DatastoreAudit** on `/datastore/<datastore>` | Lists the backups of each guest with their time, size and verify state. Cannot read backup data, back up, prune, delete or change anything. The app checks this in its test (Settings, Backups) and fails the line *Token rights* if the token can do more. Its secret is sealed like every other secret. Setup: docs/setup-proxmox.md, Backup status |
