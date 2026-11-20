# Liminal Homelab: build brief (v1)

You are building Liminal Homelab from scratch. It is a self-hosted tool that
keeps a homelab patched without the owner having to watch it. An older product
with the same family name exists (now called Liminal Enterprise: agents, mTLS
gateway, AD and Entra scanning, CIS, RBAC). Do not reuse or imitate its
architecture. Nothing from it is in scope here.

## Repository and development environment

- Local working folder: C:\Dev\Liminal-homelab (Windows workstation).
- Remote: https://github.com/lundstream/Liminal-homelab
- The app itself targets Linux (Debian VM, Docker Compose). Development and
  tests must work from the Windows workstation; anything Linux-only runs in
  containers.
- Commit after each completed numbered item with a clear message and push to
  the remote.

## Goal

The owner should not have to worry about CVEs at home. Liminal Homelab finds
every machine and container, knows what is outdated, patches it automatically
with a safety net, rolls back when a health check fails, and only contacts the
owner when something needs a decision.

The one rule that defines the product: nothing is patched automatically unless
a working rollback or restore path has been verified first. If the safety net
cannot be established, the job stops and the owner is notified.

"Done" does not mean zero CVEs. It means: everything with an available fix is
patched within the deadline of its ring, and every remaining finding is either
waiting for a fix upstream or has been acknowledged with a written reason.

## The owner's own environment (first real deployment)

Use this to make sensible defaults, not to hardcode anything.

- One Proxmox VE node named pve. Root filesystem is ext4 on LVM
  (/dev/mapper/pve-root), so there is no ZFS root snapshot layer on this node.
- Guests: a Proxmox Backup Server VM, a Docker VM running Portainer and most
  services, a Windows Server domain controller with CA, a Windows Server app
  and lab server.
- The only PBS currently runs as a guest on the same node it backs up. A second
  backup location is planned but not in place.
- Liminal Homelab will get its own new VM on this node.
- A local Ollama server on a workstation with an RTX 5090 is available on the
  LAN but is not always powered on.

## Deployment

- Runs as its own dedicated VM, never as a container on a host it manages.
  This is also the recommendation to other users.
- Target OS for the VM: current Debian stable. Inside the VM: Docker Compose
  with the app and Postgres.
- Provide an install script for a fresh Debian VM and a documented update path.
- LAN only in v1. No public exposure, no required cloud dependency, no
  telemetry.
- All frontend assets bundled locally, no CDNs.

## Stack

- Frontend: React 18 + Vite, TypeScript.
- Backend: Node + Fastify, TypeScript.
- Database: Postgres via Drizzle ORM, migrations in the repo.
- Job runner: jobs and every job step persisted in Postgres so a job survives a
  restart of Liminal itself and resumes at the right step.
- Outbound mail over SMTP with configurable host, port, user and password.

## Access model: agentless

No agents and no gateway. Liminal connects out to targets.

- Proxmox VE: REST API with an API token for inventory, snapshots, backups and
  guest power operations. SSH to the node for package upgrades and host checks.
- Linux guests (VMs and LXC): SSH with a key.
- Windows Server guests: SSH (OpenSSH Server) running PowerShell. Document the
  one-time setup per Windows machine.
- Docker hosts: the Docker Engine API reached over SSH. Portainer is not
  required.

Secrets (API tokens, SSH private keys, SMTP password, AI API keys) are
encrypted at rest with a key that lives outside the database. Write a short doc
on the least privilege each credential needs, including a dedicated Proxmox
role.

## Architecture rules that keep Enterprise possible later

Build nothing extra for Enterprise, but keep these two seams clean:

1. Providers. Each target type (Proxmox node, Linux, Windows, Docker host)
   implements one shared provider contract: discover, getState, collectLogs,
   prepareSafetyNet, applyUpdates, healthCheck, rollback. Core logic never
   talks to a target directly.
2. Users. A single local admin login in v1 (username, strong password hash,
   session cookie), but every record that represents an action or
   acknowledgement stores a user id. No hardcoded "admin" assumptions.

## Numbered work items

Complete them in order. Each item must leave the app runnable.

1. Skeleton and continuity files. Repo layout, Docker Compose, database and
   migrations, login, empty UI shell. Create CLAUDE.md (how to build, run and
   test), decisions.md (every design decision with the reason), plan.md (the
   numbered items below with status) and keep all three updated at the end of
   every item so a new session can continue without reading the whole codebase.

2. Provider contract, credentials store and connection test. Add a target by
   address and credential, test the connection, show a clear error on failure.

3. Inventory. Discover Proxmox nodes, their VMs and LXC containers through the
   Proxmox API, and Docker containers with image name, tag and digest on each
   Docker host. Match a Proxmox guest to its SSH or Docker target so the UI
   shows one tree: node, guest, containers. Rediscover on a schedule; new and
   vanished items are flagged, never silently added to automatic patching until
   they have a ring.

