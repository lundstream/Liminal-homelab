# Plan

The numbered work items, with status. The source of truth for scope is
**docs/brief.md** (the original build brief), **docs/brief-amendment.md** (the
current amendment, which replaced an earlier one: items 14 to 17, a permanent
Windows job runner in item 7, a general job engine in items 6 and 7, zones and
executors) and **docs/brief-continuation-1.md** (item 18, the current order, and
items 16 and 10 on hold until the owner has tested the Windows helper and the
Proxmox snapshot, backup and restore calls on real machines) and
**docs/brief-continuation-2.md** (items 19 to 23: real verification, preflight and
the first real test, the live job view, history on the overview, and the competition
material; the owner runs the first real test himself) and
**docs/brief-continuation-3.md** (item 16 built now, in five parts 16.1 to 16.5, on the
branch `item-16`; main stays the demo candidate; item 10 stays on hold) and
**docs/brief-continuation-4.md** (items 24 to 28: the first real test, scenarios A to E, run
on a lab hypervisor the owner lent, still on `item-16`; main unchanged until the owner
merges; docs/lab.md describes the lab) and **docs/brief-continuation-5.md** (items 29 to 34: the
website's promises on real machines, the licence and going public, the product's identity, the
vulnerability watch and language-model report modules, closing; work on the branch `next`, merged
into main only through the release gate, D-178). Each item leaves the
app runnable and ends with a commit and push. Item numbers are stable; the table
is in execution order. Status values: **done**, **in progress**, **not started**,
**on hold**. "Deferred" lists anything consciously left for later.

