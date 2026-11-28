# Verification log

What has been checked, against what, and whether that was a real service or a
fake. Newest session first. "Real" means the app's own code talked to a real
program over the network (sshd, the Docker daemon, apt, an SMTP server, Trivy, an
Ollama server). "Fake" means the in-memory fake providers (`LIMINAL_DEV_FAKES=1`,
`server/src/providers/fake/`) or a stub of an API in a test.

The first section (the lab, items 24 to 28) ran on a Proxmox VE node the owner lent for
the first real test, with VMs built for it: real Proxmox snapshots and rollbacks, a real
Debian 13 VM with systemd, a real Windows Server 2025 (docs/lab.md). Nothing in this log
touched the owner's own Proxmox node, its VMs or his Windows machines. Before the lab, the
only real targets were the dev containers from `docker-compose.dev.yml`: `linux-target`
(Debian 13 with sshd, no systemd) and `docker-target` (Docker-in-Docker with sshd), plus
`mailpit` for mail; and read-only inference on the owner's LAN Ollama (192.168.1.100)
with a model that was already there (`qwen2.5:14b`); nothing was pulled or changed.

How to repeat it: `scripts/verify-dev.mjs` drives the running dev API over HTTP
(`linux`, `docker`, `compose`, `stop`, `mail`, `logs-on`, `logs`, `log <job id>`),
and `scripts/read-mailpit.mjs <since>` prints the mails mailpit received.

## 2026-11-28, brief continuation 10: items 63 to 67 (branch next)

A second outside review (ChatGPT, reading main b7083fc without running it) made claims against six promises. Each was
shown by a test, or by reading, before anything changed (D-226 to D-229).

### Items 63 and 65: jobs, the window, sign-in and secrets

- **Only against fakes** (`jobs/safety-window.test.ts`, `http/promises-c10.test.ts`, one test in
  `jobs/transitions.test.ts`; every test that shows a fault failed on b7083fc): a runner made to die right after it saved
  a failed snapshot (or a failed install) as a failed step, and a second runner after the lease, on the fake world; the
  last guard for patching, the chain of scripts and installs and a container update; a container "in the next window"
  through the API; a job claimed a minute before its window closed (a preflight made slow with the fake clock) and one
  resumed the next day; a machine linked to another guest under a job (on b7083fc VM 101's backup was restored over VM
  104); a deletion that waits on a job's insert held open in a second connection (real Postgres locks); a command check
  for a container; the approval of a job with no stored ring; a stale sign-in made with a database read let through and
  then changed under it; a second reboot after a runner died (the written-down limitation, docs/known-limitations.md).
- **Real, on the workstation**: the setup token test starts the real server (`src/index.ts`) on an empty test database
  and reads all it prints; the demo's command line refused with `LIMINAL_DEMO=1` (a real child process against the test
  database); an HTTP check named by `httpCheck` against a real local HTTP server.

### Item 64: restoring and updating the app itself

- **Real, in Docker on the workstation** (the install test, 28 November about 02:40 to 03:15 Swedish time): restore cases
  9 to 13 with a stand-in `docker` on the PATH that runs the real one and makes the moment happen: a job claimed just
  before the app stops, a failing query for the jobs, two restores at once, the script killed between the renames, a
  rename that fails while going back. With the restore.sh of b7083fc mounted over it (`RESTORE_SH_FROM`, `KEEP_GOING=1`)
  cases 1 to 8 passed and 9 to 12 failed: the restore swapped over the claimed job, went on when the query failed, ran
  beside a second one, and after the kill there was no database named `liminal`. With the new script all fifteen
  passed, and the rest of the install test (install, idempotent run, backup, restore, the update with the new
  acceptance).
- **Real, in a Debian container with stubs**: `deploy/dev/update-check/run.sh` (docker, git and curl stubbed): the
  update.sh of b7083fc printed "updated" and exited 0 with a failing own check; the new one refuses it and an old commit
  still answering, prints the commands that go back, and accepts "starting" then ok. `deploy/dev/self-update-test/run.sh`:
  the self-update.sh of b7083fc wrote a refusal without the job's id; the new one names it.
- **Real, on the lab**: `next` c82a63e deployed to lab-app with the README's update, whose new acceptance passed
  ("updated ... (commit c82a63e...); its own check says ok", checked from outside on `/api/v1/health`); then, after a
  snapshot `before-64` of VM 9001, all fifteen cases of `restore-checks.sh` on the lab's real database (03:21 to 03:27
  Swedish time), `ALL RESTORE CHECKS PASSED`; after it, from outside: `selfCheck` ok and only the database `liminal`.
  lab-app rolled back to `before-64` and the snapshot deleted.

### Item 67: the review's findings, the gate, two more real runs, the demo from a fresh clone

- **Only against fakes**: the three findings of the session's own review, each with a test that failed before its fix
  (`self-update.test.ts`, "item 67": a hand rollback to the job's snapshot no longer hands the update over again;
  `safety-window.test.ts`, "item 67": a credential is not moved or replaced under an active job). Restore case 14 (a job
  claimed just before the stop, then one failing query) in `restore-checks.sh`.
- **Real, on the lab: the release gate** `c10-close` on c03da7b (28 November 03:45 to 03:50 Swedish time): the deploy
  through the README's update, accepted by its new check (commit and own check); scenario B on lab-linux exactly as
  the guide says, "Rolled back after a failed health check; healthy again", **checked from outside**: `qmsnapshot`,
  `qmrollback`, `qmstart` by `liminal@pve` OK; kernel 6.12.41, libc6 2.41-12, openssh-server 1:10.0p1-7 as before, 125
  upgradable, marker check 0; 126 held in the app, then offered again. The apt timers stayed off (D-195). Pictures
  `gate-c10-close-*` in docs/competition/screens/real/.
- **Real, on the lab: a patch whose snapshot fails** (`node scripts/lab-c10.mjs snapfail c10-snapfail`, 03:50 to 03:51):
  lab-linux locked by root (`qm set 9002 --lock backup`), then *Patch now* in the browser. The preflight passed (Proxmox's
  feature query does not look at locks), the snapshot was refused: "Snapshot liminal_048f48ae684c failed: task ...
  ended with exit status "VM is locked (backup)"", and the job ended *failed* at its safety-net step with every later
  step skipped. **Checked from outside**: the same packages (kernel, libc6, openssh-server, systemd), 125 upgradable
  before and after, no new snapshot. The lock removed (`qm unlock 9002`), checked with `qm config`.
- **Real, on the lab: a job approved for a window that closes before its first change** (`node scripts/lab-c10.mjs
  window c10-window <job>`, 03:51 to 03:56): a ring "Lab c10 window" in approve mode with lab-linux in it; the planner
  made its job (waiting for approval); the ring's window moved so it ended at 03:56:00; *Approve for next window*
  through the API. A watcher on lab-app froze the app's container (`docker pause`) the moment the job was claimed
  (03:54:19), and thawed it at 03:56:15, after the window. The job's next step came after the window: "cancelled: The
  maintenance window closed at 02:56 UTC before anything was changed on the machine; nothing was done". **Checked from
  outside**: no snapshot, the same packages, 125 upgradable. lab-linux left the ring afterwards. (The first try stopped
  before the approval: a request after a minute's wait met a connection the app had closed; the script now sends such a
  request once more.)
