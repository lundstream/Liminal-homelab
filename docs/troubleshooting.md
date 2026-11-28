# Troubleshooting

## Start here

- **The overview's first line** says what needs attention, each item with a link
  to where it is fixed.
- **A job page** shows every step, its error, and every log line, including the
  exact command or Proxmox API call that failed and its exit code or HTTP status.
  *Copy log as text* puts the whole job on the clipboard with secrets removed;
  *Download* saves it as a file.
- **The app's own log**: on the VM, `cd /opt/liminal-homelab && docker compose logs
  --tail 200 app`.
- **The audit log** (Settings, Audit log): who did what, when.

## Connection tests

A test stops at the first stage that fails and says which:

| Message | Meaning and fix |
| --- | --- |
| *Host name could not be resolved* | The name does not resolve on the Liminal VM. Use the IP address or fix DNS there. |
| *Connection refused* | Nothing listens on that port, or a firewall rejects it: sshd not running, wrong port, Proxmox API not on 8006. |
| *Timed out connecting* | The machine is off, or a firewall drops the traffic silently. |
| *New host key ... confirm it* | First contact: compare the fingerprint with the machine (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`, on Windows `C:\ProgramData\ssh\ssh_host_ed25519_key.pub`), then trust it. |
| *Host key changed* | The machine presents a different key than the one trusted. Expected after a reinstall; otherwise do not trust it until you know why. |
| *New TLS certificate* / *TLS certificate changed* | Proxmox: compare with `openssl x509 -in /etc/pve/local/pve-ssl.pem -noout -fingerprint -sha256` on the node (`pveproxy-ssl.pem` if you installed your own). A renewed certificate changes the fingerprint; confirm the new one. |
| *Authentication failed: the key is not authorized* | The public key is not in the right `authorized_keys`, or the user name is wrong. Windows: see below. |
| *API token rejected* | The token id must be `user@realm!tokenname` (for example `liminal@pve!patch`) and the secret the one shown when it was created. |
| *Permission denied: the token lacks a privilege* | The test names the privilege; add it to the role (docs/setup-proxmox.md). |
| *sudo needs a password* | Linux: the user needs passwordless sudo (docs/setup-linux.md). |

### Windows

- **Key not accepted** for an administrator: the key must be in
  `C:\ProgramData\ssh\administrators_authorized_keys`, and that file must allow
  only Administrators and SYSTEM. `icacls.exe` on the file must list exactly
  `BUILTIN\Administrators` and `NT AUTHORITY\SYSTEM`; fix it with
  `icacls.exe C:\ProgramData\ssh\administrators_authorized_keys /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'`.
  sshd's own log: Event Viewer, Applications and Services Logs, OpenSSH,
  Operational.
- **Administrator: not an administrator**: the account must be in the local
  Administrators group (on a domain controller, the domain's built-in
  Administrators group).
- **Windows Update service disabled**: set `wuauserv` to Manual.
- **The helper install fails**: the job log has the PowerShell call, the exit
  code, stderr and stdout. The usual cause is an antivirus or a policy blocking
  scripts in `C:\ProgramData`, or a scheduled-task policy.
- **Windows Update failed** in a patch job: the job log has the result code and
  HRESULT of each update. On the guest, the helper's own files are
  `C:\ProgramData\LiminalHelper\logs\<job>.log` and `done\<job>.result.json`.

## Jobs

| What the job says | Meaning |
| --- | --- |
| *not linked to a Proxmox guest* (stopped) | The machine has no VM link, so there is no safety net. Machines, the machine, Edit, *Runs in Proxmox guest*. |
| *The storage cannot snapshot ... and no backup storage* (stopped) | The guest's disks cannot snapshot and no backup storage is available. Add a backup storage (a PBS) or move the disks. |
| *The backup ... did not complete* (stopped) | The vzdump log is in the job log. Usually a full storage. |
| *a backup is not allowed* (stopped) | The Proxmox Backup Server guest is never its own safety net; it needs snapshot-capable storage. |
| *The update failed ... on a domain controller that has other DCs* (stopped) | Restoring a DC snapshot next to other DCs can cause USN rollback, so it is not done automatically. Fix forward, or roll back by hand with the snapshot the job names (docs/first-real-test.md, *Rolling back by hand*) if you know it is safe. A single DC is rolled back automatically. |
| *Preflight* failed | The failing check is named: free space, another package operation running, the helper missing or outdated. |
| *rolled back* | The health check failed after updating and the safety net was restored. The versions it tried are held back (the target's updates show *held back*; *Offer again* releases them). Newer versions are offered as usual. |
| *The maintenance window closed before the job could start* | The window was too short or another job on the same node ran long. The next window gets a new job. |
| *The maintenance window closed at HH:MM UTC before anything was changed on the machine* | The job started in its window, but its preflight (or a restart of the app) took it past the window's end before its first change. No job begins to change a machine outside its window; a job that has begun is allowed to finish, with its health check and rollback. The next window gets a new job (a job you started yourself: start it again). |
| *No verified safety net is recorded for this job* | The job reached the step that changes the machine without a safety net that its own safety-net step recorded (for example after the app was stopped at the wrong moment). Nothing was changed. Run the job again; its preflight says whether a snapshot or backup can be made. |
| Waiting for approval | The ring uses approve mode: open the job and approve it. |

A Proxmox call that fails shows in the log as the call itself
(`POST /api2/json/nodes/pve/qemu/105/snapshot snapname=...`), the HTTP status and
the response, or, for a task, its UPID, exit status and the end of its task log.

## Containers

- **No update found for a local image**: images built on the host have no registry
  digest. Exclude them with a reason.
- **Docker Hub rate limit**: registries are asked at most every 6 hours (Settings,
  Patching and schedules). Lower it only if you are logged in to Docker Hub on
  the host.
- **Compose files not readable**: the SSH user must be able to read the project's
  compose files and its working directory.

## Mail

The test mail (Settings, Mail and notifications) shows the server's answer or one
of these:

| Message | Fix |
| --- | --- |
| *rejected the user name or password* | Wrong login. Many providers need an app password. |
| *TLS certificate ... could not be verified* | The server's certificate is self-signed or from a private CA. For a relay on your LAN, turn off certificate verification for it. |
| *TLS failed ... does not match the port* | Port 465 uses TLS, 587 uses STARTTLS. |
| *did not offer STARTTLS* | Use TLS on 465, or *None* for a LAN relay without TLS. |
| *Connection refused* / *No answer* | Host or port wrong, or outbound SMTP blocked by the firewall or the provider. |
| *refused a sender or recipient address* | The server does not accept that sender for your login, or the recipient. |

Recent events and what happened to their mail (sent, failed, retrying, mail off)
are listed under Notifications.

## Notifications: ntfy and Discord

Settings, Mail and notifications, *Other channels* sends the events that are mailed at once
(rollbacks, failed rollbacks, jobs stopped without a safety net, approvals, unreachable machines,
missed deadlines and schedules, and failed jobs if you turned that on) to ntfy topics and Discord
webhooks too, with the same words as the mail, whether or not mail is set up. Events raised before a
channel was added are not sent to it.

- **ntfy**: the topic's address, `https://ntfy.example.com/<topic>` (http only for a server on your own
  network), and an access token if the server needs one. The app publishes with ntfy's JSON API: the
  title is the mail's subject, the message the mail's text, a rollback is priority 5.