| Order | # | Item | Status |
| --- | --- | --- | --- |
| 1 | 1 | Skeleton and continuity files | done |
| 2 | 2 | Provider contract, credentials store, connection test | done |
| 3 | 3 | Inventory | done |
| 4 | 14 | Working name: one brand source, rebrand doc | done |
| 5 | 17 | Zones, executors and the trust model | done |
| 6 | 4 | State collection | done |
| 7 | 5 | Vulnerability findings | done |
| 8 | 6 | Rings and policy (general job engine groundwork) | done |
| 9 | 7 | Job engine and patching of Linux and Windows guests (Windows job runner) | done |
| 10 | 8 | Container updates | done |
| 11 | 18 | Small additions: default container ring, holds after rollback, first-run guidance, diagnostics | done |
| 12 | 9 | Notifications and the weekly report | done |
| 13 | 11 | UI | done |
| 14 | 12 | Hardening and docs (with the "first real test" guide) | done |
| 15 | 15 | Module boundary (/api/v1, manifests; log analysis is the first module) | done |
| 16 | 13 | Daily log collection and AI analysis (first module) | done |
| 17 | 19 | Real verification with what is available locally | done |
| 18 | 20 | Preflight and the first real test | done |
| 19 | 21 | The job view shows the run live | done |
| 20 | 22 | The overview shows history and the log analysis | done |
| 21 | 23 | Competition material (docs/competition, Swedish) | done |
| 22 | 16 | Scheduled jobs: scripts and software installation (branch item-16) | done; merged into main after the release gate (d13a733) |
| 23 | 24 | The lab host: check it, build the lab (brief continuation 4) | done |
| 24 | 25 | Scenarios A and B on the lab | done |
| 25 | 26 | Scenario D on the lab | done |
| 26 | 27 | Scenarios C and E on Windows | done |
| 27 | 28 | Make the results count | done |
| 28 | 29 | The website's promises on real machines (brief continuation 5) | done |
| 29 | 30 | Licence, and getting ready to be public | done |
| 30 | 31 | The app takes on the product's identity | done |
| 31 | 32 | Module: vulnerability watch | done |
| 32 | 33 | Module: reports written with a language model | done |
| 33 | 34 | Close the session | done |
| 34 | 35 | Token accounting made complete (brief continuation 6) | done |
| 35 | 36 | The screenshots the website and the entry still lack | done |
| 36 | 37 | A status page that says why, and a wall view | done |
| 37 | 38 | Liminal's own state, shown openly | done |
| 38 | 39 | Backup status from Proxmox Backup Server, read only | done |
| 39 | 40 | External service status (module) | done |
| 40 | 41 | A page of admin portals | done |
| 41 | 42 | Notifications beyond mail: ntfy and Discord | done |
| 42 | 43 | Close: review, gate, merge, docs, lab left ready | done |
| 43 | 44 | A demo anyone can start with one command (brief continuation 7) | done |
| 44 | 45 | The repository as a stranger meets it: README.md and README.sv.md | done |
| 45 | 46 | The install guide, tried as a stranger on a fresh lab guest | done |
| 46 | 47 | Which known vulnerabilities are waiting on my machines | done |
| 47 | 48 | Turn "only against fakes" into "real", where the lab allows it | done |
| 48 | 49 | What is installed where: a read-only software inventory | done |
| 49 | 50 | Certificates that are about to expire | done |
| 50 | 51 | Close: review, gate, merge, docs, tokens, lab left ready, final report | done |
| 51 | 52 | The recording of scenario B, made for the owner; stills for the entry (brief continuation 8) | done (the plan's still follows item 54) |
| 52 | 53 | The app, understandable at first sight: navigation, a page per machine, search, empty states, speed | done |
| 53 | 54 | The plan, shown in time: the next 14 days, and last night | done |
| 54 | 55 | Signing in: a second factor, sessions, a sign-in log, a delay after failures | done |
| 55 | 56 | Liminal updates itself with the safety net it gives others | done |
| 56 | 57 | The demo, safe enough to put on the internet (prepared, deployed nowhere) | done (attacked again by the reviewer of item 58) |
| 57 | 58 | Close: review, gate, merge, docs, tokens, lab left ready, final report | done (main ba358ff, D-219) |
| 58 | 59 | Three reported defects, each proven before it is fixed (brief continuation 9) | done (all three true; D-220 to D-222) |
| 59 | 60 | The interface: health apart from the last job, short reasons, night contrast, wider updates dialog, the plan, certificates | done (D-223) |
| 60 | 61 | What the texts say: what is held back after a rollback, what a container rollback restores, the entry text, the reviews | done (D-224) |
| 61 | 62 | Close: review, gate, merge, stills, docs, tokens, lab left ready, final report | done (main b88e523, D-225) |
| 62 | 63 | Jobs, the safety net and the window: seven reported defects, each proven before it is fixed (brief continuation 10) | done (all seven true; D-226) |
| 63 | 64 | Restoring and updating the app itself: four reported defects | done (all four true; D-227) |
| 64 | 65 | Sign-in, secrets and the demo: five reported defects | done (all five true; D-228) |
| 65 | 66 | Limitations written down, not fixed: docs/known-limitations.md, and the promises made true | done (all four true; D-229) |
| 66 | 67 | Close: review, gate with two more real runs, merge, gitleaks, docs, tokens, lab left ready, final report | done (main f2fd8ea, D-230) |
| – | 10 | Proxmox host patching | on hold, waiting for real-machine test |

## 1. Skeleton and continuity files: done

- npm workspaces `server` (Fastify + TS) and `web` (React 18 + Vite + TS).
- Postgres via Drizzle, migrations in `server/drizzle`, applied at app start.
- Login: first-run setup with a setup token, scrypt password hash, session cookie,
  logout, password change. Audit log with user ids.
- Empty UI shell with navigation, light/dark/system theme.
- Dockerfile (UI + API + pinned, checksum-verified Trivy), production
  `docker-compose.yml`, dev `docker-compose.dev.yml` (Postgres only).
- Admin CLI: `reset-password`, `setup-token`.
- Tests: auth flow, secret box.
- Deferred: login rate limiting (item 12), install/update scripts (item 12 with the README;
  the compose file and Dockerfile already target them).

## 2. Provider contract, credentials store, connection test: done

- Provider contract (`server/src/providers/types.ts`) with real Linux, Windows,
  Docker and Proxmox providers (connection tests implemented) and a fake provider
  backed by `FakeWorld`.
- Transports: SSH (ssh2, pinned host keys), Proxmox API (token, pinned TLS
  fingerprint on our own socket), Docker Engine API over SSH (socket forward or
  dial-stdio), PowerShell over SSH (stdin bootstrap).
- Credentials: SSH keys (generated in Liminal or pasted and validated), Proxmox API
  tokens. Sealed at rest, never returned to the UI. Deleting one in use is refused.
- Targets: add/edit/delete, connection test with step-by-step checks, a clear
  message and hint per failure stage (dns, tcp, timeout, hostkey, tls, auth,
  permission), status recorded on the target.
- Trusted identities (TOFU confirmed by the owner, audited).
- UI: Targets page with Targets, Credentials and Trusted identities tabs; the test
  dialog shows the trust prompt and each check.
- `docs/least-privilege.md`: the Proxmox role and token, and every other credential.
- Tests: API tests with fakes (trust flow, unreachable, bad auth, kind checks,
  credential in use), SSH error mapping, key generation, log sanitising, and an
  integration test against a real sshd container (`LIMINAL_IT_SSH=1`).
- Deferred: provider methods other than `testConnection` (items 3 to 13).
- Verified in the browser against the dev sshd container: generate key, add target,
  confirm host key, connected with OS, apt and sudo detected.

## 3. Inventory: done

- Proxmox discovery through `/cluster/resources`: nodes (with cluster info and
  IP), VMs and LXC with status, template flag, tags, OS type, onboot, guest agent,
  and IP addresses (guest agent, LXC interfaces, static config).
- Docker discovery: every container with image name, tag, digest (from the
  image's RepoDigests), image age, compose project/service/working dir, and the
  `homelab.liminal.self` label that marks Liminal's own containers.
- Guest matching (IP, then host name, never on a tie) with manual override in the
  target form. One tree: Proxmox target > node > guest > targets > containers;
  unmatched targets listed separately with the reason.
- New items flagged until acknowledged; vanished items flagged, removable only by
  the owner; returning items noticed; a failed discovery changes nothing.
- Scheduler with persisted run times; rediscovery every 60 minutes (setting
  `inventory.intervalMinutes`), plus "Discover now".
- Overview page shows the inventory tree.
- Tests: matching rules, image references, discovery/tree/new/vanished/returned
  with the fake world, scheduler due logic, HTTP-over-stream, and integration
  tests against the dev Docker-in-Docker host.
- Found and fixed a serious bug in the HTTP-over-stream helper (D-030).
- Deferred to item 6: rings (a new item cannot be patched without one).

## Unfinished items, in execution order

Short scope summaries so this plan reads on its own. The full text is in
docs/brief.md, docs/brief-amendment.md and docs/brief-continuation-1.md; where they
differ, the later document wins.

### 17. Zones, executors and the trust model: done
- `zones` table; migration creates `Default` and moves existing targets and
  credentials into it (verified on the dev database). Zone: name, description,
  tier label, executor id.
- No-crossing rule enforced in `credentialForUse`, the only function that returns
  secrets, on every use; blocked uses are audited; crossed bindings are refused
  when saving a target (D-039).
- Executor interface (`executors/types.ts`), core executor, registry by zone.
  `AppContext` has no provider handle; services call `ctx.executors.forZone()`.
  Recording executor and import-boundary tests prove nothing bypasses it (D-040).
- Credentials record `secretHolder`; key generation goes through the executor;
  `secret` is nullable for executor-held keys (D-041).
- Per-target keys are the default when adding a target, with an "install the key"
  step before the first test.
- Move target / move credential between zones: audited, breaks bindings, needs a
  new test (D-042). Zone and executor recorded in the audit log (D-046).
- UI: zones invisible with one zone; Settings > Segmentation creates the second;
  then zone columns, selects and Move appear on targets and credentials. Settings
  also got the account section (password change).
- `docs/trust-model.md`: principles, zones, executors, what the core holds,
  compromise analysis, network layout, multi-VLAN warning, relay placement.
- Fixed: Drizzle subquery qualification bug (D-045) that zeroed "Used by" counts.
- Deferred to item 7: splitting jobs per zone and recording zone and executor on
  every job step (the engine does not exist yet); to items 6 and 7: zone selection
  on rings and job history.

### 14. Working name: done
- `brand.json` (name, short name, vendor "PostLiminal Systems", URL) feeds
  `server/src/brand.ts`, `web/src/brand.ts`, the page title in `web/index.html`
  (Vite plugin) and `deploy/lib/brand.sh` for script output.
- Every existing visible string moved to the brand modules (log banner, hints and
  errors, UI header, login and setup, page title, inventory badge).
- `server/src/brand.test.ts` fails on a literal name in user-facing source outside
  the brand modules (verified to catch a planted literal).
- `docs/rebrand.md`: the steps and the list of internal identifiers that stay
  (D-037). Logo removed: header is plain text, favicon is a neutral check mark.
- Later items must keep using `BRAND` for emails, recovery text, install script
  and CLI output.

### 4. State collection: done
- Linux (apt, dnf): pending updates from a simulated dist-upgrade with security
  origin, reboot required (flag file, dnf, newer kernel), OS, end-of-life.
- Windows: Windows Update Agent search (KB, severity, CVEs), reboot pending,
  last successful install, build, uptime, Windows Server end-of-life.
- Docker: running digest versus the registry digest via the daemon, image age;
  Liminal's own containers never listed as updates.
- Proxmox node: packages, running versus newest kernel, PVE version, root
  filesystem (ZFS or not), offered major upgrade (reported only), removals.
- `target_states` (last good state kept on failure) and `pending_updates` with
  first-seen dates (D-052); scheduler task every 60 minutes; refresh and registry
  checks throttled to 6 hours (D-048); "Collect now" in the updates dialog.
- UI: update counts, security counts, reboot, end-of-life and "newer image"
  badges in the tree; a dialog lists pending updates with first-seen dates.
- Tests: parsers with fixture output (apt, dnf, Proxmox, Windows, EOL, version
  order), the state service with fakes (first seen, resolution, new version, failed
  collection, refresh throttling), and integration tests against the real Debian
  container (real apt-get update) and the real Docker host (real Docker Hub digest).
- Deferred: per-node state for multi-node clusters (item 10).

### 5. Vulnerability findings: done
- Scanner interface with Trivy as the implementation (`server/src/scanner/`);
  pinned 0.76.2, checksum verified at image build, version checked before every
  scan run (D-054).
- Container images scanned by digest from the registry, once per digest per 24 h,
  mapped to every container running the image (D-055); scan task every 6 hours and
  "Scan images now".
- Host findings from pending security updates (apt, dnf advisories, Windows Update
  with CVE ids), synced after every state collection (D-056).
- `findings` table: target, subject (container), CVE or advisory id, package,
  installed and fixed version, severity (one scale, D-057), fix available, first
  seen, resolved; never deleted.
- Acknowledge (no fix only, reason required, optional review date, user id) and
  reopen; review dates bring findings back as due for review (D-058).
- Findings page: counts by severity, with fix, waiting upstream, acknowledged,
  due for review; tabs Open / Acknowledged / Resolved; grouped per target or
  container.
- Tests: Trivy report parsing, host findings, per-digest scan cache, version
  mismatch refusal, acknowledgement rules and review dates, resolution; real Trivy
  integration test (`LIMINAL_IT_TRIVY=1`, scans nginx:1.27-alpine: 219 findings).
- Deferred: unfixed CVEs on hosts (scanning installed packages), private registry
  credentials for scans.

### 6. Rings and policy: done
- `rings` table (delay, deadline, mode, maintenance window, sort order, optional
  zone); default rings seeded once (D-059).
- Membership: targets and containers each get a ring; containers never inherit
  (D-062); Docker hosts take none; exclusion with a required reason (D-064).
- Pure policy function (`server/src/policy/policy.ts`): windows (weekly, daily,
  across midnight), delay and deadline from first-seen dates (D-060), statuses
  no ring / excluded / up to date / waiting / due / overdue, approval flag (D-061).
- `/api/policy` evaluates every target and container; Rings page shows the rings,
  an edit form, and the membership table with ring select, status, pending count,
  next window, deadline and exclude/include.
- Tests: windows, delays, deadlines, statuses and defaults (pure); seeding,
  membership, container ring clearing "new", Docker host refused, exclusion
  reason, approve/automatic switch, validation, zone-limited rings (service).
- Hand-off to item 7: the job engine creates jobs for "due" subjects inside their
  window (approval first when the ring says so) and treats patching as one job type.

### 7. Job engine and patching of Linux and Windows guests: done
- General engine (`server/src/jobs/engine.ts`): job types declare steps; jobs,
  steps and logs persisted; lease-based claiming; resume at the current step after
  a restart; waits without holding a lease; zone and executor per step; one job per
  target (so selections split per zone); one job per Proxmox node at a time
  (D-066 to D-068). Events table for the notifier (D-079).
- Patch job type (`jobs/patch.ts`): preflight (reachable, disk, package lock,
  safety-net possibility, node free, PBS and DC rules, plan) > safety net
  (snapshot, else verified backup, else stop) > apply > reboot when required and
  wait > health check (defaults plus owner checks, retried) > rollback on failure
  (snapshot rollback or backup restore, start) > re-check > cleanup (retention,
  events, state refresh) (D-069 to D-071, D-078).
- Linux: detached `apt-get dist-upgrade` / `dnf upgrade` via systemd-run or setsid,
  resumable, exit code in a file (D-076). Verified for real against the dev Debian
  container (1 package upgraded; resume reads the finished result).
- Windows: the permanent helper (`deploy/windows/helper/`: runner, install,
  uninstall, VERSION), installed by the app over SSH after the owner sees it;
  connection test reports its version; Windows Update through the WUA API as SYSTEM;
  text and JSON-lines logs; resume after reboot (D-077). The scripts parse cleanly;
  not run on a real Windows Server yet (none in the dev environment).
- Proxmox guest operations through the API (`providers/proxmox-ops.ts`).
- Planner (`jobs/planner.ts`): due policy > jobs inside the window, dry run first,
  approval mode, no automatic retry of a rolled-back version; snapshot cleanup task
  (D-072 to D-075).
- UI: Jobs list, job page (plan, steps, live log, approve, cancel); target actions
  Patch (dry run, now, next window), Checks (health checks), Helper (Windows).
- `docs/setup-windows.md`: OpenSSH, keys, the helper.
- Tests (fakes): success with reboot, health failure and rollback, no safety net,
  backup fallback and restore, PBS rule, multi-DC rule, unlinked target, dry run
  first and window, approval, resume after restart (new runner, expired lease),
  one job per node, window closed, snapshot cleanup.
- Deferred: real-Windows verification of the helper; showing the failed-job "roll
  back by hand" action for the multi-DC case (the snapshot is kept 7 days and
  named in the event).

### 8. Container updates: done
- `container_update` job type (`jobs/container.ts`), one job per container, one
  batch per host, containers on a host one at a time (D-080).
- Real implementation (`providers/docker-update.ts`): preflight (container exists,
  not self, newer digest, compose files readable, free space), record config and
  image, pull, keep the old container, recreate with identical configuration
  minus old image defaults, start; health = running, not restarting, Docker
  healthcheck, owner's TCP/HTTP checks; restore = the kept container, or recreate
  from the recorded config and image (D-081, D-082). Compose through the project
  (D-083). Verified for real against the dev Docker host (canary container).
- Planner: due containers in an open window, dry run first per host, approve mode,
  no retry of a rolled-back digest; optional host VM snapshot on the first job of a
  batch (D-084, D-085).
- UI: "Update…" on containers with a newer image (dry run or update now), volume
  warning in the dialog and the plan, the per-host snapshot option in the Docker
  target form.
- Tests (fakes): success, broken image rolled back and not retried, own container
  refused, host snapshot recorded, batch planning; real integration test.
- Deferred: the app's own update procedure is documented in item 12.

### 18. Small additions to work already done: done
- a. Default ring for new containers: Docker host setting "New containers on this
  host join", off by default, validated (exists, same zone); applied at discovery
  to containers seen for the first time, never to the app's own (D-086). The
  overview always shows how many targets and containers have no ring, with a link
  to Rings (`GET /api/onboarding` → `noRing`).
- b. Holds after rollback: `pending_updates.held_at` / `held_by_job_id`; only the
  exact version or digest is held, newer ones are offered; policy status
  `held back`; apt pin file, dnf excludes, Windows KB allowlist (with a guard
  against the helper's "empty list = everything"); "Offer again" releases a hold
  (audited) (D-087). Replaces the planner's old "do not retry after a rollback".
- c. First-run guidance: five computed steps (connects, Proxmox node, guests
  linked, rings, dry run), a "Next steps" card on the overview until done, and the
  next step with a button after a successful connection test (D-088).
- d. Diagnostics: the Windows helper install is now a job (check, install,
  verify) (D-089); labelled PowerShell errors with command form, exit code, stderr
  and stdout (D-090); Proxmox API calls traced into the job log, failed calls and
  tasks with call, status, response or task log, failed backups with the vzdump log
  (D-091); secrets redacted on write and on export; "Copy log as text" and
  "Download" on every job page (`GET /api/jobs/:id/log.txt`) (D-092).
- Tests: holds (package, newer version, container digest, release, hold
  commands, Windows empty selection), default container ring, onboarding steps and
  no-ring counts, helper job success and failure, text export, redaction,
  PowerShell and Proxmox error text. Real: the apt hold file on the dev Debian 13
  container (`LIMINAL_IT_SSH=1`, `providers/linux-holds.it.test.ts`); the copy
  button in headless Edge (Clipboard API and the textarea fallback).
- Only tested against fakes or stubs: dnf excludes, the Windows KB allowlist in the
  real helper, the PowerShell error text from a real Windows host, and Proxmox
  tracing and error text from a real node.

### 16. Scheduled jobs: scripts and software installation: done on the branch item-16
The owner lifted the hold (docs/brief-continuation-3.md): built on the branch `item-16`,
everything verified only against fakes labelled so, the Windows helper behind one narrow
interface. Parts, each its own commit:

- **16.1 Scheduler in the core: done.** `schedules` and `schedule_runs` (migration 0012),
  `jobs.schedule_id` and `schedule_run_id`; kinds of work through a registry
  (`jobs/work.ts`, D-139); timing in the installation's time zone with explicit daylight
  saving rules (`policy/timing.ts`, D-140): run now only, once, daily, weekly, monthly, cron,
  next maintenance window; machines by name, ring, tag (own and Proxmox), zone or OS type,
  shown before saving and confirmed by saving, resolved again at every run, a later
  machine waits for approval (D-141); dry run first per schedule, pin and machine (D-142);
  no snapshot path means approval, one job per machine (now also enforced by the runner),
  no overlap (D-143); missed runs skipped and reported or run once, never a backlog
  (D-144). Schedules page: list, form with the machine preview and next runs, detail with
  run now, pause, resume, edit, delete and history linking to the jobs. Tags on Linux and
  Windows targets. Tests (fake clock): every kind, both daylight saving transitions in two
  zones, missed runs, run once when back, late tick, no overlap, busy machine, the runner
  guard, resolution, the confirmed list, the approval rule, no snapshot path, window
  schedules, sealed secrets, pause and resume, history, a vanished item.
- **16.2 Script library and script jobs: done.** `scripts` and `script_versions` (migration
  0013), versions that never change, parameters with defaults, secret ones sealed (D-145,
  D-146); the action chain shared with installs (`jobs/action.ts`: preflight with the exact
  plan, safety net, run, health, rollback, check, cleanup); "script" as a kind of work;
  provider and executor `inspectAction` / `runAction`; Linux scripts detached as root with
  parameters from a root-only file and a time limit (`providers/linux-action.ts`), the job
  folder root-only and removed afterwards; Windows only through the helper interface
  (`providers/windows-helper.ts`, D-147) and helper 1.1.0 (runner.ps1: scripts with
  parameters from a file, live output, process-tree time limit, no rerun after a restart;
  zip, winget and detect for 16.4). Secret values replaced in logs, errors, summaries,
  events, mail and the text export; the job API shows names only. Script library tab on
  the Schedules page; the job page tells script runs and rollbacks in their own words, with
  the plan (script text, parameters, command) and a link to the schedule.
  Verified for real through the API (`node scripts/verify-dev.mjs scripts`) on the dev
  Debian target: success with a secret parameter (shown as [secret], found nowhere else),
  a wrong exit code (rolled back, fake snapshot), a timeout (stopped after 15 s, rolled
  back); `LIMINAL_IT_SSH=1` `linux-action.it`. Windows scripts: fakes only.
- **16.3 Software installation as the second module, Linux first: done.** The module
  `server/src/modules/software` (manifest, permissions `targets.act` and `files.store`,
  listed in builtin.ts, off by default, imports only the module API; boundary test passes)
  with packages and immutable versions in its own records, routes, and the page
  "Software" (one short form, then "Install on…" / "Remove from…" open the schedule form
  with the package chosen). Module API extensions (D-148): `api.actionSource` (a kind of
  work and a job type on the core's chain) and `api.files` with the core's upload route,
  size limit before storing (setting `files.maxUploadMb`, migration 0014 `stored_files`),
  SHA-256 checked on every read. Linux (D-149): by name through apt or dnf with
  detection from the package database, or by a library script with a detection rule;
  "already installed" and "not installed" end the job without a snapshot and say so; a
  failure names apt's own "E:" line (a defect found in the real run, fixed for patching
  too). Verified for real through the API (`node scripts/verify-dev.mjs software`) on the
  dev Debian target: `tree` installed (3 s), the second run "Already installed: tree
  2.2.1-1 is installed; nothing to do", removed, removed again "nothing to remove", and an
  install of a package that does not exist rolled back (fake snapshot). Tests: 7 module
  tests on the fake homelab, 4 unit tests of the Linux pieces, module permissions.
- **16.4 Windows installation, zip and winget: done (verified against fakes, and the
  helper's own functions on the workstation).** Zip packages: upload through the core's
  route (size limit before storing, SHA-256), install and optional uninstall commands,
  detection by file, registry value or command, expected exit codes; SFTP into the helper's
  inbox, checksum and zip-slip check by the runner, extraction to a temp folder, command as
  SYSTEM, cleanup also on failure. winget: id and optional version, machine scope,
  winget.exe from the App Installer package folder. The job preflight refuses winget when
  it is missing or Windows is older than build 17763; the owner's preflight shows it as a
  warning line (D-150); an older helper is named with the version needed. Helper 1.1.1.
  The Software page's form does all four sources. Tests: 8 Windows tests on the fake
  homelab (upload and the size limit with nothing stored, a non-zip refused, install,
  nothing to do, removal, a failing installer rolled back, a stored zip changed on disk
  never sent, winget, winget missing, an old Windows, an older helper, the helper's job
  files). Workstation, read only, without elevation (`deploy/dev/helper-check.ps1`, Windows
  PowerShell 5.1 and 7): checksum, extraction, zip slip, non-zip, winget lookup.
- **16.5 Fit and finish: done.** The overview's verdict has a line per schedule that needs
  the owner (failed in its last run, waiting for approval with the reasons, missed, cannot
  run), linked to the job or the schedule, and the general lines no longer repeat them;
  the activity strip has ▶ "script ran" and ⇩ "installed or removed", and failed scripts
  and installs as ✕ and ↺ with their names (D-151). The "not in this version" line for
  scheduled jobs became "Built, not yet tried on a real machine" with what ran for real
  and what only against fakes (also on the Jobs page and in Settings). Browser check in
  headless Edge (`scripts/shoot.mjs` with new shots, `scripts/check-software-ui.mjs`):
  every new page and dialog in light and dark at 1360 px and at 390 px, no horizontal page
  scroll, no console errors after one fix (the schedule form's early preview); adding a
  winget package took 1.3 s, opening the schedule form with its machines 0.6 s, a zip
  package with a real upload 1.5 s. `scripts/verify-dev.mjs` repeats the real checks of
  16.2 (`scripts`) and 16.3 (`software`). docs/first-real-test.md scenarios D and E
  (D-152). docs/competition/process.md and verktyg.md tell session 3 in Swedish.
  Tests: the verdict and activity for schedules (3).

Item 16 is complete on the branch `item-16`. It stays there until the owner has run
scenarios A, B and C (and D and E for item 16 itself) and merges it.

### 24 to 28. The first real test on a lent lab host (brief continuation 4)
The owner lent one Proxmox VE node (`ssh liminal-lab`, root) so that scenarios A to E of
docs/first-real-test.md run for real without him; the limits are in CLAUDE.md, what was found
and made in docs/lab.md. All on the branch `item-16`; main does not change. Every owner
action is a click in headless Edge (`scripts/lab.mjs`); the app uses only the guide's
privileges. Every defect gets a fix, a test, a rerun from a clean snapshot, and a note
whether main has it.

- **24. Check the host, build the lab: done.** `pve-p1`, Proxmox VE 9.2.26, not in a cluster,
  no guests, `local` (directory) and `local-lvm` (LVM-thin, snapshots); the Proxmox Backup
  Server on the host and its USB disk protected and untouched (docs/lab.md, section 1). The
  user, role and token exactly as the guide says for Proxmox VE 9. `lab-app` (9001): current
  Debian 13 at the README's size, the app from `item-16` with `deploy/install.sh` (passed:
  first install on a real VM with systemd, backup timer active), code moved by git bundle into
  a local bare repository (`origin`), then updated with `git pull` and `deploy/update.sh`
  (passed). `lab-linux` (9002): Debian 13.0 image of 2025-08-14, 125 upgrades pending (kernel,
  libc6, openssh among them), guest agent. Mail to a lab catcher (mailpit) on lab-app; the test
  mail arrived. The Proxmox node and lab-linux added through the UI as the guide says, each
  identity compared from outside before trusting it. `before-test` on lab-linux at scenario A
  step 3. Defects found and fixed: D-153 (a node's guests appeared only at the next hourly
  discovery: now discovered right after its first good test; confirmed on the lab), D-154
  (the optional privileges warning blamed IP lookup for a missing VM.Migrate). Both on main too.
  Differences from the guide noted for item 28: the target form's button is "Add target", not
  "Save"; "Runs in Proxmox guest" is only in the Edit form; the node's guests now appear right
  after its test. `lab-win` and its `before-test` are item 27.
- **25. Scenarios A and B: done, both passed for real.** A: preflight (after D-156) ready, dry
  run (after D-158) with 126 updates, then "Installed 126 updates, rebooted; healthy": the first
  real snapshot through the token, apt through systemd-run, a real reboot and service health
  check; from outside nothing upgradable, the new kernel running. B: rolled back to `before-test`
  by hand, *Collect now* from the Overview (after D-159), the guide's marker check, then "Rolled
  back after a failed health check; healthy again": three failed checks, a real rollback to the
  job's snapshot through the token, the check passing again; from outside the Proxmox tasks by
  `liminal@pve`, the old kernel and libc back; 126 versions held, a later dry run names them; the
  mail in the lab catcher. Captures in docs/competition/screens/real (A-*, B-*, 119 frames of the
  live B page in B-frames/). Defects: D-156 (Debian's idle unattended-upgrades helper blocked
  every preflight and patch job), D-157 (1 in 256 generated SSH keys malformed; seen as a flaky
  test), D-158 (a patch job planned from a state never collected), D-159 (no *Collect now* when
  "up to date"). All four are on main too. Further guide differences for item 28: only "Free
  space on /" when /var and /boot are on it; the "Afterwards" steps of B are right as written.
- **26. Scenario D: done, passed for real.** The script through the library form, *Schedule…*
  (after D-160), the secret, *Once* eight minutes ahead, the dry run's plan with the secret
  hidden; the scheduled run on time ("hello scenario D", "token: [secret]"); v2 that exits 3,
  pinned and run now after its dry run, rolled back by a real snapshot (the file it wrote gone,
  the earlier one there), the rollback mailed. Defects: D-160 (*Schedule…* in the library opened
  nothing; branch only), D-163 (under systemd a script's output, the secret it printed included,
  stayed in the target's persistent journal; branch only, main routes only apt output there),
  D-164 (a script's last line ran into the next sentence of the mail; the patch and container
  mails on main have the same shape), D-165 (the Linux health baseline held a login session
  and an on-demand service, so a clean rollback read "still not healthy"; a patch job would have
  rolled back a good update; on main too). Found while preparing item 27: D-161 (the Windows
  guides' firewall line did nothing on Server 2025; guide only, on main too) and D-162 (a VM made
  after the last discovery stayed unlinked; on main too). Each was rerun on the lab from a clean
  snapshot. Guide differences for item 28: the parameters appear after a machine is ticked; the
  secret check must include the journal and build its pattern at run time.
- **27. Scenarios C and E on Windows: done, both passed for real.** lab-win: Windows Server 2025
  evaluation from Microsoft's page (no form), installed unattended with the VirtIO drivers and
  guest tools, OpenSSH by the guide (after D-161), 5 updates pending. C: the first real Windows
  connection, helper install (after D-166), preflight and dry run; the first patch run ended in
  the first real Windows rollback after Windows' own MRT hung and was stopped (D-172), which also
  showed D-169 and D-173; again from the clean snapshot (D-168 moved it after step 2): "Installed
  5 updates, rebooted; healthy", build 26100.33822 checked from outside. E: the zip package
  installed, nothing to do, removed; winget failed with 0xC0000135 and was rolled back (D-175),
  then with helper 1.1.3 installed, nothing to do, removed. Defects: D-161, D-162, D-166 to
  D-176 (D-171 and D-174 found on the side). Helper 1.1.3.
- **28. Make the results count: done.** docs/verification-log.md has the lab's checks per item
  and a list of what now ran for real and what still only against fakes. The UI's fakes labels
  were removed only where the lab reached (zip with a file rule, winget; D-177); PowerShell
  scripts and registry or command detection keep theirs. docs/first-real-test.md and the
  Windows guide follow the lab's corrections (D-153 to D-176). docs/competition/process.md has
  session 4 and its defects in Swedish, screens/real/README.md says what each picture shows.
  The lab is left running for the owner: lab-linux and lab-win rolled back to their
  `before-test` and checked with the final code, lab-app with a new `before-test`; scenario A
  passed once more from `before-test` with the final code, and its safety net was deleted by
  the app after a 1-hour retention, the first real run of that cleanup. How to reset a scenario
  and remove the lab: docs/lab.md sections 4 and 5.

### 29 to 34. The website's promises, going public, the identity, two modules (brief continuation 5)
Step 0: the release gate (`node scripts/lab.mjs gate <label>`, D-178) passed on `item-16`, which was
merged into main (d13a733); all work since is on `next`. Every item is exercised on lab-app from the
branch, through the API and the UI in headless Edge; screenshots in docs/competition/screens/real.

- **29. The website's promises on real machines: done.**
  The planner made and ran jobs by itself in a window (automatic), waited for approval and ran when
  approved; a Windows job that ran past its 15-minute window now says so (D-190). A verified backup
  as the safety net: the first real restore was refused by Proxmox (SDN.Use, D-180) and left the VM
  stopped with only an unmailed event (D-181); fixed, then restored for real and checked from inside.
  Docker on the lab: a good update and a broken one rolled back to the previous image and
  configuration, the digest held. LXC: a real snapshot rollback and a real patch. A failed snapshot
  deletion is in the verdict, seen on the lab from the lock to the deletion (D-183); the helper
  install timeout of D-176 found and fixed (D-184). The window overrun repeated after its fix:
  "finished 20 min after its maintenance window closed". Also found: the guide's inventory-only node
  was mailed as unreachable, and later still showed "state failed" (D-179), the plan said
  "snapshot" for a backup (D-182). The extra guests removed (D-193). The deadline that has passed,
  in real time (D-185): 21 s after it the overview said "past the patch deadline", the mail came
  after 32 s, and in the next window the planner patched lab-linux by itself (126 updates,
  checked from outside).
- **30. Licence, and getting ready to be public: done.** LICENSE (AGPL v3 from gnu.org),
  `AGPL-3.0-only` everywhere, README notice, the source link in the app (AGPL section 13),
  CONTRIBUTING.md, SECURITY.md, docs/licensing.md; the history scanned with pinned gitleaks and by
  hand (docs/going-public.md: no real secret; the low findings in the tree fixed; the 16 old
  screenshots removed); D-186. On the lab: the sign-in page with the licence line in both themes.
- **31. The app takes on the product's identity: done.** Night and morning themes, the website's
  fonts served by the app, the mark and favicon through brand.json (D-187); contrast checked by
  script (docs/design.md). On the lab every page in both themes at 1360 and 390 px: the first run
  found two pages too wide on a phone (words with no space to break at), fixed; the set of
  screenshots in both themes (`I31-*`).
- **32. Module: vulnerability watch: done.** Built and tested against recorded answers (D-188);
  on the lab the first real fetches from the NVD and CISA, all twelve weeks within three rounds
  (one NVD timeout on the way, kept from the cache as designed, D-188). Found there: the page's
  claim that the NVD rates most CVEs weeks later was wrong; it now states the rated share from
  the data (D-192). The NVD's ratings reach other modules through `findings.rate` (D-191).
  Screenshots in both themes; at the end both sources unconfirmed and the module switched off.
- **33. Module: reports written with a language model: done.** One language model for the app,
  the log module moved onto it, the report module with its rule checked in code (D-189). On the
  lab with the owner's model server: one report dropped by the rule, then kept ones; the first
  scheduled report mailed at 10:08. Found in that mail: it called the CVEs medium where the
  watch said critical (fixed, D-191); its summary listed every fact (the prompt now keeps it
  general). Afterwards the schedule set to never and the path to the model server closed.
- **34. Close the session: done.** A second reading of `next` by a separate reviewer found nine
  defects, all fixed with tests (D-194). The Swedish process.md and verktyg.md, the entry draft,
  first-real-test.md and the screenshots README have their session 5 parts. Before the gate, its
  last step was found to start the apt timers that D-178 says stay off; fixed (D-195). The lab
  tidied through the UI (no ring members, the vanished guests removed). The gate passed on `next`
  (e035be4): rolled back and healthy, checked from outside; its record is a docs-only commit,
  and `next` was merged into main with a merge commit. Then main on lab-app and a fresh
  `before-test` on all three VMs (docs/lab.md section 4).

The original scope, for reference:
Schedules: now, once at a time, daily/weekly/monthly/cron, or the next
maintenance window of the target's ring; targets by machine, ring, tag, zone or OS type;
next run and last result shown. Versioned script library (PowerShell, shell) with
parameters, expected exit codes and timeouts; schedules pin a version. Windows
installs from an uploaded zip (SHA-256, size limit, SFTP, checksum verified on the
target, install command as SYSTEM, optional detection rule and uninstall) or
winget (resolved inside the App Installer package for SYSTEM; preflight refuses
clearly if unavailable). Linux installs by package name or script. Same safety
chain as patching, on by default, switchable off per job with a warning; targets
without a snapshot path run only in approve mode unless allowed per job. Dry run
first; everything audited and shown in the job history. Software installation
later moves behind the module interface (item 15).

### 35 to 43. Tokens, screenshots, status, own state, backups, outside services, portals, more channels (brief continuation 6)
The owner is away all day; the session is the last large one before the entry closes (30 November;
no new work after the evening of 28 November), so finished and verified beats ambitious. Work on
`next` (fast-forwarded to main 54ac553), reaching main only through the gate in item 43. Every new
page checked in both themes at 1360 and 390 px; every internet fetch off by default and confirmed per
address by the owner (the vulnerability watch's pattern, D-188).

- **35. Token accounting made complete: done.** The script names subagents in full, gives
  their parent session and counts them through it; it agrees with ccusage to the token (D-196). The
  app records every language-model call with the provider's own counts (`llm_calls`, Settings,
  Language model, *Tokens used*). Earlier local calls recovered from Ollama's own server log, matched
  one to one with the app's records (`docs/competition/lokala-token.csv`). tokens.md rewritten. Real on the
  lab: three calls recorded with the same counts as Ollama's log; found that `prompt_eval_count` is the
  whole prompt (D-196).
- **36. Screenshots for the website and the entry: done.** Five shots (W-*) on the lab in the night
  theme (D-197): a first connection, a preflight all passed, the calm overview (after a real patch of
  lab-linux), a finished rollback, the planner. On postliminalsystems.com identity.png and preflight.png
  replaced (088b72d), the Action green, stack 64 redeployed, `nginx -t` ok, the images 200 and
  `no-cache`; overview.png left, because its caption describes failures and the text may not change.
- **37. Status page and wall view: done.** Every machine and container with one state and why, from
  connection tests, collection, discovery, job history and the planner; problems first; links to the
  machine (Targets?focus) and the job. /wall: full screen, night look, large type, updates itself, behind
  the sign-in. Real on the lab: being patched, stopped in Proxmox, a named check still failing after a
  rollback, a rollback after a failed check (D-198). docs/status.md.
- **38. Liminal's own state: done.** Version, commit (build argument), the containers' image ids and
  digests (recorded by update.sh, read only), a daily offline Trivy scan of its own file system by
  severity and place, stale, failed and old database said plainly; a card on the overview and Settings,
  This app. The real scan found 11 fixable high CVEs: npm left out of the image, Debian's updates taken at
  build; rescanned: none fixable (D-199).
- **39. Backup status from Proxmox Backup Server: done.** Settings, Backups (a DatastoreAudit token,
  sealed; the certificate confirmed; a preflight that fails on any right beyond Datastore.Audit); each
  guest's newest backup, age and verify state, hourly, on the inventory, as a verdict line and a Status
  reason; the client has only GET. Real against lab-pbs, a PBS built as a lab guest in 15 minutes: a real
  backup of lab-linux, verified; the rights check failing and passing for real (D-200).
- **40. External service status (module): done.** Module `outside-status`, off by default: GitHub and
  Cloudflare (documented, keyless Statuspage feeds; checked by docs and one real fetch), any Statuspage page
  the owner adds; nothing fetched before confirmation; a section on the Status page and wall (`ui.status`).
  Microsoft 365, Steam and Battle.net have no such feed: left out and said. Real on the lab, then off and
  unconfirmed (D-201).
- **41. Portals: done.** Grouped links the owner adds, edits and removes; http or https only, no
  credentials; plain links in a new tab with noopener and noreferrer; never fetched; suggestions only from
  what the app knows; on the wall only when turned on. Real on the lab (D-202).
- **42. ntfy and Discord: done.** The events mailed at once, with the mail's words, to ntfy topics and Discord
  webhooks, whether or not mail is set up; the address sealed, shown only by its origin, never in an error
  or log; retries per channel. Real only with an ntfy server inside lab-app (removed after); Discord only
  against fakes (D-203).
- **43. Close: done.** A separate reviewer found seven defects, all fixed with tests (D-204); the gate
  passed on `next` (c2e3f1c) and `next` was merged into main (a00965e); gitleaks over all branches: only
  the known harmless classes; the Swedish texts, the lab docs and the token count updated; the lab left for
  the owner with lab-pbs removed and a fresh `before-test` on all three VMs (D-205).

### 44 to 51. A demo, the README, the install as a stranger, CVEs, real runs, inventory, certificates (brief continuation 7)
The repository becomes public around 28 November and people who vote may open it and try the app, so
what a stranger sees and can try in five minutes comes first, then features; everything claimed must
have been shown to work. Work on `next` (fast-forwarded to main 076b2ba), reaching main only through the
gate in item 51. Every internet fetch follows the vulnerability watch's pattern (D-188) and uses only
official, documented, keyless sources checked by their documentation and one real fetch.

- **44. A demo anyone can start with one command: done.** `docker compose -f docker-compose.demo.yml up
  --build`, http://localhost:8080, `demo` / `demo` (docs/demo.md, D-206). The Dockerfile's stage `demo` (no
  Trivy, `LIMINAL_DEMO=1` built in), Postgres in memory; the pretend home on the test fakes; its history
  played at every start by the real job engine on a clock set back 20 days (three good patches, a container
  update, git01 rolled back and held, dc01 approved, a new approval waiting, app01 past its deadline);
  web-lab fails its check and rolls back in about 20 s when a visitor presses *Patch now*. No real provider in
  the process, a guard under every library (only the database), an allow-list of actions, env only, a real
  database refused, localhost only, a fixed label on every page. Measured: built in 22 s without cache, ready
  6 to 7 s after `up`; every page in both themes at 1360 and 390 px in headless Edge.
- **45. README.md and README.sv.md for a stranger: done.** Two sentences, a moving picture of a real
  rollback (scenario B run again through the gate on `next` with frames in the night theme: passed, 61
  frames, 1.7 MB), a real Status page, the demo command, the install in four steps, undo by kind of machine,
  real versus fakes, modules, security, licence, contributing, made by an AI model under a person's
  direction (D-207). The rest of the old README is docs/install.md. Every link followed
  (`scripts/check-links.mjs`); the demo commands followed from a fresh clone from GitHub on port 8090. Found:
  the overview named a machine once per rollback (fixed, a test), and about 150 headless browsers left by the
  test tooling, one of which a run drove by mistake (cdp.mjs fixed).
- **46. The install guide, tried as a stranger: done.** `lab-fresh` (VMID 9020, Debian 13.8), only the README
  and its guides, as root through `sudo -i`; the code from a bundle over SSH (the repository is private).
  Round 1, 4 min 25 s to a finished dry run on lab-linux: the forms' *Name*, `sudo -i` and the dry run's path
  were missing from the text (fixed, 2c651d9). Round 2 from a clean snapshot, 2 min 16 s, no correction.
  lab-fresh removed, lab-linux reset (D-208).
- **47. Known vulnerabilities waiting on my machines: done.** The vulnerability watch reads Debian's tracker
  (streamed, only the source packages pending here), Ubuntu's notices and Microsoft's update guide, each from a
  confirmed address, and tells the core which CVEs each pending update fixes and which CISA lists as known
  exploited; shown on the machine, the overview, Findings and Status; a ring's *Known exploited first* (off by
  default) lets them skip the waiting days (D-209). Real on the lab: lab-linux 95 of 126 updates fix 7987 CVEs,
  7 known exploited (the kernel and libbrotli); lab-win KB5131080 628 CVEs (1 known exploited), KB5127690 19;
  the planner made an approval job for the two known exploited fixes in a 7-day ring (cancelled). Found: a cap
  that cut the kernel's 7577 CVEs to 5000 (fixed). Left off, nothing confirmed. Ubuntu only against recorded
  answers (no Ubuntu guest yet; item 48 adds one).
- **48. Fakes made real where the lab allows: done.** On lab-win a PowerShell script on a schedule with a
  secret (the secret in no file or event on the VM) and a failing version rolled back by a snapshot; zip
  packages detected by a registry value and by a command; on lab-linux a package installed and removed. New
  guests from official cloud images: Ubuntu 24.04 (apt) and AlmaLinux 9 (dnf), each a good patch and scenario B
  rolled back; a guest that cannot snapshot rolled back from a lab-only Proxmox Backup Server and then patched
  with a backup as its safety net. The status cases made for real: a stopped container, a missed deadline, an
  approval, a failed verify, a backup server that does not answer. Found: the refusal message named Proxmox VE's
  port for the backup server (fixed, a test). The labels and the READMEs' fakes list changed only for what ran;
  everything created removed (docs/lab.md, D-212).
- **49. A read-only software inventory: done.** The installed packages and programs per machine, read with
  the state collection (dpkg, rpm, the Windows registry's uninstall entries; winget not asked, and said so),
  stored with history (migration 0019), the app's own changes told from changes outside it, the Installed page
  (`/installed`) with search, versions that differ, changes outside the app, and each package's pending update
  and the CVEs it fixes; docs/inventory.md (D-211). Built on its own branch by a second agent and merged
  (f2d4500). Real on the lab: lab-linux (dpkg), lab-win (registry) and lab-dnf (rpm), counts equal to the ones
  read from outside; root's changes outside the app and the app's own (a winget install and removal, patches)
  told apart; a rollback by hand counted as outside. Found: a word broken mid-way at 390 px (fixed).
- **50. Certificates about to expire: done.** Settings, Certificates watches each Proxmox node's API, the backup
  server, the app's own certificate file and the host:port addresses the owner adds (never a range, a subnet or
  a URL; nothing discovered); a TLS handshake that reads the certificate and sends nothing else, every 6 hours
  and on *Check now*; days left, expiry, issuer, names, self-signed, fingerprint; a failed read keeps the last
  good certificate. Fewer days than the owner's number (21) is an overview line, a Status reason or a row in the
  Status page's Certificates section, and one notification per certificate and stage. Built on its own branch
  by a second agent and merged (a6d2c32). Real on the lab: a 10-day certificate made on lab-app, "9 days left",
  the overview line, the Status section and the mail; pve-p1's and the app's own read beside it; the test
  server saw a handshake and nothing else (D-210).
- **51. Close: done.** A separate reviewer agent found two medium, one low to medium and four low defects
  (the demo's schedule form, the inventory's timing, names like `constructor` in the CVE fixes, the demo's
  database order and guard, the JSON reader's limits, three README claims); all fixed with tests (D-213).
  The install test passed on Debian 12 for the first time and on 13 again, after its own stale check was
  fixed. The gate passed on `next` (df2f6f6, `gate c7-close`); `next` merged into `main` (7a23a32) and
  pushed; gitleaks over every branch: 49 findings, all of known harmless classes, and no value from the lab's
  secret files in any version. The Swedish texts, the verification log, docs/lab.md, first-real-test.md and
  going-public.md updated; the token count run; the lab left for scenario B with fresh `before-test`
  snapshots; the agents' worktrees, branches and databases removed; leftover headless browsers stopped and
  `scripts/lib/cdp.mjs` made to stop its browser when a script fails.

### 52 to 58. The recording, first sight, the plan in time, sign-in, self-update, a public demo (brief continuation 8)
The owner is at work and has little time this weekend; the entry is handed in on 30 November and new work stops on the
evening of 28 November. So the material the entry needs comes first (52), then making the app easy to understand for
someone who opens it the first time (53), then features (54 to 57). Work on `next` (fast-forwarded to main 7fb5d11),
reaching main only through the gate in item 58. Every new feature gets tests, a doc section, a place in the demo's
pretend home and, where the lab allows, a real run recorded in docs/verification-log.md.

- **52. The recording of scenario B: done.** Scenario B for real on lab-linux (14defaf, 27 November 07:40 to 07:46),
  one browser page in the night theme at 1360 px captured every 500 ms (`scripts/record-b.mjs`, 737 frames): the check,
  preflight, dry run, Patch now, the job page live, three failed checks, the rollback and the check after it, Status,
  the wall, the mail in the catcher, Proxmox's tasks as the read-only viewer; checked from outside: passed. Two videos
  from those frames with nothing cut (`scripts/video/make-video.py`, Pillow, ffmpeg from Debian in a local image): 86.6 s
  with Swedish captions and the wall time, 188 s at twice the speed with a clock; H.264, 3.1 and 4.1 MB, in
  docs/competition/video/ with every caption's claim and evidence. Stills E-01 to E-07 and E-09 (docs/competition/screens/
  entry/); E-08, the plan, after item 54; the whole set taken again at the close. lab-linux reset afterwards (D-214).
- **53. The app at first sight: done.** The menu in four parts by what a person wants to do (Overview, Machines,
  Patching, Settings) with each part's pages in a row under it; old addresses still work. A page per machine
  (`/machines/<id>`) with its state and why, ring and window, safety net, updates and CVEs, checks, backups,
  certificates, installed software, schedules and one timeline; every list links to it. A search on `/` or Ctrl+K, by
  keyboard alone. "Machine" as the one word in the UI; empty pages say what to do first. Checked in the dev app, an empty
  installation, the lab and the demo in both themes at 1360 and 390 px; every page under half a second, nothing slow
  (D-215).
- **54. The plan in time: done.** `decidePatchJobs` is what the planner decides; the planner makes its jobs from it and
  the plan ahead (`/plan`, Patching) asks it for every window of the next 14 days: what it would patch and why, schedules,
  approvals, deadlines (marked when a window before them meets them), certificates. "Since yesterday evening" on the
  overview in sentences from the job history, grouped by machine; a morning message, off by default, only when something
  happened. Real on the lab: the plan named lab-linux in a 09:05 window, the planner made that job at 09:08 and it
  installed 126 updates; the card and the morning mail on the lab's real history (found there: one line per job, fixed).
- **55. Signing in: done.** Built on its own branch by a second agent (D-216) and merged: a TOTP second factor with a
  QR code drawn by the app's own encoder, recovery codes, the step-up table, sessions, a sign-in log, device cookies
  instead of the per-user-name lock, `disable-2fa` on the console. Real on the lab: on, sign-in with a code, a guarded
  action asking again, off again; eight wrong passwords from an untrusted client delayed after five.
- **56. Liminal updates itself: not started.** For an installation in a Proxmox guest reachable by its own token: the
  running and waiting version (a git tag fetched and verified by the machine, its address confirmed by the owner), a
  snapshot of its own guest, the update, a health check from outside in, and a rollback of its own guest when it
  fails. Never anything but itself.
- **57. A public demo variant: done.** Built on its own branch by a second agent (D-217) and merged:
  `docker-compose.public-demo.yml` and docs/public-demo.md, an edge in Node in front of an internal network, read-only
  containers as users without privileges, limits, a reset timer, a narrowed allow-list, rate limits, the banner. Its
  attack found that an escaped address skipped the session check on every installation (fixed, 3b69032).
- **58. Close: done.** A separate reviewer found one high, four medium and three low problems and claims that were not
  true; each fixed with a test or corrected (D-219, de397a5): codes and passwords count before they are checked, a known
  address is not delayed by the name's count, the public demo runs jobs now only, the self-update runs alone (exclusive
  job types), new code asks for the second factor, its setup asks for the password, the updater reads only a plain file
  of at most 4 KiB, the captions corrected and the films rendered again. 545 tests, 528 passed, 17 skipped. The gate
  c8-close passed on de397a5; `next` merged into main (ba358ff); gitleaks over all branches: 56 findings, all harmless
  classes, no lab secret in the history. Swedish texts (process.md, verktyg.md), the stills retaken, the lab left in its
  normal state with fresh `before-test` snapshots.

### 59 to 62. Fixes from two outside reviews (brief continuation 9)
The last session before the entry is handed in on 30 November: no new features. An outside reviewer (ChatGPT, reading
main 4d22fac without running it) reported three defects and small interface improvements; each claim is checked with a
test before anything changes, and only what is true is fixed. Work on `next` (fast-forwarded to main 4d22fac), reaching
main only through the gate in item 62. Stability first: what is not clearly safe is left and said.

- **59. Three reported defects: done.** All three claims were true; each shown by a test that fails on main 4d22fac.
  a. A container job approved "for the next window" used the host's ring, and a Docker host never has one, so every such
  job ran at once; a machine taken out of its ring, a deleted ring, a window schedule's job and the API's "next window"
  on a machine in no ring did the same. The ring a job is planned in is stored on it and used at approval (D-220).
  b. A restore stopped the app and dropped the database before the dump had loaded; a cut dump left no data and the app
  stopped. Now the dump loads next to the working database, the two swap, and the old one goes only after the app's
  own check says ok; otherwise the app goes back. Real on the lab's app VM: five cases, all passed, lab-app rolled back
  after (D-221). c. A cancel read before the runner's claim and written after it cancelled a job between its snapshot
  and its check; every job and step change is now conditional on the state it expects (D-222). 562 tests, 545 passed,
  17 skipped.
- **60. The interface: done.** Presentation only (D-223). A machine healthy again after a rollback is *Healthy* first,
  the rollback and the held versions after it as *Last job*; a check still failing, a failed or stopped job stay "not
  healthy" first; the overview's verdict and "Since yesterday evening" say it the same way. Reasons in one short sentence
  with *details* for the whole of it; the wall view only short sentences and times, larger. The night theme a little
  darker behind lighter panels and quiet text (contrast still 4.73:1 at the lowest). The updates dialog nearly page
  wide, quiet days of the plan on one line, certificates' technical detail folded away. The demo shows each (a weekly
  window for *Windows servers*, two made-up certificates); every demo page checked in both themes at 1360 and 390 px.