4. State collection.
   - Linux: pending package updates, which are security updates, whether a
     reboot is required, OS version and end-of-life status.
   - Windows: pending updates through the Windows Update Agent API, reboot
     pending, last successful install, OS build, uptime.
   - Docker: running digest compared with the current digest for the same tag
     in the registry, plus image age.
   - Proxmox node: pending packages, running kernel versus newest installed
     kernel, PVE version, root filesystem type (ZFS or not).

5. Vulnerability findings. Do not write a CVE engine. Put the scanner behind an
   interface and use Trivy as the default implementation for container images.
   Pin the scanner version and verify its checksum on install; record in
   decisions.md which version and why. For hosts, pending security updates from
   the package manager are the primary signal. Each finding has: target, CVE id,
   severity, whether a fix is available, first seen, resolved date. A finding
   without a fix can be acknowledged with a required written reason and an
   optional review date, after which it leaves the default view but stays in
   the record.

6. Rings and policy. Each target belongs to a ring. Default rings: Test (patch
   on release), Standard (after a configurable delay, default 3 days), Critical
   (default 7 days), Hypervisor (last, see item 10). Each ring has a maintenance
   window, a patch deadline and a mode: automatic or approve. Default mode is
   automatic for every ring except Hypervisor. A target can also be excluded
   with a reason.

7. Patch engine for Linux and Windows guests. Every job runs the same visible
   steps and logs each one:
   a. Preflight: target reachable, enough free disk, storage supports snapshots,
      no other job running on the same node.
   b. Safety net: Proxmox snapshot of the guest without RAM state. If the
      storage cannot snapshot, take a PBS or vzdump backup instead and verify
      that it completed. If neither works, stop.
   c. Apply updates. Linux: non-interactive full upgrade with the distribution's
      package manager (apt and dnf in v1). Windows: updates cannot be installed
      from a remote session, so create a one-time scheduled task running as
      SYSTEM that installs through the Windows Update Agent API, writes
      progress to a log file that Liminal polls, and removes itself.
   d. Reboot when required and wait for the target to return.
   e. Health check: reachable, expected services running, user-defined checks
      (TCP port, HTTP URL with expected status, command with expected exit
      code). Sensible defaults per OS so a target with no custom checks still
      gets a real check.
   f. On failed health check: roll back to the snapshot, start the guest, run
      the health check again, notify the owner with the log.
   g. On success: keep the snapshot for a configurable period (default 24
      hours), then delete it. Never leave snapshots behind indefinitely.
   Note for domain controllers: snapshot rollback is acceptable for a single
   DC on a hypervisor that exposes VM-GenerationID (Proxmox does). If more than
   one DC is detected in the same domain, do not roll back a DC automatically;
   stop and notify instead. Record this in decisions.md.
   Note for the PBS guest: never use PBS itself as the safety net for patching
   the PBS VM; use a Proxmox snapshot.

8. Container updates. For each container whose tag has a newer digest: record
   the current digest and full container configuration, pull the new image,
   recreate the container with identical configuration, run health checks
   (Docker healthcheck if defined, plus user-defined checks). On failure,
   recreate from the recorded digest. Compose-managed containers are updated
   through their compose project, not recreated by hand. State clearly in the
   UI that image rollback does not undo data changes inside volumes, and offer
   a per-host option to snapshot the Docker host VM before a container batch as
   a manual fallback. Liminal never updates its own containers through this
   path; it has its own documented update procedure.

9. Notifications and the weekly report. Email only in v1. Immediate mail for:
   rollback performed, job stopped because the safety net failed, approval
   needed, target unreachable for more than a configurable time, deadline
   missed. One weekly summary: what was patched, what was rolled back, open
   findings with a fix, acknowledged findings due for review. When everything
   is fine the weekly mail is short and says so.

10. Proxmox host patching. Hosts are in the Hypervisor ring, mode approve by
    default, switchable to automatic. A hypervisor cannot be snapshotted like a
    guest, so the job is a restore plan, not a rollback, and the UI must say so.
    Preflight, all required:
    - Every guest on the node has a successful backup newer than a configurable
      age (default 24 hours) and the latest backup has passed verification.
    - At least one copy of those backups is on storage that is not on the node
      being patched. If the only PBS is a guest on this node, automatic mode is
      refused and approve mode shows a clear warning that explains the risk.
    - Host configuration backed up off the node: /etc and
      /var/lib/pve-cluster/config.db.
    - The currently running kernel stays installed after the upgrade.
    - If root is on ZFS, snapshot the root dataset first. If root is not on ZFS
      (for example ext4 on LVM), skip this layer and show in the plan that it is
      not available. The owner's node is ext4 on LVM, so cover the ZFS path with
      the fake provider in tests.
    - The pending upgrade is within the same PVE major version. Major version
      upgrades are never performed by Liminal; it only reports them.
    Run: apt update and apt dist-upgrade non-interactively over SSH (never plain
    apt upgrade). If a reboot is needed: send a mail saying the node is about to
    reboot and when the all-clear is expected, persist the job, let Proxmox shut
    guests down in order, reboot. Because Liminal may run on this node, the job
    resumes when Liminal is back: check node version and kernel, storage online,
    all guests that were running are running again, guest health checks pass,
    then send the all-clear. A missing all-clear is the alarm, so the first mail
    must explain exactly what to do: boot the previous kernel from the boot
    menu, pin it with proxmox-boot-tool kernel pin, and if the node is beyond
    repair, reinstall Proxmox, restore the configuration backup and restore the
    guests from PBS. Generate that recovery text per node with the real
    storage names and backup locations filled in.
    With more than one node in a cluster, patch one node at a time and migrate
    guests away first where shared or replicated storage allows it; on a single
    node, guests are shut down.

