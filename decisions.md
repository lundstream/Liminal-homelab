# Decisions

Every non-trivial design decision, with the reason. Newest decisions go at the
end of their section. Numbers are stable; a reversed decision is marked
**superseded** and points to its replacement instead of being deleted.

## Foundation (item 1)

**D-001 One repository, two npm workspaces (`server`, `web`), no shared package.**
The UI imports nothing at runtime from the server. A shared package would need its
own build step or path tricks in both bundlers for little gain; API types are
declared where they are used.

**D-002 Server bundled with esbuild, typechecked with `tsc --noEmit`.**
Bundling avoids ESM file-extension rules in imports and gives one file to run in
the container. Dependencies stay external (`packages: 'external'`), so native or
CommonJS packages load normally. TypeScript resolved to 7.x (the native compiler);
it typechecks this code base without changes.

**D-003 Tests use the Node built-in test runner with tsx.**
No extra test framework dependency. `--test-concurrency=1` because database tests
share one test database.

**D-004 Tests run against real Postgres, not an in-memory fake.**
Job persistence and resume after restart are core promises; testing them against
the real database is the only meaningful check. The dev container creates a
separate `liminal_test` database; each test file resets its schema and runs all
migrations, which also tests the migrations themselves. Docker is required for
tests, consistent with "anything Linux-only runs in containers".

**D-005 Drizzle with `casing: 'snake_case'`; migrations generated per work item and
applied at app start.** Generated SQL is committed, so a reviewer sees each schema
change. Applying at start keeps the update path to "pull, rebuild, restart" (a
database backup runs first; see the update procedure).

**D-006 Passwords hashed with scrypt from `node:crypto` (N=2^17, r=8, p=1).**
Strong and memory-hard without a native dependency such as argon2. Each hash takes
128 MiB, so at most two hashes run at once (semaphore) to keep a login flood from
exhausting memory. Minimum password length is 12.

**D-007 Sessions are random 256-bit tokens in an HttpOnly, SameSite=Strict cookie.**
The database stores only the token's sha256. A session ends after 7 days or after
24 hours unused. Changing the password ends every session.

**D-008 Mutating API calls require an `X-Liminal: 1` header.**
Together with SameSite=Strict this blocks cross-site form posts; a browser cannot
add a custom header cross-origin without a CORS preflight, which the server never
grants.

**D-009 First-run setup needs a setup token.**
Until an admin exists, creating one requires a random token written to the data
directory and the app log. Without it, anything on the LAN that reached the UI
first could claim the instance.

**D-010 Secrets are encrypted with AES-256-GCM; the key file lives outside the
database.** On the VM the key is `/etc/liminal/secret.key` (root-only, mounted
read-only into the container). Each ciphertext is bound to its row through GCM
additional data (for example `credential:<id>`), so a ciphertext copied into
another row does not decrypt. A database backup alone does not reveal secrets.
In development the key is generated in `.dev/secret.key` on first start; in
production a missing key stops the app.

**D-011 HTTPS with a self-signed certificate made by the install script.**
LAN-only does not mean the admin password should cross the network in clear. The
certificate is generated on the VM; the owner can replace it with their own.