- **61. What the texts say: done (D-224).** After a rollback the versions that were part of the failed run are held, newer
  ones are offered, and the app does not know which package was at fault: now said so in both READMEs, the guides, the
  competition texts, the rollback mail, the overview's verdict, the job page and two tooltips. A container rollback
  restores the previous image and its configuration, not the data in volumes: now in the READMEs' table and the entry
  text too. The entry draft without editing notes or placeholder, with both films linked, 397 words. The two outside
  reviews in process.md and verktyg.md, with what each of the three defects turned out to be.
- **62. Close: done.** A separate reviewer found five things, four in the restore script (going back could be cut off
  by a second signal; no restore was possible with no database; it cut the running app's connections; jobs in progress
  were cut off by a swap or carried on from a backup) and one older one in the runner (a job claimed twice by the same
  runner after its lease ran out); each fixed with a test, and the restore cases fail on the script before the review
  (D-225). The gate passed twice: c9-close on 82b480a, and after two wordings the stills showed were fixed, c9-close2
  on df61d4b; the ten restore cases ran on lab-app's database under a snapshot. The demo from a fresh clone rolled its
  failing job back. `next` merged into main (b88e523); gitleaks over all branches: 58 findings, the 56 known harmless
  ones and the two new gates' host key fingerprints; no lab secret in any version. Stills E-01 to E-07 and E-09 taken
  again (E-08 kept). 563 tests, 546 passed, 17 skipped.

