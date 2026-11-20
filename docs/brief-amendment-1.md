# Liminal Homelab: amendment to the build brief

This amends the build brief you are working from. If you are in the middle of a
numbered item, finish that item first, then apply this. Everything in the
original brief still applies unless this text changes it.

## 0. Do this first: save the brief in the repository

plan.md says "see the build brief" for items 3 to 13, but the brief is not in
the repository, so a new session cannot continue. Write the full original brief,
unchanged, to docs/brief.md, and this amendment, unchanged, to
docs/brief-amendment-1.md. Point CLAUDE.md and plan.md to both. In plan.md, add
a short scope summary under each unfinished item so the plan is readable on its
own. If the original brief is no longer fully in your context, say so and stop
so the owner can paste it again; do not reconstruct it from memory.

## New execution order

Finish the item in progress, then: 14, then the remaining items among 3 to 8 in
order, then 16, 9, 10, 11, 12, 15, 13. Update the table in plan.md to show this
order. Item numbers stay stable.

## 14. "Liminal" is a working name

The product name may change. A company with the same name already sells
security software, so treat "Liminal" and "Liminal Homelab" as working names.

- Everything a user can see takes the product name from one place: a single
  brand module for the server and one for the web app, fed from one source
  (name, short name, vendor name "PostLiminal Systems", product URL). This
  covers UI text, page titles, emails, generated recovery instructions, docs
  templates, install script output, CLI output and log banners.
- No user-visible string contains the name as a literal. Add a test that fails
  if the working name appears in user-facing source outside the brand module.
- Technical identifiers that users do not normally see (the LIMINAL_ environment
  prefix, /etc/liminal, database names, the X-Liminal header, package and image
  names) stay as they are and are documented in decisions.md as a stable
  internal codename that is deliberately not renamed at a rebrand.
- Write docs/rebrand.md: the exact steps to change the visible name, and the
  list of internal identifiers that stay.
- No logo work. Keep any visual identity to plain text.

## Change to item 7: a permanent Windows job runner replaces the one-time task

The original brief said to create a one-time SYSTEM scheduled task for Windows
updates. Replace that with a small permanent helper, used for every Windows job
(updates, scripts, installs):

- A scheduled task that runs as SYSTEM, on demand only (no time trigger), plus
  a runner script and a fixed folder layout under ProgramData: inbox, running,
  done, logs.
- It is a helper, not an agent: no network listener, no outbound connections,
  no stored credentials. Liminal writes a job file over SSH, starts the task,
  polls status and result files, and collects the log.
- Liminal installs and updates the helper itself over SSH the first time a
  Windows target is used, after showing the owner what will be installed. Also
  ship a standalone install script and an uninstall script for people who
  prefer to deploy it by hand or by GPO. The connection test reports whether
  the helper is present and its version.
- Folder permissions: only SYSTEM and Administrators can write to the job
  folders. Record in decisions.md that anyone who can write there can run code
  as SYSTEM.
- Each job writes two logs on the target: one human-readable and one JSON
  lines file, in a predictable path per job. Old logs are pruned after a
  configurable number of days.
- Jobs survive an SSH disconnect and a reboot: the runner records progress on
  disk, and Liminal resumes polling when the target is back.
- Design the job file format as transport-neutral (job id, type, payload,
  checksum of any attached file, timeout, expected exit codes). Today it is
  delivered over SSH. Keep it possible for a later version to fetch the same
  job files over HTTPS; do not build that now.
- Linux needs no helper: run long jobs as transient units with systemd-run so
  they survive the SSH session, and capture output from the journal.

## Change to items 6 and 7: build the job engine as a general scheduler

Patching is one job type among several. Build the engine so that a job has a
type, a target selection, a schedule and the same visible step chain
(preflight, safety net, run, reboot if needed, health check, rollback on
failure, cleanup). Patch jobs are the first type. Do not hardcode patching
into the engine.

## 16. Scheduled jobs: scripts and software installation

The owner rates the scheduler as the best feature of the earlier product.
Build it into the core.

