# Plan

The numbered work items from the build brief, in order. Each item leaves the app
runnable and ends with a commit and push. Status values: **done**, **in progress**,
**not started**. "Deferred" lists anything consciously left for later.

| # | Item | Status |
| --- | --- | --- |
| 1 | Skeleton and continuity files | done |
| 2 | Provider contract, credentials store, connection test | done |
| 3 | Inventory | done |
| 4 | State collection | not started |
| 5 | Vulnerability findings | not started |
| 6 | Rings and policy | not started |
| 7 | Patch engine for Linux and Windows guests | not started |
| 8 | Container updates | not started |
| 9 | Notifications and the weekly report | not started |
| 10 | Proxmox host patching | not started |
| 11 | UI | not started |
| 12 | Hardening and docs | not started |
| 13 | Daily log collection and AI analysis | not started |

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

## 4 to 13

Not started. See the build brief for scope; details get filled in here as each item is done.