### 63 to 67. The last fixes before the entry is handed in (brief continuation 10)
The last session that changes code; no new features. An outside reviewer (ChatGPT, reading main b7083fc without running
it) reported defects against six promises the product makes. Each claim is shown by a test on b7083fc before anything
changes; items 63 to 65 fix the true ones with the smallest change (refusing rather than adding a mechanism), item 66
writes its claims down as known limitations instead. Work on `next` (fast-forwarded to main b7083fc), reaching main only
through the gate in item 67. Stability first: a fix that is not clearly safe is left, written down and said.

- **63. Jobs, the safety net and the window: done (D-226).** All seven claims were true; each shown by a test in
  `jobs/safety-window.test.ts` that fails on b7083fc. a. A failed step and its consequence are one transaction, and a
  last guard refuses the first change of a job that promises a net unless its safety-net step succeeded (a runner made
  to die between the two writes let its successor install with no net, or skip the rollback). b. A container "in the
  next window" gets its own ring's window or the request is refused; no other path skipped the window. c. The window is
  checked again right before the safety net and the first change, on resume too: a job that has not changed anything
  ends "cancelled" with why. d. The rollback compares the net's guest with the live link and refuses when they differ (a
  backup of VM 101 was restored over VM 104 on b7083fc); no relink, move or connection change under an active job. e.
  No machine, node or vanished guest removed under an active job, with row locks so none can be made in between. f. A
  command check is refused for containers, and a saved one stops the preflight. g. "Approve for next window" is refused
  for a job without its planned ring. Item 66a's one change (a runner that lost its job stops driving it) went in with
  the same engine edit. 581 tests, 564 passed, 17 skipped.