- **Discord**: the webhook's address (the channel, *Edit*, *Integrations*, *Webhooks*, *Copy Webhook
  URL*). Mentions are switched off, so a text that contains @everyone pings no one.

The address of a channel is a secret (anyone who has it can post there or read the topic): it is stored
encrypted, shown afterwards only as its server (`https://ntfy.example.com/…`), and never written to a
log or an error. *Send a test* sends one message at once. A failure is retried after 1, 2, 4, 8 and 16
minutes, then given up; the channel's row shows its last deliveries and why one failed:

| Shown | Fix |
| --- | --- |
| *answered HTTP 401 / 403* | ntfy: the topic needs a token, or the token cannot write to it. Discord: the webhook was deleted; make a new one. |
| *answered HTTP 404* | Discord: the webhook does not exist any more. |
| *(a redirect; not followed)* | The address points somewhere that forwards; give the final address (https, the right host). |
| *could not be reached* | Host or port wrong, or the app's VM cannot reach it. |

## Sign-in

- **Too many failed attempts** (the answer says how long to wait): five failures
  from one address stop sign-in from that address for 15 minutes. For a browser
  that has never signed in here (no device cookie), five failures for one user
  name from anywhere start a short delay that doubles from 30 seconds and stops
  at 5 minutes. A browser you have signed in from before is not delayed by other
  people's failures. Wait, or restart the app (`docker compose restart app`),
  which clears every count.
- **Forgotten password**: `docker compose exec app node server/dist/cli.js
  reset-password <username>` prints a new one and signs out every session.
- **The phone with the authenticator app is lost**: sign in with one of the
  recovery codes (in the code field) and set the second factor up again in
  Settings, Account and segmentation. Codes lost too: on the app's VM, in
  `/opt/liminal-homelab`, run `docker compose exec app node server/dist/cli.js
  disable-2fa <username>`. It turns the second factor off, ends every session of
  that user and writes the audit log (`auth.second_factor_disabled_cli`); the
  password stays as it is. It works only from the machine's own console: nothing
  on the web turns the second factor off without a code.
- **"Confirm with your second factor"** (a small dialog): with the second factor
  on, adding or changing a connection or a secret, adding a script, a package or
  a new version of one, updating the app, and turning the second factor off, ask
  for a code again; it then counts for 5 minutes in that browser.
  Cancelled, the action says "Not done: this needs a code from your
  authenticator app."
- **"Password right, no code given" in the sign-in log** at a time you did not
  sign in: someone knows the password. Change it (Settings, Account and
  segmentation) and end the sessions you do not recognise there.

## The app

- **Does not start, "Secret key file not found"**: `/etc/liminal/secret.key` is
  missing. Restore your copy (docs/backup-restore.md); without it, credentials
  must be entered again.
- **Does not start, "must be 32 bytes"**: the key file was changed; restore it.
- **Permission denied on the key**: it must be owned by uid 1000 and mode 400
  (`chown 1000:1000 /etc/liminal/secret.key && chmod 400 /etc/liminal/secret.key`).
- **Maintenance windows run at the wrong hour**: windows use the time zone in
  `.env` (`TZ=Europe/Stockholm`). Change it and `docker compose up -d`.
- **The browser warns about the certificate**: expected with the self-signed one.
  Put your own `cert.pem` and `key.pem` in `/etc/liminal/tls/` and
  `docker compose restart app`.
- **The disk fills up**: image scan data lives in the app's volume
  (`docker system df -v`); old backups are pruned to 14.
