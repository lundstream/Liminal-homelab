# The Status page and the wall view

**Status** (in the menu after Overview) lists every machine and every container the app knows,
with one state each and, when it is not healthy, why, in plain words. Problems come first. Each
row links to the machine's own page (Machines) and, when a job explains the state, to that job.
The page updates itself every 30 seconds.

Nothing is probed for this page. There is no agent and no extra connection: every reason comes
from what the app already does.

| State | Shown as | Comes from |
| --- | --- | --- |
| **Down** | *Unreachable*, *Stopped*, *Gone*, *Node offline*, *Not running*, *Not back* | The connection test (the target does not answer); the state collection, after the hours set in Settings ("no answer to the state collection"); Proxmox discovery (the guest is stopped, has vanished, or its node is offline; a Proxmox node whose API does not answer); Docker discovery (a container that is not running); a job whose guest did not answer after its rollback |
| **Problem** | *Check failing*, *Job failed*, *Job stopped*, *Identity changed*, *Sign-in fails*, *Certificate expired* | The job history: the last job of each kind in the last 7 days, when the machine still fails a named health check after a rollback ("answers, but its health check still fails"), or failed or stopped; a later success of the same kind clears it. The connection test: an identity that is not the trusted one, a sign-in that fails. The certificate watch: a Proxmox node whose API certificate has expired |
| **Needs a look** | *Past deadline*, *Waiting for you*, *Collection failed*, *Node unreachable*, *End of life*, *Exploited CVE waiting*, *Certificate expires* | A pending update that fixes a vulnerability in CISA's catalogue of known exploited ones, as a source the vulnerability watch read says (item 47; with the source and when it was fetched); the planner (an update past its deadline; a job waiting for approval); one failed state collection (before it counts as an outage); a guest whose Proxmox node does not answer (no snapshot is possible until it does); a system past its vendor's end of life; a Proxmox node whose API certificate has fewer days left than the number set in Settings, Certificates |
| **Being worked on** | *Being patched*, *Being updated*, *Dry run*, *Job running* | A job running, queued or waiting for its next step on the machine, named, with when it started |
| **Healthy** | *Healthy* | With the planner's word: up to date; updates waiting for the ring's delay, until when; due in the next window; not in a ring; excluded |
| **Listed** | *Running*, *Stopped* | A guest Proxmox reports that is not a target: listed, not managed |

Health checks run inside jobs (after an update, and after a rollback), never on their own, so "a
health check fails" always means the last job's check, with its name and what it said.

**How the machine is now comes first; what its last job did comes after** (item 60). A machine whose
update was rolled back and that passed its health check again is *Healthy*: that is its state, said
first. Under it, marked *Last job*, come *Rolled back* (what failed, and that it passed its check again)
and *Held back* (the versions of the failed run, not tried again on their own; newer versions are
offered as usual). They never make the row a problem. A machine whose check still fails after the
rollback, that does not answer after it, or whose last job failed or stopped is not healthy, and that
is said first. Each reason is one short sentence in plain words; *details* shows the whole of it (the
check, the command, the exit code) and *Open the job* the job itself.

Below the machines, a section **Certificates** lists the certificates that are not a machine's: the
backup server's, this app's own and the addresses added in Settings, Certificates, each with its
days left, from the certificate watch's last check (every 6 hours; docs/certificates.md). It is on
the wall view too.

## The wall view

**Open the wall view** on the Status page opens `/wall` in a new tab: the same data for a screen
on the wall. Full screen, no navigation, large type, the night look whatever theme the browser
uses, a clock, and it updates itself every 30 seconds. Machines that need a look come first as
cards with their reason in one short sentence and its time, large enough to read across a room, with
no command and no job number; the healthy ones follow as a list of names, a machine whose last job
rolled back with that word and its time beside its name.

It sits behind the normal sign-in: open it in the browser on the wall screen and sign in once.
When the session ends, the sign-in page shows; sign in again. There is no link that works without
signing in (a token in the address would be a password anyone who sees the screen or the browser's
history could reuse; not in this version).

A kiosk browser works well, for example Chromium on a small computer behind the screen:

```sh
chromium --kiosk https://liminal.lan/wall
```

## This app's own state