- **Real, in Docker on the workstation**: the demo from a fresh clone of `next` (c03da7b) from GitHub, with its own
  project name, image tag and port (8094): *Patch now* on web-lab failed its health check and rolled back in 26
  seconds ("Rolled back: web-lab is back in its earlier state and healthy"). In its container, `node server/dist/cli.js
  reset-password demo` and `disable-2fa demo` were refused ("This is the demo: its administration commands are switched
  off"), exit 1. Its containers, network and image removed afterwards.
- **Real, on the lab: restore case 14** on lab-app (c03da7b, after a snapshot `before-67` of VM 9001; 03:56 to 04:08):
  with the restore.sh of c82a63e (before the review's fix) put in its place, cases 1 to 13 passed and 14 failed ("a
  restore swapped over a claimed job after a failed query": the claimed job was gone and the app ran on the backup's
  data); with the fixed restore.sh all sixteen cases passed, `ALL RESTORE CHECKS PASSED`, `selfCheck` ok afterwards from
  outside. lab-app rolled back to `before-67` and the snapshot deleted.

## 2026-11-27 and 28, brief continuation 9: items 59 to 62 (branch next)

An outside review (ChatGPT, reading main 4d22fac without running it) reported three defects. Each was shown by a test
that fails on 4d22fac before anything was changed (D-220 to D-222).

### Item 59a: a job runs in the window it was planned in

- **Only against fakes** (`jobs/window-ring.test.ts`, one test in `services/schedules.test.ts`): on 4d22fac a container
  in a ring with a Sunday window, approved "for the next window" on a Wednesday, was queued with no start time and ran
  on Wednesday (a Docker host never has a ring, so the host's ring was never there); a machine taken out of its ring, a
  deleted ring, a window schedule's job and the API's "next window" on a machine in no ring did the same. 5 of the 6
  new tests and the schedule test failed on 4d22fac and pass now.

### Item 59b: a restore never leaves the app without a working database

- **Real, on the lab** (lab-app, `next` 3c09c90 deployed with the README's update after a snapshot `before-59b` of VM
  9001 as root; 27 November 23:53:04 to 23:54:41 Swedish time): `sudo bash deploy/dev/install-test/restore-checks.sh` in
  `/opt/liminal-homelab`, on the lab's real database (a 1.2 MB dump with the history of items 24 to 58): the dump cut to
  95 % refused while the app kept running; a dump with a migration from a newer version refused before the app stopped;
  a dump the app could not start on swapped, failed the app's own check and went back; a restore stopped with TERM after
  the swap went back; the good backup restored with the old database dropped: `ALL RESTORE CHECKS PASSED`. **Checked
  from outside** after it: `/api/v1/health` from the workstation said `selfCheck` ok on 3c09c90, and signed in, the app
  listed lab-linux with its 126 pending updates (47 security, none held) as before. Then lab-app rolled back to
  `before-59b` (main ba358ff again, its own check ok) and the snapshot deleted.
- **Real, in Docker on the workstation** (the install test: a fresh `debian:trixie`, Docker from Docker's repository,
  the app installed by `deploy/install.sh`, then `deploy/dev/install-test/restore-checks.sh`; 27 November about 23:40 to
  23:53): with the restore.sh of 4d22fac mounted over the new one, the first case failed as the review said: a dump cut
  to 95 % (its table of contents still read) made the old script stop the app, drop the database and fail while
  loading; the app stayed stopped and the data from before was gone. With the new restore.sh all five cases passed:
  the truncated dump refused while the app kept running; a dump with a migration from a newer version refused before the
  app stopped ("its newest migration is 2026-11-28 22:48 UTC, this code's is 2026-11-27 07:01 UTC"); a dump the app
  cannot start on swapped, failed the app's own check ("the API does not answer") and went back; a restore stopped with
  TERM after the swap went back; the good backup restored, its own check ok, the old database dropped. After each:
  which data the app runs on, its own check, and that no other database was left. Then the rest of the install test
  (`ALL INSTALL CHECKS PASSED`).
- **Only against the test database**: `services/health.test.ts`, the app's own check on a schema one migration ahead
  (failed on 4d22fac: it said ok).

### Item 59c: two writers never both win a job's state

- **Only against fakes** (`jobs/transitions.test.ts`, the races made on purpose with a write held at a gate): on 4d22fac
  a cancel read before the runner's claim and written after it cancelled a job that had taken its snapshot and installed
  its updates; its health check and rollback were skipped. 8 of 9 tests failed on 4d22fac and pass now.

### Item 62: the review's findings, the gate, the demo from a fresh clone

- **Real, in Docker on the workstation** (the install test, 28 November about 00:45 to 01:10 Swedish time): the five
  restore cases the separate review asked for (D-225), on the script after the fixes: a leftover copy dropped while a
  connection to the app's database stays open; TERM twice while it goes back; a restore refused while a job runs; a
  backup that caught a job in the middle restored with that job stopped ("Stopped by a restore of the database"), its
  running step failed and the next skipped; a restore with no database at all. All passed, with the earlier cases and
  the rest of the install test. With the restore.sh of 3c09c90 (before the review) mounted over it and `KEEP_GOING=1`:
  the kept connection was cut, and after TERM twice while going back the app was left on the broken copy with
  `liminal_before_restore` beside it; the cases after it then failed one after another from that leftover, as the
  script warns in that mode.
- **Only against fakes**: the runner no longer claims again a job it is still driving after its lease ran out
  (`jobs/transitions.test.ts`; on 4d22fac and on 3c09c90 the step ran twice).
- **Real, in Docker on the workstation**: the demo from a fresh clone of `next` (82b480a) from GitHub, with the
  documented command plus its own project name, image tag and port (8093), since the owner's own demo was running on
  8080 under the documented project name: it started, signed in as demo, and *Patch now* on web-lab failed its health
  check and rolled back in 26 seconds ("Rolled back: web-lab is back in its earlier state and healthy"). Still E-09 was
  taken from it. Its containers and image removed afterwards.
- **Real, on the lab: the release gate**, twice. `c9-close` on 82b480a (28 November 00:56 to 01:01 Swedish time) and,
  after two wordings were fixed, `c9-close2` on df61d4b (01:10 to 01:16): scenario B on lab-linux exactly as the guide
  says, "Rolled back after a failed health check; healthy again", **checked from outside** each time: `qmsnapshot`,
  `qmrollback`, `qmstart` by `liminal@pve` OK; kernel 6.12.41, libc6 2.41-12, openssh-server 1:10.0p1-7 as before, 125
  upgradable, marker check 0; 126 held in the app, then offered again. The apt timers stayed off (D-195). Pictures
  `gate-c9-close-*` and `gate-c9-close2-*` in docs/competition/screens/real/.
- **Real, on the lab: the extended restore checks** on lab-app (df61d4b, after a snapshot `before-62` of VM 9001; 01:16:45
  to 01:20:00): all ten cases of `restore-checks.sh` on the lab's real database, `ALL RESTORE CHECKS PASSED`. **Checked
  from outside** after it: `selfCheck` ok, and signed in, lab-linux with its 126 pending updates. lab-app rolled back to
  `before-62` and the snapshot deleted.
- **Stills** E-01 to E-07 taken again from the lab after `c9-close2` (job 59ac9166), E-09 from the fresh demo; E-08 (the
  plan) kept, since the lab has no ring members.

## 2026-11-27 and 28, brief continuation 8: items 52 to 58 (branch next)

### Item 52: the recording of scenario B

- **Real, on the lab** (`next` 14defaf, 27 November 07:40:16 to 07:46:31 Swedish time; `scripts/record-b.mjs`): scenario
  B exactly as the guide says, in one headless Edge page in the night theme, a frame every 500 ms (737, none missed):
  the check added, the preflight "Ready", the dry run (plan: 126 updates), Patch now, the snapshot, 126 updates installed
  by apt (125 upgraded, 1 new), the reboot, the check failing at 07:42:52, 07:43:57 and 07:45:02, the rollback to the
  job's snapshot and the start, the check after it passing at 07:45:14, "Rolled back after a failed health check;
  healthy again". Then the Status page, the wall view, the mail "lab-linux: update rolled back" in the lab's catcher
  and Proxmox's task history for VM 9002 as `lab-viewer@pve`. **Checked from outside: passed** (`qmsnapshot`, `qmrollback`,
  `qmstart` by `liminal@pve` OK; kernel 6.12.41, libc6 2.41-12, openssh-server 1:10.0p1-7, 125 upgradable, marker check 0;
  126 held in the app) (docs/competition/video/b-run-outside.txt). The only console error was Proxmox's own UI's.
- **The videos** (docs/competition/video/): made from those frames only, nothing cut: 86.6 s with speeds 1 to 16 and a
  caption per step, and 188 s at twice the speed, both H.264 with a clock; each caption's claim and evidence in the
  folder's README.
- **Stills** E-01 to E-07 from the lab after the run, E-09 from the local demo (docs/competition/screens/entry/).
- **The lab after**: lab-linux rolled back to `before-test` and collected (126 pending, none held, no marker, apt timers
  disabled).

### Item 53: the app at first sight

- **Real browser, four places** (`scripts/check-ui.mjs`, headless Edge): the dev app with the fake homelab, a new
  installation on an empty database (set up through its setup page), the lab (lab-app on `next` 61c1ead, deployed with the
  README's update) and the demo (rebuilt). Every main page and a machine's page in both themes at 1360 and 390 px: no
  sideways scroll, no console error. The empty installation showed what a newcomer meets first; the empty pages now say
  what belongs there and what to do (D-215).
- **The search with the keyboard only** (`/`, typing, arrow keys, Enter; key events sent by the driver): "lab" opened a job,
  "CVE-2025" a finding, "openssl" the package's page, "mail" the mail settings.
- **Load times** (full loads, median of three): lab 0.34 to 0.49 s per page, the slowest API call 66 ms; demo 0.33 to 0.50 s,
  the slowest call 24 ms.
- **Tests**: the machine page and the search through the HTTP API on the fake homelab (6), and the changed wording in the
  Status, preflight and module tests.

### Item 54: the plan in time, and last night

- **Real, a maintenance window on the lab** (`next` 471f356 on lab-app, 27 November): the ring "Lab nightly" set through its
  form to automatic, no waiting days, a window at 09:05 for an hour, lab-linux its member. The Plan page before it
  (`P54-before-plan-*`, 08:49): "09:05 window: lab-linux: 126 updates, because the ring patches as soon as updates appear",
  marked known exploited (item 47's data), and its deadline on the 28th marked as met by that window. The planner then
  made exactly that job by itself at 09:08:33, inside the window (`trigger: policy`), and it ended "Installed 126
  updates, rebooted; healthy" at 09:09:59 (`P54-window-job*`).
- **Real, last night** (`P54-last-night`): the overview's card on the lab's real history since 18:00 the day before.
  **Found there**: it listed lab-linux four times as patched, eight rollback lines, and said a script's rollback held
  versions back. Grouped by machine with the count and the last outcome, held versions only for updates (1627249), a
  subject that counts jobs both ways (afterwards).
- **Real, the morning message**: switched on for 09:00 through the settings API, sent once by the background task at 09:14
  as an event that goes out at once, and in the lab's mail catcher: "[Liminal] Last night: 4 patched, 2 rolled back, 1 for
  you to decide" with the grouped sentences (`P54-morning-mail`); switched off again.
- **Tests**: the plan names exactly what the planner then makes jobs for, in that window (and after the dry run, the real
  patch); waiting days and the known exploited fast track with their reason; an approval ring; the evening before in the
  installation's time zone; last night's sentences and the morning message once, only when something happened (5).

### Item 55: signing in

- **Real, on the lab** (`next` 1627249 on lab-app, 09:12 to 09:13, `scripts/lab-c8.mjs twofa`, `T55-*`): the second factor
  turned on through Settings, Account: the key read from the dialog into `.dev/lab/` only, a code computed from it (RFC
  6238, as an authenticator app does), ten recovery codes shown once; the key, the QR code and the codes are hidden in
  every picture. A new browser: the password, then the code page, then signed in. Saving the mail settings asked for the
  code again (the step-up dialog), and saved after it. The sessions and the sign-in log listed. Turned off again through
  the step-up; the key file deleted. The lab is left with the second factor off.
- **Real, the delay**: eight wrong passwords for the owner's name from an untrusted client on the workstation (no device
  cookie): five answered 401, then 429 with Retry-After 899 s (`T55-failures.txt`).
- **Tests** (the branch's own, D-216): TOTP against RFC 6238's vectors, the step window and replay, recovery codes once,
  the step-up table on every guarded route, sessions, the log, the device-cookie throttle, the console recovery, the
  demo's refusals and masking, the QR encoder against published codewords and an independent implementation.

- **Real, the owner is not locked out from another address** (`T55-trusted*`, 09:43): the owner's browser signed in
  first; then eight wrong passwords for the owner's name from lab-linux (192.168.1.219) answered 401 five times and 429
  three times; the owner's browser signed in again right after. A new client without a device cookie from the workstation
  with the right password got 200: only five failures had counted, the five free ones, so no delay was due yet.

### Item 56: the app updates itself

- **Real, on lab-app** (`next` 1627249 deployed with the README's update, which installed the updater; a snapshot
  `before-56` of lab-app taken first as root; 09:29 to 09:38, `S56-*`): *Find it in Proxmox* found "VM 9001 (lab-app) on
  pve-p1" by its SMBIOS UUID through the app's own token; the address `/srv/git/liminal-homelab.git` (the lab's local
  repository, lab-app's origin; lab machines hold no GitHub credentials) confirmed in the app. Two lab-only versions were
  brought over SSH as a git bundle and tagged in the lab's repository only (v0.1.1 good, v0.1.2 failing its own check on
  purpose); no tag was made on the workstation or GitHub, and the branches were deleted afterwards.
- **Found there, and refused as designed**: the first two tags were made on a commit before the one lab-app ran, so the
  machine refused them ("not a continuation of the running commit", `S56-check-refused`). Re-made on the running commit,
  git then refused the moved tags ("would clobber existing tag"): the right refusal, but the updater only said "see the
  log" and the log was empty (`--quiet`). It now says which tag moved and why that is refused, and git's words go to the
  log (after the run; tested against the lab's real output). For the run, root removed the stale tags from the clone.
- **Real, a good update**: *Update to v0.1.1*: preflight, a snapshot of VM 9001 by `liminal@pve`, the hand-over, the
  updater's update.sh and its check from outside, then the new version finished the job: "Updated to v0.1.1; healthy"
  in about a minute. From outside: `/api/v1/health` 0.1.1 at a9c1d6b, selfCheck ok; the updater's status "updated"; the
  previous image kept as `liminal-homelab:previous`.
- **Real, a failing update rolled back**: *Update to v0.1.2*: its check from outside failed three times a minute apart
  ("failing: this version fails its check on purpose"); the previous version's `self-rollback` wrote the reason into the
  snapshot and asked Proxmox to roll back and start: `qmrollback` and `qmstart` by `liminal@pve`, 09:36; the VM came back
  as 0.1.1, resumed the job in its safety-net step, read the reason and ended "Rolled back to 0.1.1: v0.1.2 failed: the
  check from outside failed three times, a minute apart: its own check says: failing: ...; healthy again"
  (`S56-outside.txt`).
- **Found there**: the job page crashed on a self-update job (its plan's health check was a string where the page joins a
  list); fixed both ways, with a test.
- **The lab afterwards**: lab-app rolled back as root to `before-56` (0.1.0 at 1627249, no test tags), the two
  `liminal_self_*` snapshots the run made deleted as root (the app's database no longer knew them after the rollback).
- **Only against fakes**: Proxmox unreachable after a failed update (the retries and `rollback_failed`), a database outside
  the VM, signed tags (`gpg.ssh.allowedSignersFile`), an installation that is not a Proxmox guest (tests only).

### A security fix found on the way (item 57's attack)

- `GET /%61pi/v1/audit` answered 200 with the audit log without a session on `next` (and so on main): the request hooks
  looked at the raw address, the router decoded `%61`. Confirmed on the dev server, fixed in both hooks (3b69032), a test
  that fails on the old code; checked again: 401.

### Item 57: the public demo variant (prepared, deployed nowhere)

- **Real, on the workstation only** (Docker Desktop, behind 127.0.0.1, 27 November): the three containers' settings, no
  way out to the internet or the host, a read-only file system, no capabilities, the process and memory limits, the
  edge's refusals (an absolute URL, CONNECT, an upgrade, TRACE, smuggling, a big body), spoofed forwarding headers, the
  limits per address, escaped and other spellings of hidden routes, the reset on its timer and after the database was
  restarted, and every page in headless Edge through the edge in both themes at 1360 and 390 px. Each with its result:
  docs/public-demo.md, *What was tried against it* and *Measured*; `node scripts/public-demo-check.mjs` repeats them.
- **Not tried**: a Linux host, a TLS proxy in front, anything reachable from outside the workstation, many addresses at
  once (docs/public-demo.md, *Not tried*).

### Item 58: the review, and what it changed

- **The review** (D-219): a separate Claude Opus 5.5 read `next` since main 7fb5d11, ran the tests on a database of its own
  and attacked the public demo on 127.0.0.1:8081. One high, four medium, three low findings and a set of claims; each
  fixed with a test that fails on the code before it, or the claim corrected.
- **Real, in a Debian 13 container on the workstation** (`deploy/dev/self-update-test/run.sh`, as root, as on the app's
  VM): the updater given a link to `/proc/kcore`, a link to a root-only file, a named pipe and a 64 MiB file as requests:
  each refused, none followed, read past 4 KiB or left behind, each in under 10 s; the updater before the fix failed at the
  first. The rollback passes the database password through Docker's environment.
- **Real, the films in a browser** (`node scripts/video/check-play.mjs`, headless Edge): both films, rendered again from the
  same 737 frames with the two corrected captions (86.6 s and 188 s, 3.1 and 4.1 MB), play from the start and to the end
  without an error; Edge reports H.264 as playable. Windows Media Player and a phone were not tried.
- **Real, the release gate on the lab** (`node scripts/lab.mjs gate c8-close`, `next` de397a5 with every fix, 27 November
  10:51 to 10:55 Swedish time): deployed with the README's update, lab-linux back at `before-test`, scenario B in the
  browser: 126 updates, the check failed three times, rolled back to the job's snapshot and healthy again (job 8628b03b).
  **Checked from outside: passed** (`qmsnapshot`, `qmrollback`, `qmstart` by `liminal@pve` OK; kernel 6.12.41, libc6
  2.41-12, 125 upgradable, marker check 0; 126 held in the app, then offered again). The apt timers on lab-linux stayed
  disabled and inactive (checked over SSH afterwards). Shots `gate-c8-close-*`.
- **Real, the second factor with the password first** (`node scripts/lab-c8.mjs twofa T58`, on de397a5, 10:56 to 10:57):
  *Turn on* asked for the password, then showed the QR code and the key (hidden in every picture), a code computed from the
  key switched it on, ten recovery codes; a new browser signed in with the password and a code; saving the mail settings
  asked for the code again and saved after it; sessions and the log listed; turned off again, the key file deleted
  (`T58-*`). The lab is left with the second factor off.
- **Stills retaken** on de397a5 from the lab (E-01 to E-07, E-02 is the gate's rollback) and the rebuilt demo (E-09).
- **Only in tests**: the burst of 61 codes at once (sign-in and step-up), the owner's new browser at a known address
  while someone fails for the name from three addresses for an hour, the password before a second factor is set up, the
  self-update refused beside a running job and every job refused beside it, the public demo's refusal of a job for the
  next window.

## 2026-11-27 and 28, brief continuation 7: items 44 to 51 (branch next)

### Item 44: the demo

The demo is the app against the fake providers by design, so "real" here means the real image, the
real browser and Docker on the owner's workstation; no lab machine is involved.

- **Real, on the workstation**: `docker compose -f docker-compose.demo.yml build --no-cache` from
  PowerShell: 22 s with the base images present; `up -d` until `/api/v1/auth/state` answered: 6.6 s and
  6.2 s (database included); the app listens on 127.0.0.1:8080 only (`Get-NetTCPConnection`). The
  first start **failed**: the guard refused the DNS lookup Fastify makes of its listen address
  `0.0.0.0` (fixed: IP literals and localhost ask no DNS server; a test listens through the guard). From
  Git Bash with a `/c/...` path Compose 5 refused the build ("additional privileges requested"); from
  PowerShell or `cd "C:/..."` it builds (docs/demo.md says so).
- **Real browser** (headless Edge, `scripts/demo-check.mjs`): the sign-in page names the account and
  fills it in; *Patch now* on web-lab clicked on the Targets page: "Rolled back: web-lab is back in its
  earlier state and healthy" after 20 s (26 s with the page's polling). Every page (overview, status, jobs,
  schedules, findings, rings, targets, portals, settings, the wall view, a rolled-back job, the sign-in
  page) in both themes at 1360 and 390 px: the demo label on each, no console errors, no sideways scroll.
  Found there: the overview asked the visitor to set up mail and promised a scan of the app's own image
  that the demo never runs; both now fit the demo.
- **The images**: the default target still has Trivy, no `LIMINAL_DEMO` and runs as `node`; the demo
  image has no Trivy and `LIMINAL_DEMO=1`.
- **Tests** (`server/src/demo/demo.test.ts`, against the test database): only the environment turns it on;
  a database with a real user is refused and left as it was, and a normal start refuses the demo's; the
  story (three good patches, a container update, git01 rolled back with its versions held, dc01 approved
  and done and a new approval waiting, app01 past its deadline); Patch now through the HTTP API rolls
  web-lab back and patches docker01; 14 kinds of change refused with the demo's words (targets, editing an
  address, credentials, trust, mail, the model, channels, backups, modules and their addresses, restart,
  password, general settings), and the service itself refuses a real address; the guard refuses a raw
  socket, fetch over http and https, DNS and child processes (named imports too) while the database
  still connects.

### Item 45: the README

- **Real**: scenario B again through the gate on `next` (ed3ef76, `gate c7-frames`, the item 44 Dockerfile
  deployed to lab-app with the README's update): **passed**: "Rolled back after a failed health check;
  healthy again"; Proxmox tasks `qmsnapshot`, `qmrollback`, `qmstart` by `liminal@pve` OK; from outside kernel
  6.12.41, libc6 2.41-12, 125 upgradable, marker check 0; 126 held, then offered again. The job page captured
  every 2 s in the night theme (121 frames), made into `B7-rollback-night.gif`; the Status page right after
  (`R45-*`).
- **Real, as a stranger**: the README's demo commands from a fresh clone from GitHub (branch `next`) with
  `LIMINAL_DEMO_PORT=8090`, from PowerShell: built and answered on 127.0.0.1:8090 only; *Patch* on web-lab
  (rolled back in 26 s) and on docker01 (2 updates, healthy, 6 s) in headless Edge at `http://localhost:8090`.
  Every link in README.md, README.sv.md, docs/install.md and docs/demo.md followed (`scripts/check-links.mjs`).
- **Found**: the overview's rollback line named lab-linux four times (now "lab-linux (4 times)", tested); the
  first browser run against the clone showed console errors from the lab's address, because the test
  tooling had left about 150 headless Edge browsers serving their debugging ports and the run had picked one
  of those ports. Fixed in `scripts/lib/cdp.mjs`; the leftovers stopped by process id. Earlier browser
  checks in this log were not affected in their results that we know of: their landmarks and texts were the
  expected pages, but a console error from another page could have been counted against them.

### Item 46: the install guide as a stranger

- **Real**, on `lab-fresh` (VMID 9020, a new Debian 13.8 VM, removed afterwards; D-208): the README's commands
  as root, the code from a bundle of `next` (the repository is private; the only step that differed), then
  setup-proxmox.md and setup-linux.md as written, the preflight and a dry run on lab-linux. Round 1: worked,
  4 min 25 s; three gaps in the text fixed (the forms' *Name*, `sudo -i`, *Next: dry run*). Round 2 from a
  clean snapshot with the fixed text: 2 min 16 s, no correction (`lab-fresh-*`, `lab-fresh-r2-*`). The
  printed TLS fingerprint matched the certificate; the node's fingerprint matched the guide's `openssl`
  line; lab-linux linked to its VM by itself; the preflight "Ready"; the dry run "preflight passed; the plan
  is ready".
- **Lab state, not the guide**: the Proxmox user, role and token and lab-linux's `liminal` user existed,
  so their create commands answered "already exists".

### Item 47: known vulnerabilities in the pending updates

- **Real, from the workstation**: one fetch of each source before building on it (27 November): Debian's
  tracker JSON (200, 92.9 MB, no redirect, Last-Modified), Ubuntu's notices for noble (200, 214 KB, 1730
  notices in all), Microsoft's update list (200, 55 KB) and its documents 2026-Nov (20.8 MB) and 2026-Oct
  (32.2 MB). The fixtures of the tests are cut from these answers.
- **Real, on lab-app** (`next` at 0e56771 and after): the Linux collection of lab-linux now records the
  source package of each update (bind9-host from bind9; bash's binNMU 5.2.37-2+b10 from source 5.2.37-2). The
  module switched on, CISA's, Debian's and Microsoft's addresses confirmed on its page (`C47-1`), *Fetch now*:
  Debian's file read and kept for the pending source packages within seconds, the app's container at 68 MB
  afterwards. lab-linux: 95 of 126 updates fix 7987 known CVEs, 7 of them known exploited
  (linux-image-cloud-amd64: CVE-2025-39682, CVE-2025-39964, CVE-2026-31431, CVE-2026-46300, CVE-2026-53266,
  CVE-2026-53362; libbrotli1: CVE-2026-111497). lab-win: KB5131080 fixes 628 CVEs (CVE-2026-111497 known
  exploited), KB5127690 19; KB5007651 and KB890830 nothing known. Shown on the update lists, the overview, the
  Findings page and the Status page (`C47-*`); every page in both themes at 1360 and 390 px: no console
  errors, no sideways scroll.
- **Found there**: the kernel update showed exactly 5000 CVEs, a cap in the host; counted again from the
  workstation's copy of the file: 7577. Fixed with a test (0e56771); after it the lab showed 7577. Also the
  summary's grammar and a badge that did not wrap on a phone.
- **Real, the fast track**: the ring "Lab nightly" in approval mode, 7 waiting days, a window open, lab-linux its
  member (its updates first seen 2 days before): nothing due; with *Known exploited first* on (`C47-2`) the
  planner made a job at 02:52:30 UTC awaiting approval, its due updates exactly libbrotli1 and
  linux-image-cloud-amd64 (`params.knownExploited`; `C47-approval-job-*`). The job was cancelled, lab-linux taken
  out of the ring, the ring set back (automatic, 0 days, 22:20), every address unconfirmed and the module off.
- **Only against recorded answers**: Ubuntu (no Ubuntu guest on the lab during item 47), the 304 of
  If-Modified-Since and a changed monthly document (`modules/vuln-watch/fixes.test.ts`).

### Item 48: fakes made real on the lab

All on 27 November, Swedish time, with lab-app on `next` (a6d2c32) unless said otherwise; each guest added
through the target form with its own key and its host key compared from inside before it was trusted;
the app as `liminal@pve` and the `liminal` user, root only to build, break and check from outside. What was
made and removed: docs/lab.md, D-212.

- **Real, PowerShell on Windows** (lab-win, `W-*`): the helper 1.1.3 installed and verified (04:12); the script
  `scenario-w` v1, scheduled for a time a few minutes ahead with a secret: "scenario-w v1 exited 0; healthy".
  Then a search as root through the guest agent of `C:\ProgramData`, `C:\Windows\Temp`, `C:\Users` and the
  PowerShell event logs for the secret's value (built at run time, so the pattern was on no command line):
  **no file and no event held it**. v2 exits 3: "Rolled back after scenario-w: exit 3, expected 0; healthy
  again", the snapshot `qmsnapshot`, `qmrollback`, `qmstart` by `liminal@pve`, v2's marker gone afterwards.
- **Real, detection by registry value and by command** (lab-win, zip packages with a PowerShell install and
  removal): registry: "Installed ... (HKLM\SOFTWARE\ScenarioW value Version is '1')", again "Already installed
  ...; nothing to do", removed "(... does not exist)"; command: installed "(the detection command exited 0)",
  again "Nothing to do", removed "(exited 1)". Each with a dry run first and a snapshot as the safety net.
- **Real, a Linux package install** (lab-linux, `L-1-sl-*`): `sl` installed in 4 s and removed in 4 s, each
  behind a real snapshot. Its dependency libncurses6 stayed (apt does not remove it); the rollback by hand in
  item 49 took it away, and the app counted that as outside it.
- **Real, Ubuntu with apt** (VM 9021 `lab-ubuntu`, Ubuntu 24.04.4 from the dated cloud image of 14 August 2026,
  190 updates): preflight, dry run, "Installed 190 updates, rebooted; healthy" (`U-*`); from the snapshot
  `before-test` again, scenario B (`UB-*`): "Rolled back after a failed health check; healthy again", from
  outside: kernel 6.8.0-137, marker check 0, 190 held.
- **Real, AlmaLinux with dnf** (VM 9022 `lab-dnf`, AlmaLinux 9.8 to 9.9, 183 updates): "Installed 183 updates,
  rebooted; healthy" (`R-*`); scenario B (`RB-*`): rolled back, healthy, `qmsnapshot`, `qmrollback`, `qmstart`
  by `liminal@pve`, kernel 5.14.0-687.36.1.el9_8 again, 183 held.
- **Real, a guest that cannot snapshot, with a backup server** (VM 9023 `lab-nosnap`, Debian 13.0, its disk raw
  on a directory storage; VM 9010 `lab-pbs`, Proxmox Backup Server 4.2 for the lab only, its storage `lab-pbs`
  and the setting *Backup storage for guests that cannot snapshot* = `lab-pbs`): the preflight said "a backup to
  lab-pbs will be taken and verified"; scenario B (`NB-*`): "Rolled back after a failed health check; healthy
  again", tasks `vzdump`, `qmstop`, `qmrestore`, `qmstart` by `liminal@pve`, all OK, from outside the old kernel
  and marker check 0; then a good patch with the backup as its safety net: "Installed 126 updates, rebooted;
  healthy" (`N-5`).
- **Real, the status cases**: a container stopped by root on lab-ubuntu as a Docker host (`docker stop web`):
  "Not running in Docker: Exited (0)" on the Status page (`S48-status-container-stopped-*`); a missed deadline,
  lab-linux in a ring whose deadline counted from the day its updates were first seen (25 November, so it had
  passed in real time, D-185): "Past its patch deadline: 126 updates should have been installed by now"
  (`S48-*-past-deadline-*`); an approval: the Status reason of item 47's approval job (`C47-status`); Settings,
  Backups reading lab-pbs with `liminal@pbs`'s DatastoreAudit token (`B48-1` to `B48-4`), then root damaged one
  chunk of lab-nosnap's backup inside lab-pbs and ran a verify: "Backup failed verify" (`B48-5`); root stopped
  `proxmox-backup-proxy`: "The backup server cannot be read" on the overview and the Status page (`B48-6`,
  `B48-7-*`), and *Read now* again after the restart: read.
- **Found there and fixed**: a stopped backup server was said to refuse "the API port (default 8006)", Proxmox
  VE's; the message now names the port asked and the product's default, 8007 (a test, 359ffed). `scripts/lab.mjs`
  overwrote a committed screenshot of item 29 (restored; it now refuses and adds a suffix). Two more were
  setup trouble, not the app: Proxmox wanted the Ubuntu image named `.qcow2`, and AlmaLinux's guest agent
  refuses `guest-exec`, so lab-dnf got its host key in its seed instead of reading it through the agent.
- **Still only against fakes**: Fedora and RHEL themselves (dnf ran on AlmaLinux), Windows Server 2019 and 2022,
  clusters, a Proxmox VE node whose API is down.

### Item 49: what is installed where

- **Real, on the lab** (`next` 359ffed, then 13059bc for a phone fix; 27 November, 05:27 to 05:45 Swedish time):
  the first collection read lab-linux from dpkg (324), lab-win from the registry (4) and lab-dnf from rpm (387);
  from outside the same counts (`dpkg-query` with the same filter, `rpm -qa | wc -l`, the registry read through the
  guest agent: Edge, WebView2, the compatibility database, the VirtIO tools) (`I49-01`). The libssl3t64 detail
  showed lab-linux's pending update with "fixes 60 CVEs", the source and the fetch time of item 47's data (`I49-02`).
- **Real, outside the app**: `apt-get install tree` as root on lab-linux, then a collection: "tree added, outside
  the app" (`I49-03`); removed: "removed". The same with a test uninstall entry made in lab-win's registry ("Lab
  test entry added", then "removed") and `dnf install tree` on lab-dnf ("added, outside the app").
- **Real, the app's own changes**: 7-Zip installed and removed on lab-win by winget through the Software module
  (`I49-04`, `I49-05`): "added, the app: install of 7-Zip (job)", then "removed, the app: removal of 7-Zip". A
  good patch of lab-linux (`I49-06`, 126 updates): all 126 changes (125 versions and the new kernel) "the app:
  patch" with its job, none outside. A good patch of lab-dnf (`I49-07`, 183 updates):
  193 changes, all the app's with its job (175 versions, 17 added, 11 of them marked "needed by the upgrade", 1
  removed); only root's `tree` stays outside.
- **Real, a rollback by hand**: root rolled lab-linux back to `before-test`: 125 versions back and 2 removed (the
  kernel and libncurses6), all outside the app, which is right: the app did not do it.
- **The page on the lab** in both themes at 1360 px (`I49-search-*`, `I49-changes-*`, `I49-machines-*`) and at
  390 px (`I49-*-390-*`): no sideways scroll. **Found**: the name's detail broke "amd64" and the source package
  mid-word in a narrow column at 390 px (`I49-detail-390-*`); fixed (`I49b-detail-390-*`).
- **Only against fixtures and fakes**: a list cut at its limit, a machine whose list cannot be read, a Proxmox node
  with an SSH key, a Windows patch changing a Microsoft program.

### Item 50: certificates about to expire

- **Against real TLS servers on 127.0.0.1** (the branch's own tests and a browser check by the agent that built
  it, D-210): self-signed and CA-issued certificates over real handshakes, a server that completes its side
  and receives zero bytes of application data, a refused port, a server that speaks no TLS, one that offers
  only TLS 1.1, one that never answers; Settings, Certificates, the overview, the Status page and the wall in
  both themes at 1360 and 390 px.
- **Real, on the lab** (`next` a6d2c32): on lab-app a certificate made with `openssl req -x509 -days 10`, served
  by `openssl s_server` on port 8444, added in Settings, Certificates through the form: "9 days left",
  Dec 7 2026, issuer and names as made, the SHA-256 as `openssl x509` printed it. Beside it pve-p1's API
  certificate (713 days, PVE Cluster Manager CA) and lab-app's own file (823 days), fingerprints as in
  docs/lab.md. The overview: "1 certificate expires in fewer than 21 days"; the Status page's Certificates
  section; the event `certificate_expiring`, mailed to the lab catcher at the next round ("certificate expires
  in 9 days", `C50-mail-certificate-expiring`). The test server's log: a completed TLS 1.3 handshake, then the
  close; no application data. Both pages in both themes at 1360 and 390 px (`C50-*`): no console errors, no
  sideways scroll. Then the address removed in the page (the overview line gone), the server and its files
  removed from lab-app.
- **Only against fakes**: ntfy and Discord delivery of the certificate events (the channels code that mail and
  ntfy share ran for real in item 42), an expired certificate's second notification, a backup server's
  certificate (no backup server on the lab during item 50).

### Item 51: the review, the gate and the close

- **The review** (a separate agent, D-213): two medium findings, one low to medium and four low, each checked
  against the code first and fixed with a test that fails on the old code (verified for the fixes in
  `fixes.ts` and `installed.ts` by running the new test against the file from before; the demo, guard and
  JSON tests fail without their fix by construction).
- **Real, the demo image** after the fixes (27 November, PowerShell): `docker compose -f docker-compose.demo.yml
  up --build -d`, answering 13.7 s after the command with the layers cached; its log "demo database fresh";
  every page in both themes at 1360 and 390 px with the demo label, no console errors, no sideways scroll; *Patch
  now* on web-lab: "Rolled back: web-lab is back in its earlier state and healthy" after 26 s.
- **Real, the install test** (`deploy/dev/install-test/run.sh`, a privileged container, the repository with the
  fixes mounted): on `debian:trixie` and on `debian:bookworm` (Debian 12, never tried before) both "ALL
  INSTALL CHECKS PASSED": Docker 29.10.1 from Docker's repository, the install, a third run that keeps the key,
  certificate and .env, a backup, a change, a restore, the update. The first Debian 12 run reused a Docker volume
  that still held the containers of a failed run; Docker started them and made `/etc/liminal/secret.key` a
  folder; on a new volume it passed (the test, not the app). Found: its check after the install asked `/api/health`, which has answered
  404 since every route moved to `/api/v1` (item 15, D-112), so the test could not have passed since 20 November. Fixed.
- **Real, the release gate** on `next` (df2f6f6, `gate c7-close`, 27 November 06:24 to 06:29 Swedish time):
  **passed**: "Rolled back after a failed health check; healthy again", Proxmox tasks `qmsnapshot`, `qmrollback`,
  `qmstart` by `liminal@pve` OK; from outside kernel 6.12.41, libc6 2.41-12, openssh-server 1:10.0p1-7, 125
  upgradable, marker check 0; 126 held, then offered again; afterwards the apt timers still disabled and inactive
  (D-195) (`gate-c7-close-*`). `next` merged into `main` with a merge commit (7a23a32), pushed.
- **Real, gitleaks 8.24.3** (pinned by digest) over every branch: 49 findings, all of the harmless classes in
  docs/going-public.md; none of the values in the lab's secret files found in any version of any file or commit
  message.
- **The lab left for scenario B**: `main` deployed to lab-app; lab-linux and lab-win rolled back to their
  `before-test`, collected through the app (126 and 5 updates pending, none held), then fresh `before-test`
  snapshots on all three (lab-app last). No target in a ring, no backup server, the internet modules off with no
  address confirmed.
- **Found at the close**: 43 headless browsers from runs that had ended with an error before closing them
  (`scripts/lib/cdp.mjs` had been fixed for the normal path in item 45). Stopped by their own profile folder; the
  driver now stops its browser when the script exits, tried with a script that fails on purpose (none left).

## 2026-11-26 and 27, brief continuation 6: items 35 to 43 on the lab (branch next)

The same lab host and guests (docs/lab.md). The app ran on lab-app from `next`, deployed with
`node scripts/lab.mjs deploy`; owner actions were clicks in headless Edge.

### Item 35: tokens

- **Real**: `scripts/token-usage.ps1` on the workstation's own Claude Code logs gives, per session with
  its subagents, exactly what ccusage gives (four sessions, to the token), and with `-Until '2026-11-26
  21:20'` the owner's ccusage figure 1 546 875 777. Against made-up logs: the test in
  `server/src/test/token-usage-script.test.ts`.
- **Real**: on lab-app (e76064f), through the item-33 relay to the owner's Ollama (qwen2.5:14b,
  read only; opened for the run, closed after), *Test the model* and one report (two attempts,
  dropped by the rule). `llm_calls` holds three rows, `settings.test` 29 + 6, `reports.report`
  1 234 + 304, `reports.report-retry` 1 744 + 262, the same as Ollama's server log for those requests.
  Found: Ollama's `prompt_eval_count` is the whole prompt, not the part it computed (D-196). Settings,
  Language model, *Tokens used*: `T35-3-tokens-used-{dark,light}.png`.
- **Fake**: the OpenAI-compatible and Anthropic usage fields, and a call with no answer, only against
  the test server in `services/llm.test.ts`.
- **Recovered**: the 35 earlier local calls from Ollama's server log, matched to the app's records
  (`docs/competition/lokala-token.csv`, D-196).

### Item 36: screenshots for the website and the entry

- **Real**: five shots on lab-app in the night theme at 1360 px (`W-1` to `W-5`, D-197): a first
  connection's identity dialog (a new target for lab-app's own address; the fingerprint compared from
  inside; not trusted; the target deleted again), lab-linux's preflight with every line passed, the
  overview on plan after a real patch of lab-linux (126 updates, healthy, job 49dc57f6) and scenario D
  passing on v1, the closing gate's rollback job, and the Rings page with two rings and their windows.
- **Real**: postliminalsystems.com 088b72d (identity.png, preflight.png), its Action green, Portainer's
  git redeploy of stack 64 only, `nginx -t` ok, the three image addresses 200 with
  `Cache-Control: no-cache` at the origin (192.168.1.20:6443) and through Cloudflare, and loaded in
  headless Edge. overview.png left as it was (D-197).

### Item 37: the Status page and the wall view

- **Real**, on lab-app (e5ca1ae and after), each reason from the app's own data, in the night theme
  at 1360 px (`S37-*`): lab-linux *Being patched* while its real patch job ran (`S37-2`); lab-win
  *Stopped in Proxmox* after root shut it down (`qm shutdown 9003`) and *Discover now*, at the same
  time as lab-linux's job (`S37-3`); lab-linux *Check failing*: a real job whose health check could never
  pass (a stray argument in the lab helper's command, D-198) applied 126 updates, rolled back, and ended
  "still unhealthy after rollback" (`S37-4`, `S37-5`); then scenario B as the guide says: *Rolled back*
  after the marker check failed, healthy again, the check and the job named (`S37-7`, `S37-8`). The
  untargeted lab-app VM *listed*. Both pages in both themes at 1360 and 390 px: no console errors, no
  horizontal scroll.
- **Fake**: a node whose API does not answer (down after the unreachable setting, its guests "node
  unreachable"), a job waiting for approval, past the deadline, a container that is not running: in
  `services/machine-status.test.ts`.

### Item 38: the app's own state

- **Real**, on lab-app: `update.sh` built the image with its commit and recorded both containers (image ids,
  digests) in `/etc/liminal/state/running.json` (after the executable-bit fix, D-199); *Scan now* ran the
  bundled Trivy 0.76.2 offline over the app's own file system in 20 s with the database of 26 November:
  0 critical, 63 high (53 OS, 10 npm), 11 with a fix (`S38-1`). The ten npm ones were in the base image's
  bundled npm, the OS one libzstd1; after the image change the rescan found 52 high, none with a fix, npm
  gone, libzstd1 at deb13u1, the app healthy (`S38-2`, `S38-3`); the overview card (`S38-4`). Both
  sections in both themes at 1360 and 390 px (one horizontal scroll at 390 px found and fixed).
- **Fake**: a failed scan keeping the last good findings, a stale scan, an old database, a malformed or
  foreign record: `services/self-state.test.ts`.

### Item 39: backup status from Proxmox Backup Server

- **Real**, against `lab-pbs` (VMID 9010, Proxmox Backup Server 4.2.14 built for the lab, D-200; the host's
  own backup server untouched): lab-linux backed up to it by the host (`vzdump 9002 --storage lab-pbs`)
  and verified there (0 errors). In the app, Settings, Backups: the certificate shown, compared with
  `proxmox-backup-manager cert info` inside lab-pbs, trusted; the preflight passed with "Only
  Datastore.Audit ... on /datastore/lab-store" (`S39-2`); with the role DatastorePowerUser added on purpose
  the line *Token rights* failed naming Datastore.Backup and Datastore.Prune, and passed again once it was
  removed (`S39-4`, `S39-5`); the read: lab-linux's backup of 00:37, verified; lab-app, lab-win and lab-pbs
  without (`S39-3`, `S39-6`); the overview's line "3 guests have no backup newer than 7 days" and each
  guest's backup in the inventory (`S39-7`); the Status page's reasons (`S39-8`). Both themes at 1360 and
  390 px.
- **Fake**: namespaces, a backup older than the limit, a failed verification, a server that cannot be
  read keeping the last list, a new address dropping the secret: `services/backups.test.ts`.

### Item 40: outside services

- **Real, from the workstation**: one fetch each of GitHub's and Cloudflare's documented Statuspage
  summaries (200, no redirect) after reading their API pages; Microsoft 365, Steam and Battle.net checked
  by their documentation: no keyless status feed (D-201).
- **Real, on lab-app**: the module switched on (Settings, Modules, restart), both addresses confirmed on its
  page, *Check now*: GitHub "All Systems Operational", Cloudflare "Partially Degraded Service" with a live
  incident (`S40-2`); the section on the Status page and the wall view (`S40-3`); both themes at 1360 and
  390 px. Then both addresses unconfirmed and the module off.
- **Fake**: nothing fetched before confirmation, a redirect not followed, an answer that is not
  Statuspage JSON, an added service (https only) waiting for its confirmation, and the host refusing a
  `javascript:` link: `modules/outside-status/module.test.ts`.

### Item 41: Portals

- **Real**, on lab-app: the three suggestions (pve-p1's API, lab-pbs, the app's own address) added through
  the form; each link read back from the page with `target="_blank"` and `rel="noopener noreferrer"`;
  the wall view with the portals once turned on (`S41-1`, `S41-2`); both themes at 1360 and 390 px. Nothing
  was fetched by the server (it has no code that would).
- **Fake**: `javascript:`, `data:`, `ftp:`, `file:` and addresses with credentials refused; add, edit,
  group, remove; suggestions; `fetch` replaced to show nothing is asked: `services/portals.test.ts`.

### Item 42: ntfy and Discord

- **Real, ntfy only**, against an ntfy server started inside lab-app for the test (`binwiederhier/ntfy:v2.11.0`
  on the app's compose network) and removed after: the channel added through Settings (the page shows only
  its origin), *Send a test* received; a real event (scenario D v2 rolled back on lab-linux) mailed to the
  lab catcher and published to ntfy with the same title and the same text up to the mail's footer, the
  scenario's secret in neither (`S42-1`, `S42-2`). Settings in both themes at 1360 and 390 px. Then the
  channel removed, scenario D back on v1, the container and image removed.
- **Fake only**: Discord (no message was sent to Discord or to a public ntfy server); retries and giving
  up, a redirect, the address kept out of errors and logs, mentions off: `services/channels.test.ts`.

### Item 43: closing

- **Review**: seven findings, all fixed with tests (D-204); the backup preflight rechecked against the real
  lab-pbs after the fix: "Only Datastore.Audit" (`S39-9`).
- **Real**: the release gate on `next` (c2e3f1c) passed, checked from outside (`gate-next-c6-*`); merged
  into main (a00965e). Gitleaks over all branches: 30 findings of the known harmless classes; no lab
  secret value in any commit.
- **The lab left** (docs/lab.md section 4): main on lab-app; lab-pbs and everything of it removed; no ring
  members; outside modules off with nothing confirmed; lab-linux 126 pending, none held; lab-win 5 pending,
  none held; fresh `before-test` on all three.

## 2026-11-26, brief continuation 5: items 29 to 34 on the lab (branch next)

The same lab host as items 24 to 28 (docs/lab.md), with three guests added for this item:
`lab-nosnap` (a disk that cannot snapshot), `lab-docker` (a Docker host) and `lab-lxc` (an LXC
container). The app ran on lab-app from the branch `next`, deployed with `node scripts/lab.mjs
deploy`, and used only what the guides give it (after D-180, the role with `SDN.Use`). Owner
actions were clicks in headless Edge (`scripts/lab-promises.mjs`, `scripts/lab.mjs`); the API
followed jobs; root and the lab admin prepared and checked from outside.

### Step 0: the release gate

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| `node scripts/lab.mjs gate item-16`: deploy item-16 (838f36e), lab-linux to `before-test`, scenario B as the guide says | lab-app, lab-linux, `pve-p1` | **passed**: "Rolled back after a failed health check; healthy again"; Proxmox tasks `qmsnapshot`, `qmrollback`, `qmstart` by `liminal@pve` OK; kernel 6.12.41, libc6 2.41-12, 125 upgradable, marker check 0, 126 held. item-16 merged into main (d13a733) | real |
| The guide's "Afterwards" (`systemctl start apt-daily.timer apt-daily-upgrade.timer`) | lab-linux | the persistent upgrade timer fired at once and unattended-upgrades installed all 125 updates within three minutes; the lab keeps the timers off, so the gate no longer starts them (D-178); lab-linux reset | real |

### 29.1 The planner

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| Rings: *Add ring* "Lab nightly", automatic, delay 0, deadline 7 d, window every day 07:53 for 1 h; *Membership*: lab-linux; then nothing | lab-app | the overview: "1 due, next window 07:53"; at 07:53:54 the planner made the job itself (trigger `policy`); "Installed 126 updates, rebooted; healthy" in 2 min, inside the window. From outside: kernel 6.12.118, Debian 13.8, nothing upgradable | **real: the first planner job on a real machine** |
| The same ring in approval mode, window 08:03 (lab-linux back at `before-test`, *Collect now*) | lab-app, lab-linux | at 08:03:54 the planner made a job *awaiting approval*; the overview: "1 job waiting for your approval: lab-linux"; the mail "lab-linux: updates wait for your approval"; *Approve for next window* (the window being open) ran it at once: "Installed 126 updates, rebooted; healthy" | real |
| The overview's verdict before the planner tests | lab-app | "1 target cannot be reached: pve-p1", and a mail "pve-p1: unreachable for more than 4 hours" at 01:48 that night, while the node answered its API: the guide's inventory-only node failed its hourly SSH state collection by design (D-179). Fixed | real |
| The overview's inventory after the guests of item 29 were removed (`P1-14`) | lab-app | pve-p1 still showed "state failed": the failure stored before D-179 stayed, since the node is no longer collected. Fixed (D-179, later the same day) and deployed: after the next hourly collection the stale row was gone and the inventory says "inventory only" (`P1-20`) | real |

### 29.2 A backup as the safety net

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| Settings: *Backup storage for guests that cannot snapshot* = `lab-backup`; lab-nosnap added through the target form; *Preflight* | lab-nosnap, `pve-p1` | "Snapshot possible: No ... A verified backup will be the safety net instead"; backup storage lab-backup with the token's privileges | real |
| Scenario B's check, *Patch now* | lab-nosnap, `pve-p1` | **failed**: backup taken and found ("Backup lab-backup:backup/vzdump-qemu-9004-2026_11_26-07_57_42.vma.zst completed and found on lab-backup"), 125 updates, reboot, the check failed three times, the VM stopped for the restore, then Proxmox refused it: "403 Permission check failed (/sdn/zones/localnetwork/vmbr0, SDN.Use)"; the job ended "Roll back failed", the VM stopped (disk untouched: the updated system), and only an unmailed "job failed" event (D-180, D-181). The plan had said "Proxmox snapshot ... kept 24 h" (D-182). Fixed | **real: the first real vzdump by the token, and the first restore attempt** |
| With the fix and the old role: the node's *Test*, lab-nosnap's *Preflight*, *Patch now* | lab-app, `pve-p1` | Test: "Token privileges: Missing on "/": SDN.Use"; Preflight: "Token privileges to restore: Missing SDN.Use on /sdn/zones/localnetwork/vmbr0" with the `pveum` line; the job stopped in preflight, no backup, the VM running, mailed "lab-nosnap: job stopped" | real |
| The guide's line on the host (`pveum role modify LiminalPatch -append 1 -privs "SDN.Use"`), *Test* | `pve-p1` | Connected | real |
| Scenario B's check again from the clean state (restored by root from the job's own backup, then a protected root backup as lab-nosnap's starting point) | lab-nosnap, `pve-p1` | **passed**: "Rolled back after a failed health check; healthy again"; Proxmox tasks `vzdump`, `qmstop`, `qmrestore`, `qmstart` by `liminal@pve` OK. From inside afterwards: the identity token written before the job is there, kernel 6.12.41, libc6 2.41-12, 125 upgradable, the marker check 0: the restored guest is the old one | **real: the first real restore of a backup as the safety net** |

### 29.3 Docker on the lab

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| lab-docker added as a Docker host (key limited with `from=` to the app VM, host snapshot before each batch), *Collect now* | lab-docker | Docker 29.10.1 (API 1.57) via the forwarded socket; 2 containers; 2 image updates | real |
| `web` (plain container): *Update…*, *Dry run*, then *Update now* | lab-docker, Docker Hub, `pve-p1` | "Updated to the new image; healthy": nginx 1.27.5 to 1.31.10, environment, labels, restart policy and port kept, HTTP 200; a snapshot of the host VM through the token first | **real: first container update on the lab** |
| `shop-app-1` (compose project `shop`), the broken BusyBox: *Dry run*, *Update now* | lab-docker, Docker Hub | "Previous image restored; healthy again": "Unhealthy: Not restarting: 10 restart(s)", the previous image (the same digest 73aaf090...), command, environment, labels and compose project back, running; the digest held (1 pending, 1 held); the mail "shop-app-1 on lab-docker: update rolled back" | real |

### 29.4 An LXC container

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| lab-lxc added through the target form, linked to container 9006 by its address; `before-test` by root | lab-lxc | Connected (Debian 13, systemd running) | real |
| Scenario B's check, dry run, *Patch now* | lab-lxc, `pve-p1` | **passed**: "Rolled back after a failed health check; healthy again"; Proxmox tasks `vzsnapshot`, `vzrollback`, `vzstart` by `liminal@pve` OK; afterwards the identity token there, libc6 2.41-12+deb13u3, 67 upgradable, the marker check 0 | **real: the first LXC snapshot and rollback** |

### 29.5 What the last report left open

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| D-176, the helper install timeout: *Helper*, *Install* three times in a row | lab-win | **reproduced**: 11.7 s, then 123 s and 123 s, "Command timed out after 120s"; the timed-out powershell.exe processes kept waiting, idle. Through the guest agent the same script over the existing helper took 1.4 s. A trace in install.ps1 and then in the bootstrap: the hanging run never got past `[Console]::In.ReadToEnd()`: Windows OpenSSH did not pass the end of the 38 KB script on (D-184). Fixed | real |
| After the fix (D-184): *Helper*, *Install* five times in a row | lab-win | 9.1 to 9.7 s each, no powershell.exe left behind (`P5-helper-fixed-*`) | real |
| D-183, a safety-net snapshot the cleanup cannot delete: after a *Patch now* on lab-lxc (snapshot `liminal_2c335f680295`, retention one hour), root locked the container (`pct set 9006 --lock backup`, the lock a running backup holds) | lab-lxc, `pve-p1` | at the first cleanup after the retention (08:48 UTC) Proxmox refused: "CT is locked (backup)" (task `vzdelsnapshot` by `liminal@pve`); the overview's verdict: "1 safety-net snapshot could not be deleted", linked to the job; the job page: "Could not be deleted after its retention", why, and how to delete it by hand (`P4-5`, `P4-6`). Found: the line ended "Task log (last lines):." (the first line of a failed task's error was cut there); fixed and deployed, and the next cleanup wrote the whole sentence (`P4-7`). Root removed the lock (`pct unlock 9006`, 09:04 UTC); the next cleanup (09:19) deleted the snapshot: Proxmox lists three `vzdelsnapshot` tasks of 9006 by `liminal@pve`, two "CT is locked (backup)" and the third OK, `pct listsnapshot 9006` no longer has it, and the line left the verdict (`P4-8`) | **real: the first failed and then successful deletion by the app** |

### 29.1 continued: a window that closes before the job finishes

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| A ring with a 15-minute window (08:46 to 09:01 local) and lab-win as its member; the planner's job | lab-app, lab-win | the planner started the job at 08:49; Windows Update installed, rebooted, and the health check ran until 09:22, 21 minutes after the window closed, and the job did not say so (D-190). Fixed: such a job now logs that the window closed and that it was finished, not stopped halfway, and its summary says how long after | real (the run); the new wording is tested against the fake clock |
| The same run again after the fix, from a clean state: lab-win back at `before-test`, *Collect now*, *Helper*, *Install*, a ring with a 15-minute window (10:58 to 11:13 local) | lab-app, lab-win | the planner made the job at 10:59:52; "Installed 5 updates, rebooted; healthy; finished 20 min after its maintenance window closed", and the log: "The maintenance window closed at 10:13 UTC; the job had started in it and was finished, not stopped halfway (20 min past the window)" (`P1-15`, `P1-16`, `P1-18`) | **real** |
| After the review's PowerShell fix (D-194: input without its length line exits 97), deployed: *Collect now* and *Helper*, *Install* on lab-win | lab-app, lab-win | collected; "Helper 1.1.3 installed and verified" (`P1-19`) | real |

### 29.1 continued: a deadline that has passed

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| The ring "Lab nightly": automatic, delay 0, deadline 1 d, window every day 22:20 local for 1 h, lab-linux its only member, back at `before-test`; its 126 updates first seen 25 November 21:10:15 UTC (`P1-12`, `P1-13`). Then only waiting for real time (D-185) | lab-app, lab-linux | 21 s after the deadline (21:10:36 UTC) the overview: "1 target or container past the patch deadline", lab-linux (`P1-21`); at 21:10:47 the mail "lab-linux: patch deadline missed": "126 update(s) passed their deadline (26 Nov 2026, 22:10) in ring Lab nightly: ... The next maintenance window opens 26 Nov 2026, 22:20." (`P1-22`) | **real** |
| The window at 22:20 local | lab-app, lab-linux | at 21:20:17 UTC the planner made the job itself (trigger `policy`); "Installed 126 updates, rebooted; healthy" at 21:22:15, apt: "125 upgraded, 1 newly installed" (`P1-23`). From outside: before, kernel 6.12.41, Debian 13.0, 125 upgradable; after, kernel 6.12.118, Debian 13.8, nothing upgradable, systemd running, no failed unit (`P1-deadline-before.txt`, `P1-deadline-after.txt`). The overview: "1 up to date", the deadline line gone (`P1-24`) | **real** |

### Item 30: licence and going public

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| gitleaks 8.24.3 (pinned by digest) through Docker over the history of every branch and over the tree, and searches by hand | the repository | no real secret; fixtures and public host-key fingerprints only; low findings listed in docs/going-public.md, those in the tree fixed | real (scanner), not a target |
| The licence line on the sign-in page and in Settings | lab-app, headless Edge | "Liminal Homelab, copyright 2026 PostLiminal Systems. Free software under the GNU Affero General Public License, version 3: source code" with the link from brand.json | real browser |

### Item 31: the product's identity

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| `node scripts/contrast.mjs`: 66 colour pairs, both themes | styles.css | all pass; lowest text contrast 4.73:1 (night, the flare on table heads) | not a target |
| Every page in both themes at 1360 and 390 px | dev environment, headless Edge | no console errors, no horizontal scroll | real browser, dev data |
| The same on the lab: 16 pages (with a succeeded, a rolled-back and a rolled-back container job), both themes, 1360 and 390 px (`identity-check`) | lab-app, headless Edge | first run: the overview and the report page scrolled sideways at 390 px (a Proxmox task id and a backup volume name with no space to break at); fixed, deployed, run again: no console errors, no sideways scroll | real browser, real data |
| The production image with the brand files and fonts | `docker build` on the workstation | built; `/brand/mark.svg`, `/brand/favicon.svg`, `/fonts/*.woff2` served by the app | real |

### Item 32: vulnerability watch

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| Settings, Modules before switching on | lab-app, headless Edge | the card lists the two addresses and what is fetched from each | real browser |
| The module page, *Confirm this address* twice, *Fetch now* | lab-app, the internet (NVD, CISA) | CISA's catalogue fetched at 09:28; NVD counts for the newest weeks and the four CVEs found on lab-docker fetched within the round, 6.5 s apart | **real: first fetch from the lab** |
| The background rounds every 30 minutes until all twelve weeks were in (10:03: 7 weeks, 35 requests; 10:29: the last 2, 10 requests; no errors) | lab-app, the NVD | the chart complete; **found**: the page said the NVD rates most new CVEs "weeks later", but its severity filter finds a v3 rating for about 8 of every 100 CVEs of September's weeks and 17 of the current week. The page now states the share from the data (D-192) | real |
| After D-191 was deployed: the round's ratings in the core | lab-app | `vuln_ratings`: CVE-2026-4738 CRITICAL 9.4, CVE-2026-124317 MEDIUM 6.3, CVE-2026-128241 MEDIUM 4.1, CVE-2026-134703 MEDIUM 6.3, all NVD; a report written then: "CVE-2026-4738, a critical vulnerability in OSGeo gdal, is unpatched on web on lab-docker [F26]", kept at the first attempt (`P33-6`, `P33-8`) | real |
| *Stop using it* on both sources, then Settings, Modules, *Switch off*, *Restart now* | lab-app | "not confirmed: nothing is fetched" on both, the cache still shown; with the module off the card shows both addresses and what each is for, as before it was first switched on (`P32-3`, `P32-4`) | real browser |
| Tests against recorded answers (parsing; the module end to end on a fake NVD and CISA) | recorded responses of 26 November | pass | fake (recorded) |

### Item 33: reports written with a language model

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| A report from the dev environment with the owner's model server (qwen2.5:14b, read-only inference, a model already there) | the workstation's Ollama | kept at the first attempt in 6 s, 60 facts, every sentence citing its facts | real model, dev data |
| The same on lab-app (the workstation offered its local Ollama to lab-app over an SSH session it opened, relayed to the app's container only, because the workstation's firewall does not let lab-app in; nothing on the owner's machines was changed) | lab-app, the workstation's Ollama | first try: **dropped** by the checker after the retry (a sentence naming machines without a citation): the rule works on a real model; the facts also listed failures a later job had fixed, now left out | real |
| After the two fixes (fixed-later failures left out, the citation form shown by example), *Write a report of the last 7 days* again | lab-app, the workstation's Ollama | **kept** at the first attempt: 26 facts, every paragraph citing them, marked as written by `qwen2.5:14b` (`P33-3-report`) | real |
| *By mail: every day, 10:00*, then waiting for the slot | lab-app, the workstation's Ollama, the lab's mail catcher | at 10:08 (the module's 10-minute round after 10:00) the report was written, kept after one correction (27 facts), and mailed through the app's mail path: "[Liminal] Daily report, written by a language model", the model named, the facts under each paragraph with links into the app (`P33-4`, `P33-5`) | **real: the first scheduled report** |
| The mailed report against the vulnerability watch's page | the same mail, lab-app | **defect**: the report said "4 CVEs are open on your machines, none rated high or critical", while the watch rated CVE-2026-4738 critical 9.4 (NVD); the report used the image scanner's rating. Fixed (D-191): the watch gives the NVD's rating to the core, the report names whose rating it uses | real |
| The same mail's summary cited all 27 facts in one general sentence; the prompt now says the summary is general and needs no ids. Two reports in dev with the real model (7 days, 60 facts; 1 day, 43 facts) | the dev environment, the workstation's Ollama | both kept at the first attempt, summaries without ids | real model, dev data |
| After the review's fixes (D-194: the rule checked per sentence against the facts each sentence cites, no links or code): reports in dev with the real model, 1 day and 7 days | the dev environment, the workstation's Ollama | the first try of the hyphen check dropped one report for "non-existent" (narrowed); then 5 of 5 kept, each within the one allowed correction | real model, dev data |
| The hosted backends (OpenAI-compatible, Anthropic) | fake model servers | request shapes, keys in their headers, redaction | fake |

### Item 34: closing, the gate and the lab left for the owner

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| `scripts/lab.mjs`, the gate's "Afterwards", read before the closing gate | the script, D-178 | **defect**: it still started `apt-daily.timer` and `apt-daily-upgrade.timer`, which D-178 says the lab keeps off; after a passing gate, unattended-upgrades would have patched lab-linux by itself. Fixed: only the marker goes (D-195) | the script, not the app |
| Rings, *Membership*: lab-linux and lab-win to *No ring*; the Overview's inventory, *Remove* on each guest marked "Vanished" (9004 to 9006) | lab-app | no member in any ring; the three gone from the inventory, "2 targets without a ring" (`P34-1`) | real |
| lab-win rolled back to `before-test` by root, *Collect now* | lab-win, lab-app | 6 pending (2 security), KB890830 held back: as item 28 left it | real |
| `node scripts/lab.mjs gate next`: deploy `next` (e035be4), lab-linux to `before-test`, scenario B as the guide says (`gate-next-*`) | lab-app, lab-linux, `pve-p1` | **passed**: the dry run "preflight passed"; the job 22:38:38 to 22:43:04 local "Rolled back after a failed health check; healthy again"; Proxmox tasks `qmsnapshot`, `qmrollback`, `qmstart` by `liminal@pve` OK; from outside kernel 6.12.41, libc6 2.41-12, 125 upgradable, marker check 0; in the app 126 pending, all 126 held, then released by the gate's last step. Afterwards the apt timers inactive and still 125 upgradable: the fixed "Afterwards" (D-195) | **real** |
| After the merge (c160624): `node scripts/lab.mjs deploy` from main, lab-linux rolled back to `before-test` by root, *Collect now*; then the fresh `before-test` of 9002 and 9003 as root (D-195), lab-app's after this record | lab-app, lab-linux, lab-win, `pve-p1` | lab-app on `main` c160624, the app healthy, HTTPS 200; lab-linux kernel 6.12.41, Debian 13.0, 125 upgradable, timers off, no marker; in the app 126 pending, none held, no job active, no ring member; lab-win 5 pending, KB890830 held; snapshots taken 22:49 local with the guest agent freezing the file systems | real |

## 2026-11-25, the first real test on the lab host (brief continuation 4, items 24 to 28)

The owner lent one Proxmox VE node for the first real test (docs/lab.md): `pve-p1`,
Proxmox VE 9.2.26, a single node, reached as root only to build the lab and to check results
from outside. "Real" in this section means the real node, real VMs on it, real snapshots
and rollbacks. The app ran on its own VM on that node (`lab-app`), installed with
`deploy/install.sh` from the branch `item-16`, and used only what docs/first-real-test.md
gives it: the `liminal@pve` token with the LiminalPatch role, the `liminal` user with its
own key on Linux. Every owner action was a click in headless Edge (`scripts/lab.mjs`); the
API was used to follow jobs. Mail went to a mail catcher inside the lab, not to a real
mailbox.

### Item 24: the host and the lab

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| The host before anything was made: not in a cluster, storages, guests, backups (docs/lab.md section 1) | `pve-p1`, read only | single node, no guests, no backups on `local`; a Proxmox Backup Server with a USB datastore on the host (protected, untouched) | real |
| `deploy/install.sh` on a fresh Debian 13 VM at the README's size (2 vCPU, 2 GB, 20 GB), from a clone whose origin is a local bare repository | `lab-app` (VMID 9001) | passed in about 4 minutes: Docker from Docker's repository, key, certificate, `.env`, build, both containers healthy, **the systemd backup timer installed and active** (never run on a real systemd VM before), the printed TLS fingerprint the same as the one the browser pinned | real |
| `git pull` and `deploy/update.sh` with a new commit | `lab-app` | passed: the new code in the running container, `0.1.0 -> 0.1.0` | real |
| First sign-in: the setup token from the admin CLI, the setup page, the admin created | `lab-app`, headless Edge | passed | real |
| Settings, Mail and notifications: the lab catcher without TLS, *Send a test mail* | `lab-app`, mailpit on lab-app | "Sent. The server answered: 250 2.0.0 Ok: queued"; the mail in the catcher | real (lab catcher, not a public provider) |
| "The Proxmox token": `pveum` lines of the guide for Proxmox VE 9, the credential form, the Proxmox node form, the connection test, the TLS fingerprint compared with the node's `pve-ssl.pem` before *Trust and continue* | `pve-p1` | *Connected*: API "Proxmox VE 9.2.26, token accepted", *Token privileges* "All required privileges present", *Nodes* "pve-p1 (online)"; warnings *Optional privileges* (VM.Migrate) and *SSH* (no key: inventory only), as the guide says | **real (first real Proxmox API call)** |
| The node's guests after its test | `pve-p1` | **failed**: nothing discovered; discovery ran only hourly. Fixed (D-153); after `update.sh`, the node's *Test* discovered `lab-app` and `lab-linux` with their addresses from the QEMU guest agent at once, and `lab-linux` linked to VM 9002 by its address | real |
| The *Optional privileges* warning | `pve-p1` | said "guest IP lookup or migration will be limited" although IP lookup worked; now "Missing VM.Migrate (moving guests between the nodes of a cluster; not used on a single node)" (D-154) | real |
| Scenario A steps 1 and 2: the `liminal` user and sudo rule (the guide's commands), *Add target* with a new key, the key installed with the guide's three commands, the host key compared with `ssh-keygen -lf` on the VM before trusting | `lab-linux` (VMID 9002, Debian 13.0) | *Connected* with SSH, Operating system (Debian 13, kernel 6.12.41), Package manager (apt), Root access (passwordless sudo), systemd (running) | real |
| `qm snapshot 9002 before-test` at scenario A step 3 | `pve-p1` | taken with a guest file-system freeze through the agent | real (by root, as the owner would by hand) |

### Item 25: scenarios A and B

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| A step 4, *Preflight* | `lab-linux`, `pve-p1` | **failed**: "Package manager free: In use: 764 unattended-upgr", Debian's idle `unattended-upgrade-shutdown --wait-for-signal`, which holds no lock; a patch job would have stopped on it too. Fixed (D-156); again: *Ready for a patch job*, every line of the guide's table ticked (sudo for sh, apt-get, systemctl, systemd-run, journalctl; token privileges on `/vms/9002` and `/nodes/pve-p1`; snapshot possible; 389 GiB free on local-lvm; the guest agent answers) | real |
| A step 5, *Next: dry run* | `lab-linux` | **failed**: "the plan is ready" with no update in it, while 125 were pending: the state had never been collected (D-158). Fixed; again: "Collecting the pending updates now (never collected before)", the plan with 126 updates (47 security), the snapshot, the reboot rule, health checks and what happens on failure | real |
| A step 6, *Patch now* | `lab-linux`, `pve-p1` | **passed**: "Installed 126 updates, rebooted; healthy" in 1 min 22 s. The snapshot `liminal_2bc2ae8b2f51` made through the app's token (task by `liminal@pve`, shown in the Proxmox UI next to `before-test`); apt through a transient systemd unit with its output line by line ("125 upgraded, 1 newly installed"); a real reboot ("Back after 30 s", uptime checked); health: SSH, "14 services that ran before still run", no new failed units; the snapshot kept 24 h. From outside: `apt list --upgradable` empty, kernel 6.12.118 running, Debian 13.8 | **real: the first real Proxmox snapshot, systemd-run apply, reboot and service health check** |
| B prerequisite: `qm rollback 9002 before-test`, start, then the Overview's update count and *Collect now* | `pve-p1`, `lab-linux`, headless Edge | **failed** at first: the count read "up to date" as plain text, so there was no way to *Collect now* (D-159). Fixed; again: "up to date" opens the dialog, *Collect now* finds 126 pending | real |
| D-158 again before B | fake homelab test | the first fix trusted a collection younger than 10 minutes; a VM rolled back by hand right after a job would have planned nothing. Every patch job now collects first | fake (test), reasoning from the real flow |
| B step 1 and 2: marker, *Checks* (Command exit code), *Preflight*, dry run | `lab-linux` | the check exits 0 before; the plan's health line lists "command check" | real |
| B step 3, *Patch now*, the live page captured every 2 s (119 frames) | `lab-linux`, `pve-p1` | **passed**: 126 updates installed, rebooted, the health check "FAILED: Command test ...: exit 1, expected 0" three times a minute apart, then *Roll back* to `liminal_2c3507828345` through the app's token, the guest started, *Health check after rollback* "ok: Command ...: exit 0"; "Rolled back after a failed health check; healthy again" in 3 min 50 s. The page: "Rolled back: lab-linux is back in its earlier state and healthy", *What went wrong*, *What the app did*, *Checked again* | **real: the first real rollback** |
| B, from outside | `pve-p1` task list, `lab-linux` | tasks `qmsnapshot`, `qmrollback`, `qmstart` by `liminal@pve`, all OK; the VM back on kernel 6.12.41, libc6 2.41-12, openssh-server 1:10.0p1-7, 125 upgradable, the marker check passing | real |
| B, the held versions | the app, `lab-linux` | 126 pending, 126 held; the Overview's dialog marks each "held back" with *Offer again*; a dry run afterwards lists them under "Held back: Not installed because an earlier job rolled them back" | real |
| B, the mail | lab mail catcher | "[Liminal] lab-linux: update rolled back" within seconds, naming the snapshot, the hold and the job link `https://192.168.1.220/jobs/...` | real (lab catcher) |
| B, afterwards (the guide): *Checks*, *Remove*; the marker removed; timers started | `lab-linux` | as written | real |

### Item 26: scenario D

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| D step 1: *Schedules*, *Script library*, *New script* `scenario-d` with `WHO` and the secret, required `API_TOKEN`, exit 0, 120 s | `lab-app`, headless Edge | saved as v1 | real |
| D step 2: *Schedule…* on the script's row | headless Edge | **failed**: the address changed, no form opened (D-160). Fixed; the form opens with the script and v1 chosen. The parameters appear once a machine is ticked (the guide listed them first; corrected in the guide) | real |
| D step 2: name, the secret, the machine, *Once* in 8 minutes, *Save and dry run* | `lab-linux` | "This machine, right now: lab-linux"; the dry run's plan: the script, `WHO = "scenario D"`, `API_TOKEN = (secret, hidden)`, the command, the snapshot, the health checks; nothing ran | real |
| D step 3: the scheduled run at 22:44 | `lab-linux`, `pve-p1` | **ran on time**: snapshot through the token, "hello scenario D", "token: [secret]", "token length 22", the `df` lines; "scenario-d v1 exited 0 after 0 s; healthy"; `/var/tmp/scenario-d-ran` written; `4711` not in the text export | **real: the first real scheduled run** |
| D step 3, the secret on the VM (beyond the guide's two folders) | `lab-linux` | **failed**: the guide's `grep` found nothing, but the persistent journal held "token: scenario-d-secret-4711": under systemd the run's output went to journald (D-163). Fixed; rescheduled from a clean snapshot (22:54): ran on time, and as root no journal line, no file under /var/lib/liminal-jobs, /tmp, /var/tmp, /var/log, /root, /home, /etc, no job folder left. (The guide's own `sudo grep -r 4711` puts the pattern into the journal through sudo's log; the check builds it at run time) | real |
| D step 4: *New version…* v2 (`touch /var/tmp/scenario-d-v2`, `exit 3`), the schedule's *Edit*: v2, *Run now only*, *Save*: a dry run first, then *Run now* | `lab-linux`, `pve-p1` | "Rolled back after scenario-d exited with 3, expected 0. Last lines: hello scenario D \| token: [secret] \| ...; healthy again"; Proxmox tasks `qmsnapshot`, `qmrollback`, `qmstart` by `liminal@pve`; on the VM `/var/tmp/scenario-d-v2` does not exist, `/var/tmp/scenario-d-ran` does; the mail "lab-linux: script scenario-d v2 rolled back" with `[secret]` | **real** |
| The rollback mail's wording | lab catcher | "... 5% / The guest was rolled back": the script's last line ran into the next sentence (D-164). Fixed; rerun: "... 5% /. The guest was rolled back ... and is healthy again." | real |
| D step 4 again from a clean snapshot (after D-163 and D-164) | `lab-linux` | **failed**: "still unhealthy after rollback" and a "STILL NOT HEALTHY" mail: the services baseline held `user@1000.service` (my login to check the VM) and `systemd-hostnamed.service` (on demand); neither ran after the rollback (D-165; a patch job would have rolled back a good update the same way). Fixed; again from a clean snapshot, with a login session open at the preflight: "healthy again", "7 enabled services that ran before still run", `scenario-d-v2` absent, the secret nowhere | real |

### Item 27: lab-win, scenarios C and E

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| The evaluation ISO: Microsoft's Evaluation Center page in headless Edge | microsoft.com | the ISO links are on the page itself, no form, no sign-in (2026-11-25); downloaded over HTTPS (8.2 GB, build 26100.32230), the VirtIO ISO 0.1.302 from fedorapeople.org | real |
| lab-win: unattended install from the answer ISO, VirtIO SCSI and network drivers during setup, guest tools at the first logon | `pve-p1`, VMID 9003 | Windows Server 2025 Standard Evaluation (Desktop Experience) signed in about 8 minutes after creation; guest agent answers; `NoAutoUpdate` set; a read-only Windows Update API search lists 5 updates (the 2026-11 cumulative KB5131080, a .NET security update, Defender and the removal tool) | real |
| The answer file's password | lab-win | Windows blanked it in `Panther\unattend.xml` but kept it in `Panther\unattend-original.xml`; that file was deleted before any snapshot | real |
| C step 1, the guide's OpenSSH lines | lab-win | sshd running, but **the firewall line did nothing**: the rule already existed, for the Private profile only, open to any address, and the network is Public; the connection test then timed out (D-161). Fixed in both Windows guides; with the new lines port 22 answers from lab-app only (closed from the workstation) | real |
| C step 2, *Add target* (Windows, new key, Administrator), the guide's key lines, *Test*, the host key compared with `ssh-keygen -lf` on the VM | lab-win | *Connected*: SSH, PowerShell 5.1.26100.7462 on Windows Server 2025 Standard Evaluation (build 26100.32230), Administrator, Windows Update service, Scheduled tasks; helper "not installed yet". **First real Windows connection.** Not linked to its VM until the next hourly discovery (D-162); fixed, then linked by its test | real |
| C step 3, *Helper*, *Install* | lab-win | **failed**: "Split-Path : Cannot bind argument to parameter 'Path' because it is null", shown as CLIXML (D-166). Fixed; rolled back to the snapshot, target deleted and added again (which failed with a raw database error until D-167), the new host key after the rollback shown as changed and replaced after comparing it (D-168 moves the snapshot after step 2); then "Helper 1.1.1 installed and verified": on the VM the task `\Liminal\LiminalHelper` (Ready, SYSTEM), its folders, VERSION | **real: first real helper install** |
| C step 4, *Preflight* and dry run | lab-win, `pve-p1` | *Ready*: helper 1.1.1, its task, the Windows Update API answers, 46.9 GB free on C:, winget v1.11.510 found in the App Installer folder, the Proxmox lines; the dry run's plan: 6 KBs (KB4052623, KB5007651, KB890830, KB2267602, KB5127690, KB5131080), "Windows Update through the SYSTEM helper" | real |
| C step 5, *Patch now*: snapshot, handed to the helper | lab-win, `pve-p1` | snapshot `liminal_bbf2da855220` through the token; the helper searched, selected the 6 updates, downloaded and started installing; **the app's poll timed out every time** and its powershell.exe ran on (one died with OutOfMemoryException) (D-169). Fixed (helper 1.1.2 for new installs); after `update.sh` the job resumed when its lease ran out and showed the helper's lines | real |
| C step 5, the install | lab-win | the servicing finished, but Windows' own Malicious Software Removal Tool (KB890830, `MRT.exe /Q /W`) sat idle for an hour after its one-minute scan; stopped by hand as root (D-172). The helper then reported "3 installed, 3 failed" (KB890830 HRESULT 0x80070643; the cumulative and .NET updates not processed), but the 1.1.1 runner's result file was 100 MB and the poll's answer was cut off as "not valid JSON" (D-169, the result side). Fixed | real |
| C step 5, first run, the end: **the first real Windows rollback** | lab-win, `pve-p1` | "Rolled back after a failed install": rollback to `liminal_bbf2da855220` through the token, the VM started; from outside the Proxmox tasks `qmrollback` and `qmstart` by `liminal@pve`, build 26100.32230 and the Defender platform 4.18.25080.5 back (the job had installed 4.18.26100.4). **But** "still unhealthy after rollback": "Not running any more: DPS, InventorySvc, MSDTC, StorSvc, UALSVC", checked 45 s after the restart; all five are Automatic (Delayed Start) and ran three minutes later (D-173: after a good patch's reboot the same would have rolled back a good update). Fixed | real |
| A status test failed every time after D-173's plan text | test database | the overview's "last job" was sorted by finish time alone, and two jobs of the test finish in the same instant (D-174). Fixed | fake (test) |
| C again from the clean `before-test`: KB890830 left held, the other five *Offer again*; *Helper*, *Install* (1.1.2), *Preflight* (ready), dry run (5 KBs, KB890830 "held back"), *Patch now* | lab-win, `pve-p1` | **passed**: "Installed 5 updates, rebooted; healthy" in 33 min 53 s (download about 9 min, install 27 min); the helper's lines live on the page; "The updates require a reboot", "Back after 212 s", "38 automatic services that ran before still run". From outside: build 26100.33822, the five updates in Windows Update's history with result 2 (succeeded), only KB890830 still pending | **real: the first real Windows patch with reboot** |
| The console during the reboot (`qm monitor` screendump every 6 s) | lab-win | the 12 captures in the first 72 s were all black (the display was off); deleted. The reboot itself is in the job log | real |
| E: *Settings*, *Modules*, *Software installation*, *Switch on*, *Restart now* | lab-app | the app was back within seconds; the menu has *Software* | real |
| E steps 1 and 2: the zip built with the guide's PowerShell on the workstation (SHA-256 D7EBF878...7901), *Add a package* with the upload, *Pick machines and a schedule*, *Save and dry run* | lab-app, lab-win | the form showed the same SHA-256; the plan: "Install from scenario-e.zip (361 bytes, SHA-256 d7ebf878...)", "C:\Program Files\ScenarioE\hello.txt does not exist", the warning *Verified only against fakes*, *Windows helper for this job* 1.1.2 | real |
| E step 3: *Run now* | lab-win | **passed**: snapshot, "Copying ... to the helper's inbox over SFTP", "Attachment ... verified (SHA-256 d7ebf878...)", "Extracted 2 file(s)", "Running as SYSTEM ...: install.cmd", "After: ... exists"; "Installed scenario-e.zip (C:\Program Files\ScenarioE\hello.txt exists); healthy". On the VM `hello.txt` says "installed by scenario E", the helper's `running` and `inbox` are empty | **real: first real zip install** |
| E step 3: *Run now* again; *Remove from…*, dry run, *Run now* | lab-win | "Already installed: ...hello.txt exists; nothing to do" (no snapshot taken); "Removed scenario-e.zip (... does not exist); healthy", the folder gone on the VM | real |
| E step 4: winget `7zip.7zip`, dry run, *Run now* | lab-win | **failed**: "Rolled back after 7zip.7zip: winget install 7zip.7zip exited -1073741515" (0xC0000135, a DLL not found): as SYSTEM, winget.exe could not load its framework packages (D-175); the install was rolled back by a real snapshot and the machine was healthy again. Fixed (helper 1.1.3) | real |
| Updating the helper to 1.1.3 (*Helper*, *Install*) | lab-win | **failed**: "Access to the path ... runner.ps1 is denied": the earlier reinstall had left the helper's files with empty access lists (D-176). Fixed; the first attempt with the fix timed out (cause not found), the next ones repaired the folder and installed 1.1.3; a `runner.lock` with an empty access list then made the runner exit at once; repaired, and install.ps1 now removes a leftover lock | real |
| E step 4 again with helper 1.1.3 | lab-win | **passed**: "Its framework packages on PATH: Microsoft.WindowsAppRuntime.1.8_..., Microsoft.VCLibs.140.00_..., Microsoft.VCLibs.140.00.UWPDesktop_...", winget "Found 7-Zip [7zip.7zip] Version 26.06", "Successfully verified installer hash", "Successfully installed"; "Installed 7zip.7zip (7zip.7zip is installed); healthy"; `C:\Program Files\7-Zip\7z.exe` exists, "7-Zip 26.06 (x64 edition)" in the installed programs. Again: "Nothing to do: 7zip.7zip is installed; healthy". *Remove from…*: "Removed 7zip.7zip (7zip.7zip is not installed); healthy", `7z.exe` gone, the helper's folders empty | **real: first real winget install as SYSTEM** |

### Item 28: the final code, and the lab left for the owner

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| `deploy` of the final commits (`git bundle`, `git pull`, `update.sh`) | lab-app | "update.sh exit 0", old build layers removed (D-171) | real |
| lab-linux rolled back to `before-test` as root, *Test*, the Overview's update count, *Collect now* | lab-linux, lab-app | *Connected* with the snapshot's host key and the app's key; 126 updates (47 security), all 126 still held from B | real |
| *Offer all 126 again* in the browser (D-170) | lab-app | "nothing is held back any more": 126 pending, 0 held | real |
| Settings API: `patch.snapshotRetentionHours` 24 to 1 (the lowest allowed), for this run only | lab-app | read back as 1; after the run set to 24 and read back as 24 | real |
| Scenario A again from `before-test` with the final code: *Preflight*, *Next: dry run*, *Patch now* | lab-linux, `pve-p1` | **passed**: preflight all green; dry run "the plan is ready" (126 updates); "Installed 126 updates, rebooted; healthy" in 2 min 02 s, "Back after 33 s", "7 enabled services that ran before still run" (the D-165 baseline), no new failed units, snapshot `liminal_e587948e0b64` "kept until 03:31". The log said "kept for 1 hours" (now "1 hour"). From outside: kernel 6.12.118, Debian 13.8, nothing upgradable, no failed units | real |
| lab-linux rolled back to `before-test` again, *Test*, *Collect now* | lab-linux, lab-app | *Connected*; 126 pending, 0 held: ready for A or B | real |
| lab-win rolled back to `before-test` as root, *Test*, *Collect now* | lab-win, lab-app | guest agent after 10 s, sshd running; *Connected* with the same host key, "Windows helper: Not installed yet" (as the guide expects before step 3); 6 updates, KB890830 held | real |
| lab-app's `before-test` (`qm snapshot 9001 before-test --vmstate 0` as root) | `pve-p1`, lab-app | "freeze guest filesystem", "thaw guest filesystem"; the app answered right after | real |
| The app deletes its safety net after the retention (the background cleanup, every 15 min), with lab-linux meanwhile rolled back to `before-test`, so the snapshot was off the VM's current branch | lab-app, `pve-p1` | **passed**: `liminal_e587948e0b64` expired 02:31:21 UTC and was deleted at 02:32:55 (`safety_nets.deleted_at`, no `delete_error`; audit `safety_net.delete` by the system); on the host the task `qmdelsnapshot:9002:liminal@pve!patch` ended OK and `qm listsnapshot 9002` no longer lists it (checked every minute from outside: gone at 02:33:52) | **real: the first real deletion of a safety net after its retention** |

### Now verified for real, and still only against fakes (after the lab, 2026-11-26)

**Ran for real** on the lab (Proxmox VE 9.2.26, Debian 13 VM with systemd, Windows Server 2025),
with only the guide's privileges: the Proxmox connection test and its privilege check;
discovery of a node and its VMs with addresses from the guest agent; every Proxmox line of the
preflight (privileges per path, snapshot capability, storage, guest agent); snapshot create
and verify, snapshot rollback and starting the guest, through the token, with the task waits;
the app deleting its own snapshot after the retention (item 28, a 1-hour retention);
`deploy/install.sh` and `deploy/update.sh` on a VM with systemd, the backup timer installed;
Linux: apt through `systemd-run`, a real reboot and the wait for it, the enabled-services and
failed-units checks, a real rollback (B), holds of 126 versions honoured by a later plan; a
script on a schedule, on time, with a secret that is found nowhere on the VM, and a failing
version rolled back by a real snapshot (D); Windows: OpenSSH by the guide, the connection test,
the helper install and update (1.1.1 to 1.1.3), its preflight, Windows Update through the helper
with a reboot and the wait, the services check, a real rollback after a failed install, the KB
allow-list (KB890830 held while the others installed), PowerShell's error text; zip installs
with a file rule (SFTP, the runner's SHA-256 check, extraction, SYSTEM, cleanup, nothing to do,
removal) and winget installs as SYSTEM (install, nothing to do, removal); the job page live,
mails into a lab catcher; resuming a job after an app restart (`update.sh` during C's install).

**Still only against fakes or stubs**, honestly:
- **Proxmox**: a verified backup as the safety net (vzdump) and its restore (the lab's
  storage could snapshot, so it was never needed); a deletion that fails (it is stored and
  logged, not shown on the overview: D-177); LXC containers; clusters and migration; the
  backup-server rule; the domain-controller rule.
- **Windows**: PowerShell scripts through the helper; zip detection by a registry value or a
  command; Windows event log collection for the log module; Windows Server 2019 and 2022.
- **Linux**: dnf (Fedora, RHEL family); Linux package installs and library-script installs
  through the Software module with a real snapshot (only the dev container and a fake snapshot);
  Ubuntu.
- **Planner jobs** (rings, maintenance windows, approval) on real targets: the lab's jobs were
  started by hand or by a schedule.
- **Docker**: only the dev Docker-in-Docker host (item 19), not on the lab.
- **Mail through a public provider**: only mail catchers.
- **Log analysis**: as in item 19.
- **main itself**: the scenarios ran on `item-16`; main shares A, B and C's code and has most
  of the defects found (decisions D-153 to D-176 say which), but main was not run on the lab.

## 2026-11-25, item 16 (scheduled jobs, brief continuation 3, branch item-16)

### 16.1 Scheduler

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| Timing in the installation's time zone: every kind, both daylight saving transitions in Stockholm and New York, cron syntax and refusals (`policy/timing.test.ts`, 10 tests) | pure functions, the Node `Intl` time zone data | passed | not a target (pure code) |
| The scheduler on the fake clock (`services/schedules.test.ts`, 22 tests): dry run first, real run after it, a moved version, changed parameters, spring forward and fall back with a daily 02:30, weekly, monthly, cron, once, run now only, missed runs skipped and reported, run once when back, a late tick, no overlap, a busy machine, the runner guard, resolution by machine, ring, tag (own and Proxmox), zone and OS type, the confirmed list, a later machine waiting for approval, no snapshot path, window schedules, sealed secrets, pause and resume, history, an item that vanished | test database, fake homelab, a test kind of work | passed | fake |

### 16.2 Script library and script jobs

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| `LIMINAL_IT_SSH=1` `linux-action.it`: a shell script as root with two parameters as environment variables (one secret), in a private folder; the secret not on any command line while it ran (`ps`), and no file on the target holding it afterwards; exit 3 named with its last line; `sleep 300` with a 10 s limit stopped by `timeout` (exit 124) within the minute; the interpreter on the first line checked read only (`python9` missing, `/bin/bash` there) and a bash script run | dev Debian container | passed | real |
| First run of that test | dev Debian container | failed: "the job is not on the target any more". The new root-only job folder (mode 700) could not be read by the poll, which ran as the login user. Fixed: the poll runs as root too (D-146); the Linux patch, holds, readiness and probe integration tests run again afterwards: all passed (one real package upgraded on the container) | real |
| `node scripts/verify-dev.mjs scripts`: three scripts and three "run now" schedules on `it19-debian`, saved with the machine list from the preview, each with its dry run first, then run now | dev Debian container through the API, fake Proxmox snapshot of guest 104 | success with a secret parameter: "exited 0 after 0 s; healthy"; the script printed the token and the log shows `token in the output: [secret]` and `token length 20`; the secret found in none of the job API, the text export, the schedules API, the events API, the audit log, mailpit. Exit 3: "Rolled back after ... exited with 3, expected 0. Last lines: about to exit 3; healthy again". Timeout 15 s: stopped after 15 s (exit 124), rolled back, healthy | real script runs, fake snapshot and rollback |
| Script jobs on the fake homelab (`jobs/scripts.test.ts`, 11 tests): the plan of a dry run, a real run, a wrong exit code with rollback and the mail, a timeout, a script that breaks the machine, the safety net switched off, Windows through the helper interface, an older helper, immutable versions, sealed secret defaults and validation, a required secret | test database, fake homelab, recording mailer | passed | fake |
| Windows PowerShell scripts through the helper (helper 1.1.0) | fake Windows hosts only | passed in the fake tests; labelled "Verified only against fakes" in the preflight, the job log, the library and the schedule page | fake |
| runner.ps1, install.ps1, uninstall.ps1 with the PowerShell parser (Windows PowerShell 5.1 and PowerShell 7) | this workstation, read only | parsed, no errors | not a target (parser only) |
| The script library page and a rolled-back script job in headless Edge | dev UI | the library lists the scripts with "Schedule…"; the job page reads "Rolled back: it19-debian is back in its earlier state and healthy", the run step captioned "What went wrong", the plan "Shell script ..., version 1" | real browser |
| A full `npm test` run once failed 6 inventory tests (discovery) | test database | not reproduced: the file alone and the next full run passed (258 tests, 0 failed). Watched for in later runs | fake |

### 16.3 Software installation (module), Linux

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| `node scripts/verify-dev.mjs software-on`, restart, `software`: packages added through the module's route, schedules saved with the preview's machine list, each with its dry run first | dev Debian container through the API, fake Proxmox snapshot of guest 104 | `tree` (absent before): "Installed tree in 3 s; healthy" (real `apt-get update` and `apt-get install`); run again: "Already installed: tree 2.2.1-1 is installed; nothing to do" (no snapshot taken); removal: "Removed tree in 3 s; healthy"; again: "Not installed: tree is not installed; nothing to remove"; a package that does not exist: apt-get exited 100, rolled back to the fake snapshot, "healthy again" | real apt, fake snapshot and rollback |
| First run of that check | as above | every result as expected, but the failure read "apt-get exited with 100 ...: Reading package lists... \| Reading package lists... \| Building dependency tree... \| …": apt's reason was cut off. Fixed: the summary takes apt's "E:" and dnf's "Error:" lines (D-149), also for patching; run again: "... while installing liminal-no-such-package-mwvyh7h0: E: Unable to locate package liminal-no-such-package-mwvyh7h0; healthy again" | real |
| The module on the fake homelab (`modules/software/module.test.ts`, 7 tests): off adds no routes and no kind of work; install, nothing to do, removal, nothing to remove; a failing install rolled back; an install that breaks the machine rolled back with the package gone again; a library-script install with a file rule; versions beside each other; validation | test database, fake homelab | passed | fake |
| The Linux pieces (`providers/linux-action.test.ts`, 4 tests): the real apt failure text, package commands, the package database answer, where parameters go | pure functions | passed | not a target |
| Module permissions `targets.act` and `files.store` refused to a module that did not ask for them; the boundary test with the new module folder | test database, source files | passed | fake |
| The Software page in headless Edge | dev UI with the module on | the menu shows "Software"; the page lists the packages with "Install on…", "Remove from…", "New version…" | real browser |

### 16.4 Windows installation: zip and winget

Nothing here touched a Windows machine of the owner's, and nothing ran as SYSTEM.

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| `deploy/dev/helper-check.ps1` in Windows PowerShell 5.1 and PowerShell 7, as a normal user: dot-sources runner.ps1 (only its functions; no helper folder created), builds zips in a new temp folder, removes it afterwards | this workstation, read only | checksum that matches: accepted; one that does not: "Attachment checksum mismatch ... Nothing was extracted or run"; a zip with a folder: 2 files extracted; a "../escaped.txt" entry: refused, no file written inside or outside; a text file named .zip: refused; winget found in both, `v1.29.380` | real (the runner's own code, not as SYSTEM, no install) |
| winget lookup as a normal user | this workstation | Windows PowerShell 5.1 cannot list `C:\Program Files\WindowsApps` (access denied) nor `Get-AppxPackage -AllUsers`, and found winget through the current user's App Installer package; PowerShell 7 listed the folder. Same path both times. SYSTEM, which the helper runs as, can list the folder; that was not tried (not allowed here) | real, read only |
| First run of the not-a-zip check | this workstation | refused, but the message was .NET's ("Exception calling OpenRead ... Central Directory corrupt"); now "notes.zip is not a readable zip archive (...); nothing was extracted or run" (D-150) | real |
| runner.ps1, install.ps1, uninstall.ps1, helper-check.ps1 with the PowerShell parser (5.1 and 7) | this workstation | parsed, no errors | not a target |
| Windows installs on the fake homelab (`modules/software/windows.test.ts`, 8 tests): upload with SHA-256 and size, a file over the limit refused with nothing written or recorded, wrong content type, a non-zip refused; a zip install with the exact plan (file, size, SHA-256, command), nothing to do the second time (no snapshot), removal; an installer exiting 1603 rolled back; a stored zip changed on disk never sent (SHA-256 mismatch, rolled back); winget found for SYSTEM, installed, nothing to do; winget missing and Windows build 14393 refused before anything ran, and the owner's preflight warning; an older helper named with the version needed; the helper's job files | test database, fake Windows hosts, the real file store | passed | fake (the file store is real) |
| SFTP into the helper's inbox, the runner as SYSTEM, `cmd /d /s /c`, winget as SYSTEM, a registry or command detection rule on Windows | none | not run anywhere real | **not verified: fakes only** |
| First run of the test "a stored zip that changed on disk is never sent" | test database, real file store | failed: the job succeeded. My test was wrong, not the code: it wrote a zero into the zip's last byte, which is already zero in a zip, so the file did not change. The test now flips a byte in the middle; the SHA-256 check stops the run and the job rolls back | fake |

### 16.5 Fit and finish

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| The verdict and the activity strip for schedules (`services/schedule-overview.test.ts`, 3 tests): a failed scheduled job once, linked to the job; waiting for approval with the reason; a missed run; a schedule whose version is gone; ▶ and ↺ marks with names | test database, fake homelab | passed | fake |
| `node scripts/shoot.mjs` with the overview, schedules, a schedule, the script library, the Software page, the new-schedule, new-script and add-a-package dialogs, and two install jobs, light and dark at 1360 px (20 shots) and at 390 px (18 shots) | headless Edge, the dev UI with the module on, the dev database (real runs on the dev containers, four demo schedules on the fake homelab) | no console errors, no horizontal page scroll; the verdict lists each failing schedule with its own link; the strip's legend has ▶ "script ran" and ⇩ "installed or removed"; the overview's last card reads "Built, not yet tried on a real machine" | real browser, mixed data |
| `node scripts/check-software-ui.mjs`: add a winget package and a zip package through the Software page's form (a real upload of a small zip through the browser), then "Pick machines and a schedule" | headless Edge, dev UI | winget: form filled and saved in 1.3 s; the schedule form opened with the package chosen and its machine listed in 0.6 s; zip: upload, command, detection rule and save in 1.5 s; the form showed the file's SHA-256 | real browser and upload |
| First run of that check | headless Edge | failed on a console error: the schedule form asked for the machines (`POST /api/v1/schedules/preview`) before any were chosen, and the server answered 400. Fixed: the form asks once the choice is complete and says itself what is missing (D-151) | real browser |
| At 390 px the Software table's buttons wrapped into a tall column | headless Edge | they stay on one line now; the table scrolls inside its card like the other tables | real browser |
| `node scripts/verify-dev.mjs scripts` and `software` again with the final code | dev Debian container through the API, fake snapshot | the same results as in 16.2 and 16.3: success with a secret (found nowhere: job API, text export, schedules API, events API, audit log, mailpit), wrong exit code and timeout rolled back; tree installed, nothing to do, removed, nothing to remove, the failing install rolled back with apt's "E:" line | real runs, fake snapshot |
| Left in the dev database afterwards | dev database | the verification schedules (run now only, so they never run on their own), four demo schedules on the fake homelab, paused; the software module switched off again | not a check |

## 2026-11-24, item 22 (history and the log analysis on the overview)

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| The overview's activity strip and the log analysis card, light and dark, and 390 px wide | headless Edge; the dev database (real jobs on the dev containers from items 19 to 21, fake homelab jobs, real Trivy findings) | the strip shows the rollbacks of the day first, counted findings with their worst severity, a legend; the card shows the most severe open finding from the real qwen2.5:14b analysis with its suggested action; no horizontal scroll | real browser and model, mixed data |
| Activity data, module cards, the log analysis card | tests on the fake homelab and a fake model server | passed | fake |
| The module switched off through the API and the dev server restarted (item 23) | headless Edge | the overview shows no log analysis card and no Logs menu entry; the activity strip stays. The verdict still lists "2 high findings from log analysis": they stay in the core findings table while open (item 13 behaviour, unchanged) | real browser |

## 2026-11-24, item 21 (the job view, live)

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| A real patch job on `it19-debian`, watched in headless Edge mid-run (dark) and at the end (light) | dev Debian container (8 real packages), fake snapshot | "Running: Apply updates" with live badge and timer, the safety net line, the active step highlighted; at the end "Installed 8 updates; healthy" with the full apt output | real target, fake snapshot |
| The same target right after scenario B | dev Debian container | the job installed nothing, correctly (the 8 versions were held by scenario B's rollback), but said only "Nothing to install": now it names the held versions (D-134); released with "Offer again" through the API and run again | real |
| A patch job on the fake `web-lab`, whose update breaks nginx, mid-run and finished (light and dark) | fake homelab | the rollback reads as one story with the plain header; the snapshot name and time on their own line | fake |
| Timer and log update without a reload; the pulse only without reduced motion; 390 px wide | headless Edge, a running fake job | step time 0 s, then 3 s; log 13, then 15 lines; animation "none" under reduced motion, "step-pulse" without; no horizontal scroll; no console errors | real browser, fake job |

## 2026-11-24, item 20 (preflight and the first real test)

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| Preflight of `it19-debian` through the API and in the browser | dev Debian container, fake Proxmox for the guest part | 1 thing to fix: "Reboot possible" fails, because it is a Docker container; sudo, package manager, free space real and passed; the guest part (privileges on `/vms/104`, snapshot, storage, agent) passed against the fake node | real (target), fake (Proxmox) |
| Preflight of `it19-dind` through the API | dev Docker-in-Docker | found the compose project `demo` whose file `/opt/demo/compose.yaml` is gone (the host's root file system had been recreated, its containers kept on the volume): a real problem an update would have hit | real |
| `LIMINAL_IT_SSH=1` `readiness.it`: the Linux readiness script and the Docker readiness against the dev containers | dev containers | passed; the Debian container's package database, job folder, apt preferences and sudoers are byte for byte the same afterwards | real |
| First run of that test | dev Debian container | failed: the script said "wsl container", because under Docker Desktop `systemd-detect-virt` (even with `-c`) reports WSL. Fixed: `/.dockerenv` and `/run/.containerenv` are checked first (D-128) | real |
| Scenario B's check (docs/first-real-test.md) through the API: marker, command check, real patch job | dev Debian container (8 real packages), fake snapshot | the check exited 0 before the job and 1 after the install; the health step failed after three tries and the rollback ran; the check after the rollback failed too, because the fake snapshot does not put the container back (on a real VM the snapshot holds the older package database, and the check passes) | real check and apply, fake rollback |
| First run of scenario B | as above | ended "Roll back failed: snapshot ... not found": my own edit restarted the dev API during the job, and the fake hypervisor keeps its snapshots in memory. Not a product defect; run again without edits | fake |
| The guide's first way to get a pending update (downgrade tzdata to an older version apt knows) | dev Debian 13 | apt knew only one tzdata version: dropped from the guide (D-130) | real |
| Preflight tests through the HTTP route (11) and the read-only Proxmox calls (stub) | fake homelab, stub | passed | fake |

Still only against fakes or stubs for item 20: every Proxmox line of the preflight
(privileges per path, snapshot capability, storage status, guest agent), and the
whole Windows preflight.

## 2026-11-24, item 19 (brief continuation 2)

### Setup

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| Build `liminal-dev-linux-target` with `--build-arg BASE=debian:trixie-20261005-slim` (an older Debian 13 base, so a real upgrade has real packages to install: libc6, apt, zlib1g, liblzma5, tzdata, base-files, libapt-pkg7.0, libc-bin; 4 of them from the security archive) | Docker on the workstation | built | real |
| Build `liminal-dev-docker-target` and the production image `liminal-homelab:local` | Docker on the workstation | built | real |
| `docker compose -f docker-compose.dev.yml --profile targets --profile mail up -d` | dev containers | running | real |

### Integration tests

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| `LIMINAL_IT_SSH=1`: real container update and restore of a canary (`docker-update.it`), test and discover a Docker host (`docker.it`), apt accepts the hold file (`linux-holds.it`), detached `apt-get dist-upgrade` (8 packages upgraded) with resume, probe and health (`linux-patch.it`), host key trust and probe (`linux.it`), log collection without journald and from Docker containers (`logs.it`) | dev Debian and Docker-in-Docker containers | 7 passed (run twice: before and after the fixes below) | real |
| `LIMINAL_IT_SMTP=1` (`mail.it`): STARTTLS with AUTH, the usual mistakes as sentences, an event mailed end to end | mailpit | 3 passed | real |
| `LIMINAL_IT_TRIVY=1` (`trivy.it`): the pinned Trivy 0.76.2 from the production image scans `nginx:1.27-alpine` by digest | Trivy in `liminal-homelab:local`, Docker Hub, the Trivy database | passed: 219 findings (3 critical, 67 high, 103 medium, 46 low), all with a fix | real |
| `LIMINAL_IT_OLLAMA=http://192.168.1.100:11434 LIMINAL_IT_OLLAMA_MODEL=qwen2.5:14b` (`logs.it`): one analysis of a synthetic digest through Ollama's native API | the owner's LAN Ollama, model already present | passed: 14.7 s, 2 findings, none dropped | real (read-only inference) |
| `npm test` (the whole suite, after the fixes) | test database, fakes | 184 passed, 0 failed, 12 skipped (the opt-in integration tests above) | fake |

### Through the real API (HTTP, as the UI does it)

| Check | Against | Result | Real or fake |
| --- | --- | --- | --- |
| Add the Linux target `it19-debian` (127.0.0.1:2222) with its own new key; install the key; the connection test stops on the changed host key (the container was recreated), the key is confirmed, the test passes (warning: no systemd) | dev Debian container | as expected | real |
| Link `it19-debian` by hand to guest 104 of the fake Proxmox node `fake:pve`, so a patch job has a safety net to take | fake Proxmox | linked | fake (the snapshot is fake; everything on the target is real) |
| Collect state | dev Debian container | 8 pending updates, 4 of them security | real |
| Dry run | dev Debian container | succeeded; plan written; nothing changed | real |
| Real patch job, followed to the end | dev Debian container (fake snapshot) | succeeded: "Installed 8 updates; healthy"; afterwards no pending updates and `apt-get -s dist-upgrade` lists 0 packages | real apply and health check |
| Same again after the fixes (container recreated) | dev Debian container | succeeded; every line of apt's output in the job log, including "8 upgraded, ..." | real |
| Patch job on the real but unlinked target `debian-dev` | dev Debian container | stopped in preflight: no safety net; event `safety_net_failed` | real |
| Add the Docker host `it19-dind` (127.0.0.1:2223); changed host key confirmed; discover; collect | dev Docker-in-Docker | 5 containers; 2 with a newer image in the registry | real |
| `demo-web` (nginx, its tag moved on): dry run, then real update | dev Docker-in-Docker, Docker Hub | succeeded; new image; environment, labels and restart policy kept; old container removed | real |
| `demo-broken`: a container whose configuration only starts on BusyBox 1.36, tagged `busybox:1.37` with the 1.37 image in the registry; real update | dev Docker-in-Docker, Docker Hub | the new container exits with code 3; after 4 checks the job restores the original container; status "rolled back; healthy again"; same image id and identical configuration as before; the 1.37 digest is held back | real |
| Same again after the fixes, including "Offer again" on the held digest first | dev Docker-in-Docker | the hold was released, the update tried again, rolled back again and held again; the log now names the exit code and the container's last output, the health step reads as failed, the check after the restore is logged | real |
| Compose project `it19` (services `web` and `broken`, the same two cases) through compose: dry run, real update of `web`, real update of `broken` | dev Docker-in-Docker, Docker Hub | `web` updated through `docker compose pull` and `up -d --no-deps`; `broken` restored through compose on the recorded image (tag pointed back, `--pull never`), identical configuration, digest held | real |
| Container update of a container that does not exist | dev Docker-in-Docker | stopped in preflight, event `preflight_failed` | real |
| Planner in approve mode: a temporary ring in approve mode with an open window, the fake `docker01` in it | planner and notifier, fake target | the planner created a job waiting for approval within 5 minutes; event `approval_needed`; the job was cancelled and the ring removed afterwards | real planner, fake target |
| Log analysis module: switch on, set the endpoint and model, test the backend, run three demo machines | the owner's LAN Ollama (`qwen2.5:14b`), fake demo logs | backend test answered in 7.2 s; docker01: 2 high findings (disk I/O errors, pending sectors); pve: 1 medium, 1 low; dc01: 1 medium, 1 low | real model, fake logs |

### Mail, each type once, read in mailpit

| Mail | How it was triggered | Result | Real or fake trigger |
| --- | --- | --- | --- |
| Test mail | Settings, Mail, Send test (API) | delivered, readable | real |
| Update rolled back | the real `demo-broken` and `it19-broken-1` rollbacks | delivered, with the job link and the volume warning | real |
| Job stopped: no safety net | the real job on unlinked `debian-dev` | delivered, says how to fix it | real |
| Job stopped in preflight (optional failure mail, switched on for one job and back) | the real job for a missing container | delivered | real |
| Waiting for approval | the planner, see above | delivered, with the job link | real planner, fake target |
| Deadline missed | the notifier, fake `docker01` and `nginx-proxy` past their deadlines | delivered | fake target |
| Unreachable for more than 4 hours | the notifier, after the recreated dev containers changed their host keys | delivered, but it was a false alarm: see defect 8 | real |
| Job stopped: domain controller rule | event inserted into the dev database with the text the engine writes; the rule itself needs two domain controllers and is covered by the fake test `more than one DC in the domain` | delivered | inserted event |
| Log analysis: high finding (module, mailed at once) | event inserted with the text of the real qwen2.5:14b finding; the model rated every new finding medium or low, and the module mails only a new, reopened or grown high finding | delivered; the link pointed to Targets: see defect 11 | inserted event |
| Weekly summary | the scheduled slot, and Settings, Send now (API) | delivered twice; needs attention, rolled back, failed or stopped, patched, findings with a fix, no ring | real |
| Job failed (optional) | not triggered for real: no real job failed outside the rollback chain | same template as the optional preflight mail | fake test only |

### Defects found and fixed

Each fix has a test that fails without it.

1. **The live job log froze on large upgrades.** The detached run was polled as the
   last 30 KB of output, counted in lines; once the output passed 30 KB the line
   count stopped growing and nothing more was logged until the end. A month of
   updates on a real VM produces more than that. Now the output is read by byte
   offset, every line once, in order, and the offset survives a restart (D-121).
   Test: `providers/linux-detached.test.ts`.
2. **"N upgraded" fell out of the window.** apt prints its count near the start, so on
   a large upgrade the step summary became "done" and the log said "Nothing was
   installed". The summary lines are now taken from the whole output (D-121). Test:
   `linuxApply reads "N upgraded" from the whole output`.
3. **dpkg progress smeared into one long line** ("(Reading database ... 5%(Reading
   database ... 10%..."). Carriage-return progress is reduced to what it finally
   showed (D-121). Test: `dpkg progress written with carriage returns`.
4. **The health check that found the problem read as "succeeded".** It finished
   "done" so that the chain could go on to the rollback, so the job page showed a
   green tick on the step that failed. A step can now finish as failed and still let
   the chain continue; its error names every failed check (D-122). Tests: assertions
   in `jobs.test.ts` and `container.test.ts`.
5. **The container's "Health check after restore" logged nothing.** It now logs every
   check like the first health check (D-122). Test: `container.test.ts`.
6. **"Running: exited" said too little.** The line now names the exit code and
   Docker's error, and the log carries the container's last output (D-123). Test:
   `providers/docker-update.test.ts`.
7. **An older backup could pass for the safety net** (found by reading the Proxmox
   code next to the API's behaviour, not by a run: there is no Proxmox here). After
   vzdump ended OK, the newest backup of the guest on the storage was taken as proof,
   without checking that this task made it. If the new archive was not listed, an
   older one counted, and a rollback would restore it. Now only a backup created
   after the task started (by the node's clock, read from the task id) counts
   (D-124). Test: `providers/proxmox-ops.test.ts`, against a stub of the API.
8. **"Unreachable for more than 4 hours" counted the app's own downtime.** After four
   days with the dev app stopped, the first failed collection mailed at once. The
   outage now starts at the first failed attempt after a success (new column
   `target_states.failing_since`, migration 0011) (D-125). Test: `time the app itself
   was down does not count`.
9. **"... treat this as an attack.." in the unreachable mail**: a doubled full stop
   after an error that ends with one. Test: same test.
10. **A held-back container in the weekly mail** repeated its name and printed the
    full 64-character digest. Now "demo-broken on it19-dind: image a7dbc319b143".
    Test: `a held-back version reads as ...`.
11. **A module's mail linked to Targets.** It now links to the module's page. Test:
    `a module's event links to the module's page`.
12. **"Preflight failed: Preflight failed: ..."** in job logs and summaries. The step
    is named once. Test: assertion in `the app never updates its own containers`.

### Still verified only against fakes or stubs

Honestly, after this session:

- **Proxmox, all of it.** Snapshot create, check, rollback and delete; the snapshot
  capability check; backup to PBS or other storage and its verification; restore;
  starting and stopping guests; task logs and API tracing; the privilege check of
  the connection test. Only fakes and API stubs. The Linux job above took a fake
  snapshot; its apply and health check were real.
- **Windows, all of it.** The helper install, Windows Update through the helper,
  reboot and resume, health checks, PowerShell error text, the KB allowlist for
  holds. The scripts parse cleanly; none has run on a Windows Server.
- **A real Linux rollback.** No real snapshot was rolled back, so "the machine is back
  to its earlier state" has only been shown by the fake hypervisor.
- **Linux with systemd.** The dev container has no systemd: the `systemd-run` path,
  the journal as job output, the "services that ran before still run" check, a real
  reboot and the wait for the target to come back were not exercised for real. Only
  the `setsid` path ran.
- **dnf** (Fedora, RHEL family): unit tests only.
- **Planner jobs on real targets.** Real targets ran manual jobs; the planner ran
  against a fake target.
- **Log analysis**: the Anthropic and OpenAI-compatible backends (fake server only),
  journald on a VM, Windows event logs and Proxmox task failures from a real node.
  The model is real; the logs it read were the demo templates.
- **Mail through a public provider**: only mailpit.
- **The domain-controller rule and the module's high-finding mail**: their mails went
  through the real SMTP path, but their triggers ran only in fake tests.
- **Item 10** (Proxmox host patching) is on hold and not built. **Item 16** (scheduled
  jobs) was built in session 3 on the branch `item-16`: see its sections at the top. Its
  Linux scripts and package installs ran for real against the dev Debian container (with
  a fake snapshot); its snapshots and rollbacks, Windows scripts, zip and winget installs
  have run only against fakes; the helper's own checksum, extraction and winget lookup
  ran on the workstation without elevation.