- **64. Restoring and updating the app itself: done (D-227).** All four claims were true. a. The restore stops the app
  before its last look at the jobs, and a failing query stops it. b. Each pair of renames is one transaction, one
  restore runs at a time, going back that fails keeps both copies and prints the commands, and every database carries a
  note so a run after a crash says what it found. c. update.sh accepts an update only with the built commit and a
  passing own check, else exits 1 with the commands that go back. d. Every state the host updater writes for an update
  names its job. Shown by restore cases 9 to 13 (a stand-in docker; b7083fc's restore.sh failed 9 to 12), the update
  check with stubs and a case of the updater's inbox test; the install test passed in full; all fifteen restore cases
  passed for real on lab-app's database under a snapshot, and lab-app was rolled back after.
- **65. Sign-in, secrets and the demo: done (D-228).** All five claims were true; each shown by a test in
  `http/promises-c10.test.ts` that fails on the old code. a. The start logs where to find the setup token, never the
  token (the test reads the real server's whole output). b. An HTTP check's address is shown, audited and named without
  its user part and query values (`safeAddress`); the redaction also hides "user:password@". c. A health check needs a
  fresh code; every route that stores something was gone through, the rest left off with why. d. A sign-in that read
  the account before the second factor went on makes no session (re-read `FOR UPDATE` in the session's transaction);
  turning it on ends the other sessions in the same transaction. e. The admin command line refuses everything in demo
  mode before a database is opened. 588 tests, 571 passed, 17 skipped.
- **66. Limitations written down: done (D-229).** All four claims were true. docs/known-limitations.md (English,
  linked from both READMEs and SECURITY.md; mirrored in Swedish in process.md) says for each what can happen, when, how
  likely it is, what the owner sees and what to do: a remote action that a lost lease cannot take back (a test shows the
  second reboot; the one change: a runner that finds it lost its job stops driving it); the self-update's two ways back
  that need the owner (now marked experimental in the interface, the READMEs and its doc, its failure naming the
  snapshot); the Windows helper's install without a safety net (its plan and dialog say so now); and the two deliberate
  exceptions. The opening of both READMEs, the patch dialog and the software module's permission text now say exactly
  what is promised.
- **67. Close: done (D-230).** A separate reviewer found three more defects (a hand rollback of the self-update handed
  the update over again; a credential moved or replaced under an active job; a failed query in the restore's last look
  read as "no jobs"), each fixed with a test that fails without the fix, and a fourth, very rare point written down as
  limitation 6. The gate c10-close passed on c03da7b; on the lab, a patch whose snapshot Proxmox refused ended with
  nothing changed, and a job approved for a window that closed before its first change was cancelled with nothing
  changed, both checked from outside; restore case 14 failed with the script before the fix and passed after, on
  lab-app under a snapshot. The demo from a fresh clone rolled back in 26 s. `next` merged into main (f2fd8ea); gitleaks
  over all branches: 59 findings, the 58 known harmless ones and the new gate's host-key fingerprint; no lab secret in
  any version. The Swedish texts, both READMEs, the guides and tokens (session `db8e39b2`, 199 980 402 at 04.15, the
  script and ccusage the same) updated; the lab left in its normal state with fresh `before-test`. 590 tests, 573
  passed, 17 skipped.

### 9. Notifications and the weekly report: done
- Mail settings under Settings: SMTP host, port, security (TLS, STARTTLS, none),
  login, sender, recipients, app address for links; password sealed and never
  returned; certificate verification on by default; test mail with the server's
  answer or a readable error (D-094). `nodemailer` pinned to an exact, three-week-old
  release (D-093).
- Immediate mail (`services/notify.ts`, background task every minute): rollback
  performed, job stopped without a safety net (and the DC rule), approval needed,
  target unreachable longer than a set time (default 4 h), deadline missed; other
  failures optional. Grouped per kind, retried with backoff, then given up and
  logged; nothing piles up while mail is off (D-095 to D-097).
- Weekly summary on a set day and hour: needs attention, rolled back, failed or
  stopped, patched, open findings with a fix, reviews due, no ring; a few lines when
  all is fine. Preview and send now in Settings; recent events with their mail
  status (D-098).
- Tests (recording transport): sealed password, test mail, grouping and redaction,
  retry and give-up, mail off, unreachable and deadline once per occurrence, weekly
  slot, fine and not-fine reports, once per slot. Real: SMTP against the dev mailpit
  (STARTTLS with a self-signed certificate, AUTH, every usual error, an event mailed
  end to end; `LIMINAL_IT_SMTP=1`), and the settings page in headless Edge sending a
  test mail to mailpit (D-099).
- Not verified: delivery through a public mail provider (only the dev mailpit).
- Settings layout done in item 11. Item 12 documents
  mail setup in the README.

### 10. Proxmox host patching: on hold, waiting for real-machine test
Do not start until the owner reports results from the real-machine test (see item 16).
Hypervisor ring, approve by default. A restore plan, not a rollback, and the UI
says so. Preflight: every guest has a verified backup newer than 24 hours; a copy
off the node (PBS on the same node: automatic refused, approve shows the risk);
/etc and config.db backed up off the node; running kernel stays installed; ZFS root
snapshot if root is ZFS, else shown as unavailable (ZFS path tested with fakes);
same PVE major version only. Run apt update and apt dist-upgrade over SSH. Reboot:
mail first with the expected all-clear time and per-node recovery text (boot the
previous kernel, proxmox-boot-tool kernel pin, reinstall and restore), persist the
job, resume after Liminal is back, verify version, kernel, storage, guests running,
guest health, then send the all-clear. Clusters: one node at a time, migrate where
storage allows; single node: guests shut down.

### 11. UI: done
- Status first: `GET /api/status` (`services/status.ts`) gives one verdict, "on plan"
  or "N things need attention", with a list of items (severity, one line, where to
  look) and a line of facts; the overview shows it first, then the first-run
  checklist while it applies, then the inventory tree (D-100).
- On-hold features labelled "not in this version" on the overview, the job list,
  each Proxmox node and the settings page; nothing pretends to exist (D-101).
- Settings in tabs, with the patching and schedule settings now editable
  (`/api/settings/general`, ranges and readable refusals) (D-102).
- Already there from earlier items and kept: job history with step logs and copy as
  text, findings with acknowledge, rings and policy, targets and credentials, light
  and dark theme.
- Checked in headless Edge: every page in light and dark at 1360 px and at 390 px
  (no horizontal page scroll), the status card, the patching tab saving and refusing
  out-of-range values. Tests: empty install, missing rings and mail, on plan, a
  rollback that clears after a later success, unreachable and approval, settings.

### 12. Hardening and docs: done
- Rate limits: sign-in (5 per address, 10 per user name, 15 minutes), setup token,
  current-password check; 429 with Retry-After before the password is checked
  (D-103).
- Audit: every successful change leaves an entry with its user, with a generic
  backstop entry for routes that write none; viewer under Settings, Audit log
  (D-104).
- `deploy/install.sh`, `update.sh`, `backup.sh`, `restore.sh`; daily backup timer
  (D-105, D-106).
- Docs: README (install on a fresh Debian VM, first sign-in, update, backup),
  docs/setup-proxmox.md, setup-linux.md, setup-docker.md (setup-windows.md from
  item 7), troubleshooting.md, backup-restore.md, first-real-test.md (D-107).
- Verified for real: the whole install in a fresh `debian:trixie` container
  (Docker from Docker's repository, build, start, health, key and certificate
  permissions, an idempotent second run, backup, a change, restore refused without
  `--yes` and then restoring the change away, the update path), runnable again with
  `deploy/dev/install-test/run.sh`; shellcheck clean. Tests: rate limits per
  address and per user, setup and password-change limits, the audit backstop, the
  audit API.
- Not verified: a real VM with systemd (the backup timer and `systemctl` steps ran
  only as far as "no systemd" in the container), a browser accepting the
  self-signed certificate on a real network.

### 15. Module boundary: done
- Every route under `/api/v1` (old paths 404; health at `/api/v1/health`) (D-112).
- `server/src/modules/`: `api.ts` (the whole module interface: manifest,
  permissions, registration calls, what a module can use), `host.ts` (validation,
  entitlement, enable setting, migrations, route/job/task/weekly wiring, the
  per-module API with permission checks), `entitlement.ts` (`mayUse`, always yes),
  `records.ts` (scoped JSON storage, field indexes), `builtin.ts` (shipped modules;
  item 13 adds the first). Web: `web/src/modules` (pages by module id), the module
  page host at `/m/<id>/<page>`, menu entries for loaded modules, Settings, Modules
  (manifest, permissions in plain words, on/off, restart in production) (D-109,
  D-110).
- Rules enforced by tests: a disabled or invalid module adds nothing; permissions
  are checked per call; storage is scoped; endpoint keys are sealed, injected by the
  core and never returned; requests stay on the endpoint; module code imports only
  the module API (boundary test); only the host calls `mayUse` (D-108, D-111).
- docs/modules.md: manifest, registration interface, rules.
- Software installation (item 16, on hold) becomes the second module when it is
  built; the scheduler and job engine stay in the core.

### 13. Daily log collection and AI analysis (first module): done
- Collection in the providers (`providers/logs.ts`), through the executor: Linux and
  Proxmox journal at warning and up, failed units, uptime; Proxmox failed tasks via
  the API; Windows System, Application and configurable channels, uptime; Docker
  container lines (demultiplexed), restarts, exit codes; fake hosts get log
  templates for tests and the demo (D-113, D-114).
- The module `server/src/modules/log-analysis`: reduction to patterns with
  intervals and trends (D-115); request with instructions and data apart, strict
  JSON, one retry, citations checked (D-116); Ollama, OpenAI-compatible and Anthropic
  backends through the owner's endpoint, queue and window (D-117); redaction for
  backends outside the network (D-118); findings, acknowledge lifecycle, immediate
  and weekly mail, overview (D-119). UI page "Logs" (backend, machines, daily view,
  collection and privacy). docs/log-analysis.md.
- Tests: reduction, redaction, request and answer checking, parsers (journald JSON,
  Windows events, Docker frames), bounds; end to end on the fake homelab with a fake
  model server speaking all three APIs (request shapes, key injection, retry, queue
  and expiry, refusal, acknowledge and reopen, immediate and weekly mail, daily
  schedule, raw retention, Docker host sees container lines only).
- Verified for real: collection from the dev Docker host (real container logs,
  demultiplexed, exit code) and the dev Debian container (no journald, reported);
  analysis through the owner's Ollama on the LAN with two models already there
  (qwen2.5:14b, and qwen3-vl:8b with `think: false`), and the whole module in the
  browser against that Ollama with the demo logs.
- Not verified for real: the Anthropic and OpenAI-compatible backends (fake server
  only: no key used), journald on a real VM, Windows event logs, Proxmox task
  failures from a real node.

### 19. Real verification with what is available locally: done
- Rebuilt the dev targets (the Linux one on an older Debian 13 base, so a real upgrade
  has 8 real packages) and the production image; ran every integration test: SSH
  (7), SMTP (3), Trivy (219 findings in nginx:1.27-alpine), Ollama with `qwen2.5:14b`
  on the owner's LAN server (read-only inference, model already there).
- Through the HTTP API (`scripts/verify-dev.mjs`): the dev Debian target added with
  its own key and a changed host key confirmed, a dry run, a real patch job (8
  updates installed, healthy; fake snapshot, D-120); the dev Docker host with a good
  and a deliberately broken update, both as plain containers and as compose services
  (previous image and identical configuration back, digest held, "Offer again"
  releases it); a stop without a safety net on a real unlinked target; the planner in
  approve mode; the log analysis module with the real model.
- Every mail type once in mailpit, read (`scripts/read-mailpit.mjs`).
- Defects found and fixed, each with a test: the live log froze past 30 KB of output,
  apt's "N upgraded" got lost, dpkg progress smeared (D-121); the health check that
  triggered a rollback read as succeeded, the container's check after a restore logged
  nothing, "X failed: X failed" (D-122); "exited" without an exit code (D-123); an
  older backup could pass for the safety net (D-124, found by reading the code);
  "unreachable for 4 hours" counted the app's own downtime (D-125, migration 0011);
  mail wording: a doubled full stop, a held container's full digest, a module's mail
  linking to Targets (D-126).
- docs/verification-log.md: every check with date, target, result and real or fake,
  and the list of what is still verified only against fakes (all of Proxmox, all of
  Windows, a real Linux rollback, Linux with systemd and a real reboot, dnf, planner
  jobs on real targets).

### 20. Preflight and the first real test: done
- Read-only preflight: `POST /api/v1/targets/:id/preflight` and **Preflight** on every
  row in Targets. It runs the connection test first (reused, not repeated), then the
  provider's new `readiness` through the zone's executor; a request, not a job,
  because it changes nothing (D-127). Every failed line says what to change and where
  (`fix`, shown by CheckList as "Change: ..."); "Next: dry run" when all passed.
- Checks (D-128): Proxmox privileges on the paths each operation uses, each missing
  one named with its purpose and the `pveum` line; snapshot capability; free space on
  the guest's storages and the backup storage; the QEMU guest agent. Linux sudo per
  command, locks and package processes, `dpkg --audit`, free space, reboot possible
  (a container cannot). Windows helper version, task and folders, the Windows Update
  API, free space. Docker compose projects (gone or unreadable files), free space.
- Found for real: container detection needed `/.dockerenv` (Docker Desktop reports
  "wsl"), and the dev Docker host had a compose project whose file was gone.
- Deleting a safety-net snapshot that is already gone succeeds (D-129).
- docs/first-real-test.md rewritten: preflight and dry run first; scenario A (Linux VM
  success), B (the same VM with a read-only health check that fails after any package
  install, so the rollback runs), C (Windows Server: helper, patch, reboot), each with
  prerequisites, clicks, what to see, what to capture and what to do if it fails
  (D-130). Scenario B's check verified on the dev Debian target through the API.
- Tests: the preflight through the HTTP route on the fake homelab (ready; missing
  privileges named with the fix; no snapshot with and without a backup storage; the
  backup server; guest agent off; not linked and a busy package manager; Windows
  helper; Docker and Proxmox; a failed connection), guest disk parsing, the Linux
  answer parser, the read-only Proxmox calls against a stub, the idempotent delete;
  real (`LIMINAL_IT_SSH=1`): the Linux and Docker readiness against the dev containers,
  proving nothing changed. Browser: the dialog in light and dark.

### 21. The job view shows the run live: done
- `web/src/pages/JobDetail.tsx`: follows an active job every 1.5 s, fetching only new
  log lines; elapsed time per step and for the job from the server's clock; the
  active step highlighted with its newest line; the log with a line between steps,
  following new lines unless scrolled up (D-131).
- The header says what is happening or what happened in one sentence, from
  `jobOutcome`; the safety net on its own line from `jobSafetyNet` (name, where, when
  taken, kept until); a rollback reads as "What went wrong", "What the app did",
  "Checked again", with "Rolled back: <name> is back in its earlier state and
  healthy" on top; words next to every mark; amber for a handled rollback, red for
  trouble; the pulse only without reduced motion (D-132).
- The detached package run is read every 3 s for its first two minutes (D-131);
  "Nothing to install" names held versions (D-134).
- Demo homelab (development only): `web-lab`, whose update breaks nginx, and paced
  fake installs, for screenshots and a recording (D-133).
- Checked in headless Edge: a real job on the dev Debian target (8 packages, live,
  dark) and the fake `web-lab` rollback (light and dark), the timer ticking and the log
  growing without a reload, no animation under reduced motion and the pulse without
  it, no horizontal scroll at 390 px, no console errors. Tests: the outcome and safety
  net of a rolled-back job, outcome kinds, the "held back" summary.

### 22. The overview shows history and the log analysis: done
- Activity strip under the verdict: 14 day columns, marks for patched, rolled back,
  failed or stopped, held back, new findings (counted, worst severity) and approvals,
  each with a shape, a sentence and a link to its job or findings; a legend; worst
  first, five a day then "+N" (`GET /api/v1/activity`, D-135). The Findings page
  opens at a linked finding or group.
- Module cards: `api.overviewCard` with the new permission `ui.overview`; the host
  serves `GET /api/v1/overview/cards`; the core draws plain data, so it imports no
  module code and the boundary test passes; a module that is off has no card. The log
  analysis card: the most severe open finding, its explanation and suggested action,
  a link to the module page (D-136).
- Tests: the activity data from real jobs on the fake homelab (patch, rollback, held
  version, findings, approval; dry runs, nothing-to-do and older jobs left out),
  module cards (loaded, disabled, failing, the permission), the log analysis card
  before and after a finding. Browser: the overview in light, dark and at 390 px.

### 23. Competition material: done
docs/competition/ in Swedish (D-137): process.md (timeline from git log for both
sessions; "Det som gick fel" with every problem traced to its decision, commit or
verification-log line, including the twelve found in item 19 and Claude's own
disturbed scenario B run), verktyg.md (AI, development tools, every library with its
locked version, container images, what the app works against), tokens.md (session 1:
352 424 839 tokens, about 109 USD at list price within a subscription; cache reads
explained; a marked line for this session), bidrag-utkast.md (331 words), screens/
(16 screenshots in light and dark: overview, a succeeded job, a rolled-back job and a
rolled-back container, findings, rings, the log analysis page, a preflight; README
saying what is real and what is demo data). The log analysis module is off again;
with it off, the overview shows no card (checked in the browser).