A patching tool should show its own patch state. The overview has a card **This app**, and
**Settings, This app** has the details:

- **What runs**: the version, the commit the image was built from, when it was built (both build
  arguments set by `deploy/install.sh` and `deploy/update.sh`), and each container of the stack with
  its image, image id and registry digest. The containers are recorded by `deploy/lib/record-running.sh`,
  which the two scripts run after they start the stack; it writes `/etc/liminal/state/running.json`, which
  the app reads (mounted read only) and never writes. An install from before this version shows "not
  recorded" until its next update; a record from another commit than the running image is said to be one.
- **Its own image**: once a day, and on **Scan now**, the bundled Trivy scans the app's own file system:
  the operating system packages of its image, its npm dependencies, and Trivy itself. Offline: it uses
  the vulnerability database the image scans of your Docker hosts keep in the app's cache, and never
  downloads anything itself. Without a database (no Docker host scanned yet) the scan fails and says so.
  The findings are counted by severity and by place (operating system, npm dependencies, other), one
  row per CVE and package.
- **Said plainly**, as for your machines: a scan that failed (with the error, and the last good scan's
  findings with their date), a scan older than two days, a database older than a week, and the critical
  and high findings that have a fix (update the app: `git pull`, then `deploy/update.sh`, which also
  pulls the newest base image). Findings with no fix released are listed and counted, but ask nothing of
  you, as on the overview's verdict for your machines.

The image is built to carry as little as it needs: Debian's security updates are installed when it is
built, and the npm, npx and corepack of the Node base image are left out (the app never runs them).
The database container (`postgres:18-alpine`) is shown by its digest but not scanned: scanning it
would mean fetching it from its registry.

## Outside services (optional module)

With the module **Outside services** on (Settings, Modules; off by default), the Status page and the
wall view get a section saying whether services outside the home are up, from each service's own
status page:

| Service | Address | Why it is there, or not |
| --- | --- | --- |
| GitHub | `https://www.githubstatus.com` | Atlassian Statuspage; documented at githubstatus.com/api; public JSON, no account or key |
| Cloudflare | `https://www.cloudflarestatus.com` | Atlassian Statuspage; documented at cloudflarestatus.com/api: "All endpoints are public and need no authentication" |
| Microsoft 365 | not offered | Its service health is in the admin center and the Graph API, both behind a sign-in to a tenant; the public page status.cloud.microsoft documents no feed |
| Steam | not offered | Valve documents no status endpoint; its Web API needs a key and has no status interface. Sites like steamstat.us are third parties, which the module does not use |
| Battle.net | not offered | Blizzard documents no status feed; its API needs OAuth client credentials, and its support pages need a sign-in |

Any other status page made with Atlassian Statuspage can be added on the module's page (Outside
services, linked from the section): a name and its https address.

**Nothing is fetched from an address until you confirm it** on that page (*Confirm this address*; for
a service you add, *Confirm this address and add*). After that, every ten minutes and on *Check now*,
two small files per service: `/api/v2/status.json`, and `/api/v2/incidents/unresolved.json` only when
something is wrong. Each request goes only to the confirmed address, does not follow a redirect, and
gives up after 15 seconds; the answer is read as plain data (the status, its description, at most five
incident names), never as a page. *Stop checking* unconfirms an address. The requests name a plain
client (`homelab-outside-status/1.0`), nothing about you or your installation.

## Portals

**Portals** (in the menu) is a page of links to the admin pages of your home, grouped: the Proxmox
nodes, the router, the NAS, whatever you use. You add, edit, group and remove them (a group is a name
you type; links with the same group are shown together). Each is a plain link that opens in a new tab
without a referrer and without access to the page that opened it (`rel="noopener noreferrer"`).

- **Only http and https**, with a host and no user name or password in the address (it would be shown
  to anyone who sees the page); anything else is refused when saved.
- **The app never visits them**: it does not fetch, probe or check whether they answer. They are links
  for your browser.
- **Suggestions** come only from what the app already knows: each Proxmox node under Machines (its API
  port), the backup server of Settings, Backups, and the app's own address from Settings, Mail. Nothing
  is found by looking around the network, and nothing is added until you choose *Add…* and *Save*.
- **On the wall view** only when you tick *Show these links on the wall view* on the page.