11. UI. A status-first dashboard: one line at the top that says either that
    everything is on plan or how many things need attention, then the inventory
    tree with state per target, a job history with step-by-step logs, findings
    with acknowledge, rings and policy, targets and credentials, settings. Calm,
    dense, readable; dark and light theme. The owner should be able to judge the
    whole homelab in five seconds.

12. Hardening and docs. Rate-limited login, audit log of every action with user
    id, backup and restore procedure for Liminal's own database, a README with
    full install steps on a fresh Debian VM, per-target setup guides (Proxmox
    token and role, Linux SSH key, Windows OpenSSH, Docker host), and a
    troubleshooting section.

13. Daily log collection and AI analysis. Optional feature, off by default,
    enabled per target.
    a. Collection, once per day per selected target, covering the last 24 hours:
       - Linux and Proxmox nodes: journal entries at warning level and above,
         failed systemd units, kernel messages, and Proxmox task failures.
       - Windows: System and Application logs at Critical, Error and Warning,
         plus a configurable list of additional channels (defaults should
         include Windows Defender, AppLocker, Windows Update and Task
         Scheduler operational channels), plus uptime.
       - Docker: container logs filtered to error and warning lines, restart
         counts and exit codes.
       Collection is read-only and bounded in size and time per target.
    b. Reduction before any model sees the data. Normalise each line into a
       pattern (strip timestamps, ids, counters), group identical patterns, and
       keep: source, pattern, count, first seen, last seen, two raw example
       lines. Detect regular intervals (for example every 5 minutes or hourly).
       Compare with the previous days and tag each pattern as new, increased,
       unchanged or stopped. Store the daily digest, not the raw logs; raw logs
       are discarded after reduction unless the owner enables retention.
    c. Analysis. Send the digest plus basic target facts (OS, role, uptime,
       pending updates) to a language model and require a strict JSON response:
       a list of findings, each with title, severity, the patterns it is based
       on, a plain explanation, a concrete suggested action, and a confidence
       level. Reject and retry once on invalid JSON. Every finding must cite
       patterns that exist in the digest; drop any that do not.
    d. Model backends behind one interface:
       - Ollama through its native API (/api/chat), with context size and
         think: false set explicitly in the request options. Do not use
         Ollama's OpenAI-compatible endpoint, because it ignores the context
         size. Model name and context size are settings.
       - Any OpenAI-compatible endpoint.
       - Anthropic API.
       If the backend is unreachable (the local model server is not always on),
       queue the analysis and run it when the backend answers, within a
       configurable number of days. An optional time window limits when
       analysis may run.
    e. Privacy. For non-local backends, offer redaction of usernames, IP
       addresses, hostnames and domain names with stable placeholders that are
       mapped back in the UI. Show clearly in settings which backend receives
       data.
    f. Safety. Log content is untrusted data. The model gets no tools and its
       output is never executed. Suggested actions are text for the owner.
       Keep the system instructions and the log digest strictly separated in
       the request and instruct the model to treat the digest as data only.
    g. Findings lifecycle. Log findings live beside vulnerability findings with
       the same acknowledge mechanism: mark as known with a reason, and that
       pattern stays quiet until it changes materially. Unchanged known
       patterns are not reported again.
    h. Reporting. A per-target daily view, and a section in the weekly mail
       with new and increased findings only. An optional immediate mail for
       findings the model rates as high severity.

## Out of scope for v1

Agents, mTLS gateway, Active Directory or Entra scanning, CIS benchmarks,
software deployment, RBAC and multiple users, multi-tenant, Kubernetes, network
devices, desktop clients, PVE major version upgrades, any automatic action
based on AI output.

## Testing

- Unit tests for policy, ring scheduling, job state transitions and resume
  after restart.
- Every provider gets a fake implementation so the full patch flow, including
  failed health check and rollback, runs in tests without real machines.
- A dry-run mode per job that executes preflight and prints the exact plan
  without changing anything. Dry run is the default for the first job against
  any new target.
- Log reduction and the day-over-day comparison are tested with fixture logs.
  The model backend has a fake that returns fixed JSON, including an invalid
  response and a finding that cites a pattern not in the digest.

## Working rules

- Ask before adding a dependency that is not obviously needed.
- Record every non-trivial decision in decisions.md with the reason.
- Update plan.md after each numbered item with status and anything deferred.
- Never run destructive commands against real infrastructure from the
  development environment. Real targets are only touched by the running app
  after the owner adds them.

Try to do it in one session but if this is too much, stop after a completed numbered item, never inside one, and say which remain.
