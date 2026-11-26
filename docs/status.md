# The Status page and the wall view

**Status** (in the menu after Overview) lists every machine and every container the app knows,
with one state each and, when it is not healthy, why, in plain words. Problems come first. Each
row links to the machine (its row under Targets) and, when a job explains the state, to that job.
The page updates itself every 30 seconds.

Nothing is probed for this page. There is no agent and no extra connection: every reason comes
from what the app already does.

| State | Shown as | Comes from |
| --- | --- | --- |
| **Down** | *Unreachable*, *Stopped*, *Gone*, *Node offline*, *Not running*, *Not back* | The connection test (the target does not answer); the state collection, after the hours set in Settings ("no answer to the state collection"); Proxmox discovery (the guest is stopped, has vanished, or its node is offline; a Proxmox node whose API does not answer); Docker discovery (a container that is not running); a job whose guest did not answer after its rollback |
| **Problem** | *Rolled back*, *Check failing*, *Job failed*, *Identity changed*, *Sign-in fails* | The job history: the last job of each kind in the last 7 days, when it rolled back (naming the health check that failed, or the install or reboot that failed), still fails a named health check after the rollback ("answers, but its health check still fails"), or failed or stopped; a later success of the same kind clears it. The connection test: an identity that is not the trusted one, a sign-in that fails |
| **Needs a look** | *Held back*, *Past deadline*, *Waiting for you*, *Collection failed*, *Node unreachable*, *End of life* | Versions held back after a rollback; the planner (an update past its deadline; a job waiting for approval); one failed state collection (before it counts as an outage); a guest whose Proxmox node does not answer (no snapshot is possible until it does); a system past its vendor's end of life |
| **Being worked on** | *Being patched*, *Being updated*, *Dry run*, *Job running* | A job running, queued or waiting for its next step on the machine, named, with when it started |
| **Healthy** | *Healthy* | With the planner's word: up to date; updates waiting for the ring's delay, until when; due in the next window; not in a ring; excluded |
| **Listed** | *Running*, *Stopped* | A guest Proxmox reports that is not a target: listed, not managed |

Health checks run inside jobs (after an update, and after a rollback), never on their own, so "a
health check fails" always means the last job's check, with its name and what it said.

## The wall view

**Open the wall view** on the Status page opens `/wall` in a new tab: the same data for a screen
on the wall. Full screen, no navigation, large type, the night look whatever theme the browser
uses, a clock, and it updates itself every 30 seconds. Machines that need a look come first as
cards with their reason; the healthy ones follow as a list of names.

It sits behind the normal sign-in: open it in the browser on the wall screen and sign in once.
When the session ends, the sign-in page shows; sign in again. There is no link that works without
signing in (a token in the address would be a password anyone who sees the screen or the browser's
history could reuse; not in this version).

A kiosk browser works well, for example Chromium on a small computer behind the screen:

```sh
chromium --kiosk https://liminal.lan/wall
```