a. Schedules: run now, run once at a time, recurring (daily, weekly, monthly,
   cron expression), or "next maintenance window of the target's ring". A job
   can target single machines, a ring, a tag or an OS type. Show the next run
   and the last result for every schedule.
b. Script jobs. A script library with name, description, language (PowerShell
   for Windows, shell for Linux), parameters with defaults, expected exit
   codes and a timeout. Scripts are versioned; a schedule runs a pinned
   version until the owner moves it. Output and exit code are stored per run.
c. Software install jobs for Windows, two sources:
   - Zip package: upload a zip, give the install command line, optionally a
     detection rule (file, registry value or command that tells whether it is
     already installed) and an uninstall command. Liminal stores the zip with
     its SHA-256, transfers it over SFTP, the runner verifies the checksum,
     extracts to a temp folder, runs the command as SYSTEM and cleans up.
     Enforce a configurable size limit.
   - winget: a package id and optionally a pinned version. winget must work in
     SYSTEM context, where it is not on the path: resolve the executable inside
     the installed App Installer package folder. If winget is missing or the
     Windows version does not support it, the preflight says so clearly and
     the job does not start.
   Adding a package must take seconds: a short form, then pick targets and a
   schedule.
d. Software install jobs for Linux: a package name for the distribution's
   package manager, or a script job.
e. Safety net. Script and install jobs on Proxmox guests use the same chain
   as patch jobs: snapshot first, health check after, automatic rollback on
   failure, snapshot removed after the retention period. The safety net is on
   by default and can be switched off per job with a visible warning. Targets
   without a snapshot path run only in approve mode unless the owner has
   explicitly allowed otherwise for that job.
f. Dry run prints the exact plan per target without changing anything, and is
   the default for the first run of a new job against a new target.
g. Everything is audited with user id, and every run is visible in the same
   job history as patch runs.

## 15. Module boundary

Optional features must be separable so they can be switched on and off per
installation and so that others can build modules later.

- A module is a folder with a manifest: id, name, version, type, the API
  version it requires, the permissions it requests, and a license field that
  is empty for now.
- One function answers "may this installation use module X". Today it always
  returns yes. No other code checks entitlement.
- The core works with every module switched off. Modules are enabled and
  disabled in settings, and a disabled module adds no routes, jobs, menu
  entries or background work.
- All HTTP routes live under /api/v1. Modules register their own routes,
  migrations, jobs and UI pages through one registration interface.
- Item 13 (daily log collection and AI analysis) is built as the first module
  through this interface. Software installation from item 16 is moved behind
  the same interface as the second module. The scheduler and script jobs stay
  in the core.
- No phone-home of any kind, now or as part of any future license check.
  Record this as a decision.
- Write docs/modules.md describing the manifest, the registration interface
  and the rules below.

## Direction for later: do not build any of this now

This is context so that today's design does not block it.

- An AI "IT department": role-based agents (operations lead, patch manager,
  security, log analyst, backup, change board) that read Liminal's data and
  discuss it. Agents never hold secrets and never have admin rights. They can
  only propose and prepare actions; an admin reviews the exact structured
  action and executes it. Automatic patching stays in the deterministic engine
  under the owner's policy and is not an agent decision.
- A support ticket module for family members and remote users, a status page,
  an optional break room with configurable agent names and personalities.
- Community modules in three kinds: declarative content packs (no code),
  integrations and new target providers. Code from others never runs inside
  the core process; it runs out of process against /api/v1 with only the
  permissions its manifest declares, pinned to an exact version.
- Paid modules later: directory and device management modules for
  organisations, and small optional modules for home users. Core patching,
  rollback and the scheduler stay free.

## Working rules

Same as the original brief: ask before adding a dependency that is not
obviously needed, record every non-trivial decision in decisions.md, update
plan.md and CLAUDE.md after each numbered item, commit and push after each
item, and never run destructive commands against real infrastructure from the
development environment.

Try to do it in one session but if this is too much, stop after a completed numbered item, never inside one, and say which remain.
