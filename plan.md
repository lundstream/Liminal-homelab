# Plan

The numbered work items from the build brief, in order. Each item leaves the app
runnable and ends with a commit and push. Status values: **done**, **in progress**,
**not started**. "Deferred" lists anything consciously left for later.

| # | Item | Status |
| --- | --- | --- |
| 1 | Skeleton and continuity files | done |
| 2 | Provider contract, credentials store, connection test | not started |
| 3 | Inventory | not started |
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

## 2 to 13

Not started. See the build brief for scope; details get filled in here as each item is done.
