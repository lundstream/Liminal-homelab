# Liminal Homelab: continue the build

Read CLAUDE.md, plan.md, decisions.md, docs/brief.md and docs/brief-amendment.md
before changing anything. They are the full specification. Items 1, 2, 3, 14,
17, 4, 5, 6, 7 and 8 are done.

## Changed order, and two items on hold

The Windows helper and the Proxmox snapshot, backup and restore calls have only
been tested against fakes. The owner will test them against a real Windows
Server guest and a real Proxmox VE node in the coming days. Until then, do not
build on top of them.

Order for this session: 18, 9, 11, 12, 15, 13.

On hold until the owner reports test results: 16 (scheduled script and install
jobs) and 10 (Proxmox host patching). Do not start them. Mark them "on hold,
waiting for real-machine test" in plan.md and update the order table.

Consequences of the hold:
- Item 11 (dashboard) and item 12 (docs) must leave clear, labelled places for
  scheduled jobs and host patching without pretending they exist.
- Item 15 (module boundary) is built now. Item 13 (daily log collection and AI
  analysis) is still the first module. Software installation becomes the
  second module later, when item 16 is built.
- Item 12 must include a short "first real test" guide for the owner:
  enabling OpenSSH on a Windows Server guest, placing the public key in
  administrators_authorized_keys with correct permissions, creating the
  Proxmox role and token, adding both targets, running a connection test,
  inventory, a dry run and then one real patch job on a non-critical guest,
  with what to look for at each step and how to roll back by hand.

## 18. Small additions to work already done

a. Default ring for new containers. Containers do not inherit their host's
   ring, which is correct, but it means nothing is patched until every
   container is assigned by hand. Add an optional per-Docker-host setting,
   off by default: "new containers on this host join ring X". When it is off,
   behaviour is unchanged. The dashboard must show clearly how many targets
   have no ring, because an unassigned target is never patched.
b. Retries after rollback. Confirm, with a test, that when an update is rolled
   back, only that exact version or digest is held back. A newer version or
   digest of the same package or image must be offered normally.
c. First-run guidance. After the first target is added, the UI should lead the
   owner to the next step (assign a ring, run a dry run) instead of leaving an
   empty dashboard.
d. Diagnostics for the coming real test. Make sure a failed step in the
   Windows helper install, a Windows patch job, or a Proxmox snapshot, backup
   or restore call records the exact command or API call, the full error text
   and the exit code in the job log, and that the owner can copy a whole job
   log as text with one click. Secrets must stay out of that text.

## Reminders that apply to everything remaining

- "Liminal" is a working name. No user-visible string contains it as a
  literal; use the brand module. The existing test for this must keep passing.
- Every target and credential belongs to a zone, credentials never cross
  zones, and all access to targets goes through the executor interface. New
  code must not bypass it.
- Managed machines never initiate connections to the core.
- Nothing is changed on a target automatically unless a rollback or restore
  path has been verified first.
- AI output is never executed. Log content is untrusted data.
- No phone-home of any kind.
- Ask before adding a dependency that is not obviously needed. Record every
  non-trivial decision in decisions.md. Update plan.md and CLAUDE.md after
  each numbered item. Commit and push after each item.
- Never run destructive commands against real infrastructure from the
  development environment. Do not install anything on the owner's workstation
  outside the repository folder, and do not change global configuration on it
  without asking first.
- State plainly in the final report what was verified against real systems
  and what was only tested against fakes.

Try to do it in one session but if this is too much, stop after a completed numbered item, never inside one, and say which remain.