**D-012 Ports.** Dev: API 3400, Vite 5400, Postgres 5435 (5432 is already used on
the owner's workstation). Production: container port 8443, published as 443.

**D-013 Postgres 18 (Alpine image), volume at `/var/lib/postgresql`.**
Current major version with the longest support. The 18 images keep data under a
versioned subdirectory, so the volume mounts the parent directory.

**D-014 No router, UI kit or CSS framework in the web app.**
A 60-line history router and hand-written CSS with light/dark tokens cover a dozen
pages. System font stack, so there are no font files or CDNs at all.

**D-015 Runtime dependencies and why each is obviously needed.**
Server: `fastify` (required stack), `@fastify/cookie` (session cookie),
`@fastify/static` (serves the built UI), `drizzle-orm` + `pg` (required stack),
`ssh2` (agentless access to every target type), `nodemailer` (SMTP mail).
Web: `react`, `react-dom` (required stack). Dev: `typescript`, `tsx`, `esbuild`,
`drizzle-kit`, `vite`, `@vitejs/plugin-react`, type packages. Anything beyond this
list gets asked about first.

**D-016 Audit rows store a nullable user id; null means the system acted.**
Actions by the scheduler or job runner are recorded the same way as the owner's,
which keeps "who did this" answerable once there are several users.

**D-017 Background loops can be switched off (`LIMINAL_DISABLE_BACKGROUND=1`).**
Tests and the CLI drive the runner and scheduler directly instead of racing them.

**D-018 Trivy is pinned to v0.76.2 and its tarball checksum is verified in the
Dockerfile.** v0.76.2 (5 November 2026) is the newest release and a security-fix
release (Alpine 3.24.3, x/net, go-jose fixes) that has been public for two weeks.
The SHA-256 values for the amd64 and arm64 tarballs are copied from the release's
`trivy_0.76.2_checksums.txt` into the Dockerfile, so a later change to the
published asset fails the build instead of shipping. Trivy's March 2026 release
compromise (v0.69.4 was pulled) is the reason the version is pinned, not floating,
and the reason upgrades are a deliberate edit to two lines here and in the
Dockerfile.

## Providers, credentials and connections (item 2)

**D-019 One provider contract for every target type** (`server/src/providers/types.ts`):
`testConnection`, `discover`, `getState`, `collectLogs`, `prepareSafetyNet`,
`applyUpdates`, `healthCheck`, `rollback`. Core code builds an `Access` object
(target, decrypted credential, pinned identities, and for guests the hypervisor
placement) and calls the provider; it never opens a connection itself. Methods
whose work item is not built yet throw `NotImplementedYet`. `testConnection` is the
one addition to the seven methods the brief names; it is needed before any target
can be trusted.

**D-020 Guests reach their hypervisor through `GuestPlacement.ops`, not directly.**
A Linux or Windows guest's safety net is a Proxmox snapshot. Rather than letting
the Linux provider call the Proxmox API, core resolves the guest's node and VM id
and hands the guest provider a narrow `HypervisorOps` interface implemented by the
Proxmox provider. The guest provider decides what to do; the hypervisor provider
decides how.

**D-021 Trust on first use, confirmed by the owner, stored per host and port.**
The first connection to an SSH host or a Proxmox API stops with the observed
fingerprint; the owner compares it and confirms. A changed fingerprint stops every
connection until it is confirmed again, with a warning that it may be an attack.
Pins live in `trusted_identities` keyed by (kind, host, port), not on the target,
because one Proxmox target exposes several nodes. Confirming is audited.

**D-022 Proxmox TLS is verified by certificate fingerprint on our own TLS socket.**
Proxmox ships a self-signed cluster CA, so normal CA verification fails. Disabling
verification would send the API token to anyone in the middle. Liminal opens the
TLS connection itself, checks the SHA-256 fingerprint after the handshake, and
only then sends the HTTP request (with the token) over that socket. A renewed
certificate needs one confirmation.

**D-023 SSH keys only; Liminal can generate them.** No password authentication for
targets. Generating an ed25519 key inside Liminal means the private key never
exists anywhere else; the UI shows the public key to paste into `authorized_keys`.
Pasted keys are parsed and their fingerprint shown, so a wrong paste fails at save
time, not at the first patch.

**D-024 Docker Engine API over SSH without the docker CLI on Liminal.** Liminal
opens an SSH stream-local forward to `/var/run/docker.sock` and speaks HTTP over it;
if the server forbids stream-local forwarding it falls back to
`docker system dial-stdio` (what `docker -H ssh://` does). The API version is
negotiated down to the daemon's and capped at the newest version tested.

**D-025 PowerShell scripts travel on stdin behind a short encoded bootstrap.**
Windows OpenSSH runs commands through cmd.exe (8191-character limit) and quoting
PowerShell through cmd is fragile. A fixed `-EncodedCommand` bootstrap sets UTF-8
and executes whatever arrives on stdin, so scripts of any length run unchanged.
JSON results are printed after a marker line so module banners cannot break parsing.

**D-026 Connection tests check privileges, not only reachability.** Linux: root or
passwordless sudo and a supported package manager. Windows: administrator, Windows
Update service not disabled, ScheduledTasks module present, domain controller role
flagged. Docker: the socket answers and containers can be listed. Proxmox: token
accepted, every required privilege present on `/` (`/access/permissions`), nodes
visible, then SSH to the node with root or sudo. A missing required privilege fails
the test; optional ones are warnings.

**D-027 Fake providers are selected by address in development only.** With
`LIMINAL_DEV_FAKES=1` (refused in production), addresses starting with `fake:` use
the in-memory `FakeWorld`. Tests use a registry where every target is fake. This
keeps one code path for core logic while letting the UI and the job engine run
without machines.

**D-028 Errors are logged through `errorMessage()`, never as raw objects.** Drizzle
puts query parameters in its error messages; logging them could leak secrets
(found during item 2 when a failed insert logged a sealed credential). Database
errors log only the database's own message.

**D-029 A dev-only sshd container is the real Linux target for integration tests.**
`deploy/dev/test-target` (Debian, sshd, passwordless sudo) runs under the compose
profile `targets` on port 2222. `LIMINAL_IT_SSH=1 npm test` runs the real Linux
provider against it. It exercised host key trust, the probe, and a changed host
key.

## Inventory (item 3)

**D-030 HTTP over a provided stream never passes `agent: false`.** Found by the
Docker integration test: with `agent: false`, Node's `http.request` ignores
`createConnection` and opens a plain TCP connection to `localhost:80`. The
Proxmox client uses the same helper, so the API token would have gone in clear
text to whatever listened on port 80 of the Liminal host. The helper now omits
`agent` and destroys the request if the socket it gets is not the stream it was
given; a unit test asserts the request travels over the provided stream.

**D-031 Inventory items are keyed by (discovering target, kind, external id).**
Guests use their VM id (unique in a cluster, stable across migration; the parent
node is updated). Containers use their name, which survives a recreate, unlike
the container id. Items are never deleted by discovery: a missing item gets
`vanishedAt`, a returning one has it cleared, and only the owner can remove a
vanished item. A failed discovery changes nothing, so a down API cannot make
the whole homelab "vanish".

**D-032 Everything discovered starts flagged as new.** New items stay flagged
until the owner acknowledges them or gives them a ring (item 6). Nothing is
patched automatically without a ring, so a new guest or container is never
silently added to automatic patching.

**D-033 Guests are linked to targets by IP first, then host name, never on a
tie.** A target's address is compared with the guest's IP addresses (guest agent
for VMs, interfaces for LXC, static config as fallback), then the short host name
of the address or of the name the target reported is compared with the guest
name. Templates and vanished guests never match. Two candidates mean no link and
a note in the UI; the owner can link by hand, which turns automatic matching off
for that target. One guest can hold several targets (a Linux target and a Docker
target for the same VM).

**D-034 A small scheduler with persisted run times, not a cron library.**
Periodic tasks (rediscovery now, state collection and reports later) store their
last run in the settings table, so a restart neither re-runs everything nor
forgets an overdue task. Intervals are read from settings on every tick. User
schedules for jobs (item 16) are a separate, richer mechanism.

**D-035 A Docker-in-Docker host with sshd is the real Docker target in
development** (`deploy/dev/docker-target`, port 2223). It is isolated from the
workstation's own Docker, so container updates (item 8) can be exercised without
touching anything real. Its Alpine sshd refuses stream-local forwarding, so it
exercises the `dial-stdio` fallback; the socket forward is the normal path on
Debian hosts.

## Working name (item 14)

**D-036 The visible product name comes from `brand.json`, through one brand
module per side.** "Liminal" and "Liminal Homelab" are working names (another
company sells security software under that name). `brand.json` (name, short name,
vendor "PostLiminal Systems", URL) feeds `server/src/brand.ts`, `web/src/brand.ts`,
the `%BRAND_NAME%` placeholder in `web/index.html` (a small Vite plugin) and
`deploy/lib/brand.sh` for scripts. Both bundles embed it at build time, so the
running app needs no extra file. `server/src/brand.test.ts` scans user-facing
source (server, web, deploy scripts; comments and tests excluded) and fails on a
literal name outside the brand modules. Prose documentation keeps the name as
text and is updated by search at a rebrand (docs/rebrand.md); the brief files are
historical and never rewritten. Visual identity is plain text: the "L" mark was
replaced by a neutral check-mark favicon and the header shows the short name as text.

**D-037 Internal identifiers keep the codename "liminal" and are never renamed.**
The `LIMINAL_` environment prefix, `/etc/liminal`, `/opt/liminal-homelab`, the
database, role and test database names, compose project and image names, the
`homelab.liminal.self` label, the `X-Liminal` header, the `liminal_session`
cookie, the `liminal-theme` storage key, npm package names, the PowerShell output
marker, Windows helper names and SSH key comments. Users do not normally see them;
renaming them would break existing installations (env files, paths, database,
browser sessions, labels on running containers) for no gain. The complete list is
in docs/rebrand.md, and the brand test allows exactly `X-Liminal` and `LIMINAL_*`
in user-facing source.
