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

## Zones, executors and the trust model (item 17)

**D-038 Zones exist from the start and stay invisible until there are two.** Every
target and credential has a zone. The zones migration creates `Default` (fixed id
`00000000-0000-4000-8000-000000000001`) and moves existing rows into it; the
temporary column defaults are dropped so code always names a zone. With one zone
the UI shows nothing about zones except one short "Segmentation" section in
Settings, which is where a second zone is created (it has to live somewhere).
After that, zone columns, selects and "Move" actions appear on targets and
credentials (rings and job history follow in items 6 and 7).

**D-039 One enforcement point for "credentials never cross zones".**
`credentialForUse` in `services/credentials.ts` is the only function that returns
secret material. It compares the credential's zone with the target's on every
call and throws `ZoneViolation` (and writes `zone.violation_blocked` to the audit
log) on a mismatch. There is no setting to disable it. Saving a target with a
credential from another zone is also refused, but that is convenience; the
use-time check is the guarantee, and a test forces a crossed binding into the
database to prove it.

**D-040 All target access goes through the zone's executor.** `ExecutorRegistry`
maps a zone to its executor by the executor id stored on the zone. The core
executor (`executors/core.ts`) is the only code that resolves credentials and
calls providers. `AppContext` has no provider or transport handle at all;
`index.ts`, the composition root, builds the core executor from the provider
registry. Executors receive a `TargetRef` (target, zone, credential ids), never
secrets. Two tests keep it that way: a recording executor serves a zone and must
see every test and discovery while the core providers see nothing, and an import
test fails if any module outside `executors/`, `providers/` and `transport/`
imports providers, transports or `credentialForUse`.

**D-041 Generated SSH keys are per target by default, and generation belongs to
the executor.** Adding a target offers "New key for this target" first; a shared
key is a deliberate choice. Key generation is an executor method, which returns
the private half only when that executor wants the core to store it. The
credential row records `secretHolder` and its `secret` column is nullable, so a
later relay can generate keys whose private half never reaches the core.

**D-042 Moving between zones breaks bindings and needs a new test.** Moving a
target clears its credentials (unless replacements from the new zone are given),
sets status `unknown` and clears `lastOkAt`, so discovery and jobs skip it until a
connection test passes again. Moving a credential clears it from every target that
used it. `targets.credential_id` became nullable for this; a target without a
credential fails its test with a plain message. Both moves are audited with user,
old and new zone.

**D-043 Managed machines never initiate connections to the core.** The only
inbound connections the core accepts are the admin web UI and, in a later version,
enrolled relays over mutual TLS. No feature may require a target to reach the
core: the Windows helper (item 7) has no network access of its own, results are
pulled by the core, and nothing listens for targets.

**D-044 Pinned host identities stay global, not per zone.** A host key or TLS
fingerprint is a property of the machine at that address, not of a zone, and
moving a target between zones does not change it. They stay keyed by host and
port (D-021).

**D-045 Correlated subqueries are written with explicit table qualifiers.** Drizzle
renders column references inside a `sql` subquery without their table, so
`${targets.zoneId} = ${zones.id}` became `"zone_id" = "id"` and compared against
the subquery's own table. Zone counts and the credentials' "Used by" count (since
item 2) were always 0. Found by the item 17 tests; fixed with qualified SQL, and a
test now checks the counts.

**D-046 The audit log records zone and executor.** `audit_log` has `zone_id` and
`executor` columns; target tests, discovery and zone moves fill them. Job steps
(item 7) record both per step, and a job that selects targets in several zones is
split into one part per zone, each run by that zone's executor.

## State collection (item 4)

**D-047 Linux pending updates come from a simulated `apt-get dist-upgrade`.**
`apt list --upgradable` misses packages an upgrade would newly install (new kernels)
or remove. The simulation (`apt-get -s dist-upgrade`, no root needed with
`Debug::NoLocking`) lists exactly what a patch run will change, and its origin
field says whether each package comes from a `-security` archive. Removals are
kept so item 10 can check the running kernel stays installed. dnf uses
`check-update` joined with `updateinfo list --security` (advisory and severity).

**D-048 Package lists and registries are refreshed less often than state is
read.** State is collected every 60 minutes, but `apt-get update` / `dnf --refresh`
runs at most every 6 hours and registry digests are asked for at most every 6
hours (settings `state.refreshHours`, `state.registryCheckHours`). The registry
limit protects against Docker Hub's anonymous pull limits. The core decides when
and stamps the times with its own clock; between checks the last registry answer
is reused for an unchanged running image.

**D-049 Reboot required = flag file, dnf's verdict, or a newer installed kernel.**
Debian does not always create `/var/run/reboot-required`, so a kernel in /boot
newer than the running one also counts. LXC guests have no kernels in /boot and
rely on the flag file.

**D-050 Registry digests are fetched through the Docker daemon.** `GET
/distribution/{ref}/json` on the Docker host returns the digest the registry serves
for the tag, using the host's own registry credentials. Liminal needs no registry
client and no registry secrets. The comparison is against the image's RepoDigest
for the same repository; locally built images have none and are reported as
"not checked".

**D-051 End-of-life data is a static table in the code** (`server/src/lib/eol.ts`),
reviewed when releases change. No network lookups (no cloud dependency). Dates are
the end of free security support: Debian including community LTS, Ubuntu standard
support (not paid ESM), Windows Server extended support. Unknown systems are
reported as "no end-of-life data" instead of guessed.

**D-052 Every pending update has a first-seen date.** `pending_updates` holds one
row per (target, subject, package or KB or container, new version). Ring delays and
deadlines (item 6) count from `firstSeenAt`. A newer version of the same package is
a new row with a new date. Updates no longer reported are resolved; a failed
collection resolves nothing. An update that comes back (after a rollback) reopens
its row and keeps its original first-seen date, so its deadline does not restart.

**D-053 The Windows Update Agent API is searched over SSH; installing waits for
the helper.** Searching (`IUpdateSearcher.Search`) works from a remote session and
returns KB, MSRC severity, categories and CVE ids. Installing does not work from a
remote session, which is what the permanent helper of item 7 is for.

## Vulnerability findings (item 5)

**D-054 The scanner is an interface; Trivy 0.76.2 is the implementation, and a
version mismatch refuses to scan.** `VulnScanner` (`server/src/scanner/types.ts`)
has one implementation, `TrivyScanner`. The version and checksum are pinned in the
Dockerfile (D-018); at run time the scanner reports its version and scans are
refused with a clear error if it differs from `PINNED_TRIVY_VERSION`, so an
unreviewed binary never produces findings. In development the same pinned binary
runs from the production image through `docker run` (`LIMINAL_TRIVY_PATH`).

**D-055 Images are scanned from the registry by digest, in the core.** Trivy is
given `registry/repository@sha256:...` of the running image (`--image-src remote`)
and the Docker host's platform. Nothing is pulled onto Docker hosts and no target
is contacted, so scanning does not go through an executor. Each digest is scanned
at most once per 24 hours (`image_scans`), and the result is mapped to every
container running it. Images without a registry digest (local builds) and
private-registry images are reported as not scanned rather than guessed. A future
relay could take over scanning for images only reachable inside its zone.

**D-056 Host findings come from pending security updates, not from a second
scanner.** As the brief requires, the package manager is the primary signal for
hosts. Windows Update supplies CVE ids (one finding per CVE, package = KB); dnf
supplies advisories with severity; apt supplies neither, so the finding is the
security update itself (`security-update:<package>`). Every host finding has a
fix available by construction. Scanning installed host packages for unfixed CVEs
(for example Trivy on a copy of the dpkg database) is a possible later addition.

**D-057 One severity scale.** Trivy's CRITICAL/HIGH/MEDIUM/LOW/UNKNOWN; MSRC and
Red Hat "Important" map to HIGH and "Moderate" to MEDIUM. apt security updates
carry no severity and show as UNKNOWN rather than an invented one.

**D-058 Only findings without a fix can be acknowledged.** A reason of at least a
few words is required and stored with the user id; a review date is optional. An
acknowledged finding leaves the open view until its review date, then returns as
"due for review" (the weekly mail lists these, item 9). A finding with a fix is
handled by patching or by excluding the target from its ring with a reason (item
6), not by acknowledging it. Findings are never deleted: resolved ones keep their
resolved date, and a finding that reappears is reopened with its original
first-seen date and acknowledgement.

## Rings and policy (item 6)

**D-059 Default rings.** Test: delay 0 (on release), deadline 3 days, every day
02:00 for 3 hours, automatic. Standard: delay 3, deadline 10, every day 03:00 for
3 hours, automatic. Critical: delay 7, deadline 14, Sunday 03:00 for 4 hours,
automatic. Hypervisor: delay 7, deadline 30, Sunday 05:00 for 3 hours, approve,
sort order last. The deadlines leave room for at least two windows after the
delay. They are seeded once (a `state:rings.seeded` flag), so deleting or renaming
them sticks across restarts; they come from `DEFAULT_RINGS` in
`server/src/policy/policy.ts`, the same definition the tests check.

**D-060 Delay and deadline count from the first-seen date of each update.**
Liminal cannot know an update's release date reliably for every package manager,
but it knows when it first saw it (D-052). A subject is "waiting" until its
earliest update passes the delay, "due" once any update has, and "overdue" when
any update is past its deadline. Windows are in the server's local time (`TZ` in
the compose file) and may run past midnight.

**D-061 Policy is a pure function; the job engine consumes it.** `evaluate()`
takes a ring, the exclusion flag, pending updates and the time, and returns the
status, due/waiting/overdue updates, the next window and whether approval is
needed. It touches no database or target, which keeps it unit-testable and lets
the general job engine (item 7) use the same rule for every job type.

**D-062 Containers have their own ring and never inherit one.** The brief requires
that new items are never silently added to automatic patching. If containers
inherited the Docker host's ring, every new container would be. So a container
starts with no ring; giving it one also clears its "new" flag. A Docker host
target takes no ring of its own. Liminal's own containers cannot get a ring at all.

**D-063 Rings can be limited to a zone.** A ring with a zone accepts only
subjects from that zone; a ring without one (all defaults) serves every zone. The
zone column and selector appear only once a second zone exists (D-038).

**D-064 Exclusion needs a written reason** and overrides the ring: an excluded
target or container is never patched automatically and its updates stay pending
and visible. "Hypervisor last" is enforced by ordering (sort order, later window)
and, in item 7, by not running a host job while guest jobs on the same node run.

## Job engine and guest patching (item 7)

**D-065 Provider contract additions for patching.** Besides the brief's seven
methods and `testConnection`: `preflight` (target-specific checks: free disk,
package lock, the Windows helper, the safety-net possibility), `reboot`, `probe`
(up and uptime, to see that a reboot really happened), the optional
`hypervisorOps` (Proxmox: snapshot, backup, restore, power) and the optional
`maintenance` (owner actions such as installing the Windows helper). Each goes
through the executor like every other call.

**D-066 A general job engine; patching is one job type.** A job type declares its
steps (`StepDef`: key, title, `when`, `inDryRun`, `onError`, `run`) and how to
derive the final status. The engine persists jobs, steps and log lines, records the
zone and executor on every step, and lets a step return `done`, `skip` or
`wait(ms)`. `StopJob` ends a job as "stopped" with an event (the owner must
decide); other errors fail the job, unless the step says `onError: 'continue'`, which
records the error in the memo so later steps (rollback) can react. One job per
target, so a selection across zones is split per zone by construction.

**D-067 Leases and resume.** The runner claims a runnable job with `FOR UPDATE SKIP
LOCKED` and a 5-minute lease, extended every 30 seconds while a step runs. After a
crash or restart the lease expires and any runner resumes the job at the step it was
in, with `attempt` raised; steps are written to be resumable (the memo records what
was started, so nothing is done twice: snapshots, detached package runs, helper
jobs and reboots are all keyed in the memo). A waiting job holds no lease.

**D-068 One job per Proxmox node at a time.** Jobs carry a node key (Proxmox target
and node of the guest). A job is not claimed while another started job with the same
key is running or waiting (for example rebooting). Jobs that have not started never
block others.

**D-069 Safety net: snapshot, else a verified backup, else stop.** A Proxmox
snapshot without RAM state, checked to exist afterwards. If the storage cannot
snapshot (`/feature?feature=snapshot`), a vzdump backup to the configured storage
(PBS first); it counts only if the task ended OK and the backup is found on the
storage. If neither works the job stops before changing anything and the owner is
told. Rolling back from a backup restores it over the guest (`force`), which is the
restore path the product's one rule asks to verify; the owner is notified as for any
rollback.

**D-070 The backup server is never its own safety net.** A guest recognised as PBS
(role "pbs", a pending `proxmox-backup-server` package, or its name) may only use a
snapshot; without one its job stops.

**D-071 Domain controllers.** Snapshot rollback is acceptable for a single DC on
Proxmox, which exposes VM-GenerationID, so the DC detects the rollback and protects
its database. When the connection test reports another DC in the same domain among
the targets, a failed DC is not rolled back automatically (USN rollback risk): the
job stops, keeps the snapshot, and asks the owner.

**D-072 The first job against a target is a dry run.** Policy creates a dry run the
first time a target is due; manual jobs default to a dry run until one succeeded. A
dry run runs only preflight and writes the exact plan (updates, safety net, apply,
reboot, health checks, what happens on failure); nothing changes on the target. The
real job follows in the same window.

**D-073 Policy jobs run inside their ring's window.** The planner runs every 5
minutes and creates a job when a subject is due and its window is open; the job ends
with the window (`notAfter`), and a job that did not start in time is cancelled and
recreated next window. Approve mode creates the job waiting for approval and emits
"approval needed"; approving schedules it for the next window, or now.

**D-074 A rolled-back version is not retried automatically.** After a rollback the
planner waits until a newer update appears; the owner can still start a job by hand.
A stopped job (no safety net, failed preflight) is retried in the next window, so
fixing the cause is enough.

**D-075 Snapshots never stay forever.** Each safety net is recorded with an expiry:
24 hours after success (setting), 7 days after a failure or rollback. A cleanup task
deletes expired snapshots through the hypervisor, never while a job on that target
is active, and records failures for retry. Backups taken as a safety net are left to
the storage's own retention (PBS prune), like any other backup.

**D-076 Linux long work runs detached on the target.** The upgrade runs as a
transient systemd unit (`systemd-run`, output in the journal) where systemd runs, and
under `setsid` with a log file otherwise (LXC without systemd, the dev container).
The exit code lands in `/var/lib/liminal-jobs/<key>/rc`; the app polls it, so an SSH
disconnect or an app restart does not interrupt the upgrade. Apply is
`apt-get dist-upgrade` with `--force-confdef --force-confold` (keep local config
files) or `dnf upgrade --refresh`.

**D-077 The Windows helper replaces the one-time task (amendment).** An on-demand
scheduled task `\Liminal\LiminalHelper` running as SYSTEM, a runner script, and
`C:\ProgramData\LiminalHelper\{bin,inbox,running,done,logs}` writable only by
SYSTEM and Administrators (set by SID, so it works on Swedish or any other Windows).
Anyone who can write to those folders can run code as SYSTEM; that is the reason for
the ACL. No listener, no outbound connections, no stored credentials. Job files are
transport-neutral JSON (id, type, payload, attachment checksum, timeout, expected
exit codes), so a later relay or a client fetching them over HTTPS can deliver the
same files. Each job writes a text log and a JSON-lines log; old logs are pruned.
The runner resumes jobs left in `running` after a reboot; the app keeps the job id
in the memo and resumes polling after its own restart. The app installs or updates
the helper over SSH only when the owner clicks Install after seeing the scripts;
standalone install and uninstall scripts are in `deploy/windows/helper/`.

**D-078 Health checks by default.** Reachable; every service that ran before the
update still runs (Windows: automatic services, minus a list of services that stop
on their own); no newly failed systemd units. Plus the owner's TCP, HTTP and command
checks (TCP and HTTP from the executor, commands on the target). A failing check is
retried up to three times a minute apart before it counts, because services settle
after a reboot.

**D-079 The engine emits events; the notifier mails them.** Rollbacks, stopped jobs
(safety net, preflight, DC refusal), failures and approvals are rows in `events`.
Item 9 sends them, so the engine does not depend on SMTP.

## Container updates (item 8)

**D-080 One job per container, through the same engine.** A container update is a
job type (`container_update`) with the standard chain: preflight, safety net, update,
health check, restore on failure, re-check, cleanup. Jobs of one Docker host share a
node key, so its containers update one at a time; the planner creates them as one
batch (group) per host and window.

**D-081 The safety net of a container is its recorded configuration and image.**
The full `inspect` output and the running image id are stored in the job memo before
anything changes. For a plain container the old container is stopped and kept
(renamed `<name>-liminal-old`) until the new one is healthy; restoring brings it
back exactly. If it is gone, the container is recreated from the recorded
configuration on the recorded image. Verified against a real Docker host (env,
labels and restart policy kept; restore lands on the recorded image).

**D-082 Recreating with identical configuration strips the old image's defaults.**
`Config` from `inspect` includes values the old image supplied (Env, Cmd,
Entrypoint, labels, healthcheck). Copying them would pin the old image's defaults
onto the new image, so values equal to the old image's defaults are removed and the
new image's defaults apply; everything the owner set stays. Extra networks are
connected after create, which older API versions require.

**D-083 Compose-managed containers go through their compose project.** For a
container with compose labels, the app runs `docker compose -p <project> -f <files>
pull <service>` and `up -d --no-deps <service>` in the project's working directory
on the host. Rollback retags the recorded image id to the service's image tag and
runs `up -d --no-deps --pull never`, so compose recreates the service on the old
image without editing the compose files.

**D-084 Rollback does not undo volume data, and the UI says so.** The update
dialog, the job plan and the rollback mail all state it. A per-host option takes a
snapshot of the Docker host VM before each batch (first job of the group) as a
manual fallback; it is recorded and cleaned up like any other safety-net snapshot.

**D-085 The app's own containers are never updated this way.** Containers labelled
`homelab.liminal.self=true` (set in the production compose file) cannot get a ring
and are refused in preflight; the app is updated with its own procedure
(`deploy/update.sh`, item 12). A digest that was rolled back is not tried again
automatically; a newer digest is.

## Item 18: small additions to work already done

**D-086 A default ring for new containers is a per-Docker-host setting, off by
default.** `settings.newContainerRingId` on a Docker host target. When set, a
container seen for the first time on that host gets that ring at discovery (the
app's own containers never do); existing containers keep theirs; the discovery
summary and audit entry count how many were placed. The ring must exist and, if it
is limited to a zone, be in the host's zone. Unset (the default) behaves exactly as
before: no ring, listed but never patched automatically. The overview shows, at all
times, how many Linux/Windows targets and containers have no ring; excluded ones
and the app's own containers do not count, since they are deliberately out.

**D-087 After a rollback the exact version is held, not the package.** A rollback
marks the pending-update rows the job tried (`pending_updates.held_at`,
`held_by_job_id`): name plus exact version, or container plus registry digest. A
newer version or digest is a different row and is offered normally; the policy
shows `held back` when only held versions remain. Enforcement on the target:
apt gets `/etc/apt/preferences.d/liminal-holds` with `Pin-Priority: -1` per held
version, rewritten before every upgrade and removed when nothing is held (verified
on the dev Debian 13 container: real apt shows the held version at priority -1 and
accepts the file); dnf gets `--exclude=name-version` (unit-tested only); Windows
passes the KBs the job may install to the helper (fake-tested only). Because the
helper reads an empty list as "everything", a job whose only non-held updates have
no KB number installs nothing rather than risk the held KB. The owner can release a
hold under the target's pending updates ("Offer again", audited). This replaces the
planner's earlier "the last job rolled back, do not retry" check, which blocked
newer versions too.

**D-088 First-run guidance is computed, never stored.** `GET /api/onboarding`
derives five steps from the data (a target that connects, the Proxmox node, guests
linked to their VMs, rings, a successful dry run) and names the next one. The
overview shows them as a checklist until all are done (the owner can hide it in
that browser); after a successful connection test the dialog shows the next step
with a button (assign rings, or start a dry run of a target that never had one). A
homelab with only Docker hosts can complete it.

**D-089 The Windows helper install is a job.** It was a request that returned a
result; a failure showed one shortened line. Now it is job type `windows_helper`
(check, install, verify against the bundled version), started by the owner, refused
while the target has another active job, and every step and error is in a job log.
Provider maintenance actions take an optional job IO for this. It changes nothing
about what is installed (items 16 and 10 are on hold).

**D-090 Every PowerShell call has a label, and a failure carries everything.**
`PowerShellError` holds the label ("Windows helper: install"), the command form
(the fixed `powershell.exe ... -EncodedCommand` bootstrap, script on stdin), the
exit code or signal, and stderr and stdout (each bounded at 6000 characters with
the remainder counted). Helper job submission, polling and task start use checked
calls; a repeated poll error is logged in full once, then as a short line. A failed
Windows Update names the helper job id, the exit code, the failed updates and the
log and result files on the target.

**D-091 Proxmox calls are traced into the job log.** While a guest's safety net,
preflight or rollback runs, the API client writes one line per call (method, path,
parameters with anything that looks like a secret replaced) and the HTTP status of
each answer; task polling is left out. A failed call reports the call, the HTTP
status and reason, and the response body; a failed task reports its UPID, exit
status and the last 60 lines of its task log; a failed backup stops the job with
the last 40 lines of the vzdump log. Tested against a stub of the API, not a real
node.

**D-092 Secrets are redacted when a log line is written and again on export.**
`redactSecrets` removes private key blocks, `PVEAPIToken=` values, Authorization
headers, bearer tokens, `password=`/`secret=`/`token_secret=`-style assignments and
API keys. It runs on every job log line and step error before they are stored, and
over the whole text of `GET /api/jobs/:id/log.txt` (job header, plan, steps with
errors, every log line). The job page copies that text with one click (Clipboard
API, or a hidden textarea on plain HTTP where the API does not exist, or a dialog
to copy by hand if the browser refuses) and offers it as a download. Job summaries
keep only the first line of an error; the full text stays in the error.

## Notifications and the weekly report (item 9)

**D-093 Dependencies are pinned to exact releases at least two weeks old.** The
lockfile had resolved `nodemailer` (^10.6.1, D-015) to a release published the same
day. A same-day release of a widely used package is the window in which a hijacked
publish does its damage, and nothing used the package yet, so it is now pinned to
exactly 10.3.1 (published 2026-10-29). New dependencies and version bumps follow the
same rule: an exact version, published at least two weeks earlier. The dev mail
server image is pinned the same way (`axllent/mailpit:v1.33.0`). `npm audit` reports
only the known esbuild advisory inside the dev-only drizzle-kit.

**D-094 Mail settings live in one settings row; the password is sealed.** Host,
port, security (`tls` = implicit TLS, `starttls` = required STARTTLS, `none` = no
TLS for a LAN relay), user, sender, recipients and the app address used for links.
The password is sealed with the app key, bound to `setting:mail.smtp`, and the API
only reports whether one is set; saving without a password keeps it. Certificate
verification is on by default and can be turned off for a LAN relay with its own
certificate; `none` with a login shows a warning. One SMTP connection per mail
(mail is rare), plain text only, an `Auto-Submitted` header, file and URL access
turned off in the mail composer, bodies passed through `redactSecrets`. SMTP errors
become a sentence with the server's answer (refused, timeout, DNS, certificate,
security mode not matching the port, wrong login, refused address); checked against
a real SMTP server.

**D-095 What is mailed at once, and what happens when mail fails.** The brief's
list: rollback performed, job stopped because the safety net failed (plus the
domain-controller rule, which stops a job for the same reason: no safe rollback),
approval needed, target unreachable longer than the set time, deadline missed.
Other failed or stopped jobs are in the weekly mail, or mailed at once if the owner
turns that on. Events of one kind found in the same run go out as one mail. A failed
send is retried after 1, 2, 4, 8 and 16 minutes, then given up, logged and shown as
failed under Settings. While mail is not set up or turned off, events are marked
`mail off` and never mailed later, so setting up mail does not send a backlog.

**D-096 Unreachable means state collection has failed for longer than the set
time.** State collection already reaches every target hourly; a target whose
collection has failed since its last success for more than `notify.unreachableHours`
(default 4) gets one event per outage (the dedupe key holds the time of the last
success). No separate probe loop: it would add connections without telling the
owner more.

**D-097 A deadline is missed when the policy says overdue.** One event per subject
(target or container) and earliest deadline, saying why it is late: approval mode,
or the next window.

**D-098 The weekly summary.** Sent on a set day and hour in server time (the same
clock as maintenance windows), covering the seven days before that moment: needs
attention now (approvals waiting, unreachable targets, held-back versions), rolled
back, failed or stopped, patched, open findings with a fix (counted by severity, the
first 15 listed), acknowledged findings whose review date has passed, and what has
no ring. When nothing needs attention it is a few lines that say so (`Weekly: all
fine`). The first slot after install is not sent (no mail about a week the app did
not watch), a slot more than two days late is skipped, a failed send is retried
every 15 minutes. Settings has a preview and a send-now button.

**D-099 Real SMTP in development.** `docker-compose.dev.yml` has a mailpit service
(profile `mail`) with STARTTLS on a generated self-signed certificate and one login;
`LIMINAL_IT_SMTP=1` runs the real-SMTP test (delivery with STARTTLS and AUTH, the
error text of each usual mistake, and an event mailed end to end).

## UI (item 11)

**D-100 The overview starts with one verdict, computed by the server.**
`GET /api/status` returns "on plan" or the list of things that need the owner, each
with a severity, one line of detail and where to look. Critical: updates rolled back
or jobs failed or stopped in the last seven days and not followed by a successful job
of the same kind on the same target; targets that cannot be reached (connection test
or state collection). Warning: jobs waiting for approval, past the deadline, versions
held back, guests without a safety net (not linked to a VM), targets or containers
without a ring, critical or high findings with a fix, acknowledged findings due for
review, systems past end of life, mail not set up. On plan means none of these;
medium and low findings and newly discovered items are shown on their own pages and
do not break it. Under the verdict, one line of facts (targets, containers, up to
date, waiting, due and the next window, running jobs, when state was last checked,
the last patch job). An empty install says there is nothing to watch yet. The
first-run checklist (D-088) follows while it applies, then the inventory tree.

**D-101 What is on hold is labelled, never pretended.** Scheduled jobs (item 16) and
Proxmox host patching (item 10) appear only as "not in this version": a dashed card
at the end of the overview, a line under the job list, a muted label on each Proxmox
node in the tree (its updates are shown, not applied), and notes on the settings
page. No disabled buttons, empty pages or settings for them.

**D-102 Settings in three tabs.** Mail and notifications; patching and schedules
(safety-net retention, backup storage, jobs at the same time, and every interval,
each with its allowed range and default, refused with a readable message outside
it); account and segmentation. Intervals apply on the scheduler's next tick; jobs
at the same time after a restart, which the page says. Checked in both themes and
at 390 px width: no horizontal page scroll, wide tables scroll inside their card.

## Hardening and docs (item 12)

**D-103 Sign-in is rate limited in memory.** Failed sign-ins are counted per client
address (5 in 15 minutes) and per user name (10 in 15 minutes, against guessing from
many addresses); past either limit, attempts are refused with 429 and Retry-After
before the password is checked, until the window ends. A successful sign-in clears
both counts. Setup-token attempts (10 per address) and the current-password check of
a password change (5 per user) are limited the same way. Failures are audited, the
one that reaches a limit marked as such. In memory, not in the database: a restart
clears it, and only the owner can restart the app; that is also the documented way
out for an owner who locked themselves out. No new dependency.

**D-104 Every successful change leaves an audit entry with its user.** Routes and
services write specific entries (what changed, on what, in which zone, through
which executor). As a backstop, a mutating request that succeeded without writing
one gets a generic `api.<method>` entry naming the route, its parameters, the user
and the address; whether one was written is judged by audit rows of that user or
address since the request began, so background tasks writing in between do not
hide a gap. Settings has an audit log viewer: newest first, filter by kind, 100 at
a time. No secret is ever passed to `audit()` (the mail settings record only
whether the password changed).

**D-105 Installation is in place, from the cloned repository.** `deploy/install.sh`
(Debian 12 or 13, as root) installs Docker Engine and the compose plugin from
Docker's apt repository, creates `/etc/liminal/secret.key` and a self-signed TLS
certificate (host name, host addresses and localhost as names, 825 days), writes
`.env` (a random database password, the VM's time zone, which maintenance windows
use, the HTTPS port), builds and starts the stack, waits for `/api/health`,
installs a daily backup timer and prints the address, the certificate fingerprint
and the setup token. It never replaces a key, certificate or `.env` that exists,
so it can run again. The key files are owned by uid 1000 (the container's `node`
user, which reads them through read-only mounts) with mode 0400; on the dedicated VM
the brief asks for, uid 1000 is the administrator's own account. `deploy/update.sh`
is the update path: backup, rebuild, restart (migrations run at start), wait, print
old and new version.

**D-106 Backups are pg_dump files next to the app; the key is never in them.**
`deploy/backup.sh` streams `pg_dump -Fc` out of the database container, checks the
file with `pg_restore --list`, and keeps the newest 14 (`KEEP`). `deploy/restore.sh`
needs `--yes`, checks the file first, stops the app, drops and recreates the
database, restores, starts the app and waits for it. docs/backup-restore.md covers
keeping the key and the backups off the VM, moving to a new VM, and what a lost key
means (credentials entered again).

**D-107 Documentation for the owner.** README (what it does, requirements, install
on a fresh Debian VM, first sign-in, update, backup, where things are), setup
guides per target type (Proxmox, Linux, Windows, Docker), docs/troubleshooting.md
(connection test messages, Windows key permissions, job stops, mail errors,
sign-in lockout, the app itself) and docs/first-real-test.md (the continuation's
guided first run on a non-critical Windows guest, with rolling back by hand). Prose
documentation names the product as text; a rebrand edits it (docs/rebrand.md).

## Module boundary (item 15)

**D-108 No phone-home of any kind, now or as part of a license check.** Whether an
installation may use a module is answered by one local function
(`modules/entitlement.ts`, always yes today); nothing else checks entitlement (a
test enforces it), and no future check may contact anything outside the
installation. The manifest's license field is empty and unread. The app's only
outbound connections are the ones the owner causes: to the targets they added, their
SMTP server, the registries of their images, Trivy's vulnerability database, and
module endpoints they configured.

**D-109 Modules load at startup.** A module is loaded when its manifest is valid,
`mayUse` says yes and the owner switched it on (setting `modules.enabled`).
Switching applies at the next start: Fastify cannot remove routes, and routes that
exist but refuse would still be routes. A disabled module therefore adds no routes,
job types, pages, menu entries, background tasks or weekly sections. In production,
Settings, Modules can restart the app (the process ends; Docker's restart policy
starts it again; jobs resume at their step).

**D-110 What a module touches, and how.** Every capability checks the manifest's
permissions. Storage is JSON records in `module_records`, every query scoped to
the module by the core; migrations are recorded steps that add expression indexes
on record fields or change records, never raw SQL. Targets only through the zone's
executor. The network only through endpoints the owner configured, whose keys are
sealed and injected into a header by the core; requests cannot leave the
endpoint's origin and do not follow redirects. Findings go into the core's
findings table (source = module id) so they share the acknowledge mechanism; events
and job types are prefixed with the module id; routes live under
`/api/v1/modules/<id>`; UI pages are listed in `web/src/modules` and shown only
while the module is loaded. Events can ask to be mailed at once (`mail_now`).

**D-111 The module boundary is enforced at build time, not by a sandbox.** Modules
ship in this repository and are reviewed with it. `modules/boundary.test.ts` fails
if a module file imports anything but its own files, the module API and a few
harmless Node built-ins, or uses fetch, process, require, dynamic import,
globalThis, eval or new Function. That keeps a module away from the database,
secrets, providers, the file system and the network, as the brief asks. Modules
from outside, loaded at run time, would need a real sandbox (a separate process
with no database credentials, speaking the module API over IPC); not built.

**D-112 Every HTTP route is under /api/v1.** Paths from before answer 404 (JSON),
so an old bookmark or script fails clearly. The health check moved to
`/api/v1/health` (Docker healthcheck, install, restore and update scripts);
`update.sh` also asks the old path, so updating an older install still prints its
version.

## Daily log collection and AI analysis (item 13, the first module)

**D-113 Log analysis is a module; collection is core.** Reading logs from a target
is a provider method (`collectLogs`, in the provider contract since item 2) and
goes through the zone's executor like every other target access; the module
(`server/src/modules/log-analysis`) only reduces, stores, analyses and reports,
through the module API. Off by default, and per target once on.

**D-114 What is collected, bounded and read-only.** Linux and Proxmox nodes: the
journal at warning and above for the window (`journalctl -p warning -o json`,
kernel messages included), failed units, uptime; "no journal files" is reported
when journald does not run. Proxmox: tasks that ended with an error, from the API.
Windows: System and Application at levels 1 to 3 plus configurable channels
(defaults Defender, AppLocker, Windows Update, Task Scheduler) and uptime. Docker:
container log lines matching warning/error words (container logs have no levels),
demultiplexed from Docker's framed stream, plus restart counts and non-zero exit
codes. 20,000 lines, 8 MB and 2 minutes per target by default; the newest lines are
kept when bounding.

**D-115 Reduction before any model sees anything.** Lines become patterns
(timestamps, UUIDs, MACs, IPs, hex ids and numbers replaced), grouped by source and
pattern with count, first and last time, worst level and two raw examples. An
interval is reported when at least 4 lines come with 80 % of the gaps within 15 % of
the median. Trends against the previous 7 digests: new, increased (more than twice
the average and at least 10 more), unchanged, stopped (seen the day before, gone
now). The digest is stored (90 days); raw lines are discarded unless the owner keeps
them for up to 30 days.

**D-116 The request and the answer.** The instructions go in the system message; the
digest goes in the user message between markers, labelled as data, and the
instructions say to treat it as data even when a line reads like an instruction.
Patterns are included most important first until the backend's budget (Ollama: about
3 characters per token of the configured context, room left for the answer); the
rest are counted. The answer must be one JSON object (Ollama `format` with the JSON
schema, OpenAI `json_object`, Anthropic `output_config.format` json_schema); one
retry on invalid JSON, then the analysis fails. Findings citing no pattern from the
digest are dropped, citations of unknown patterns removed. The model gets no tools
and its answer is only shown as text.

**D-117 Three backends behind one function, all through the module's endpoint.**
Ollama's native `/api/chat` with `options.num_ctx` and `think: false` (its
OpenAI-compatible endpoint ignores the context size); any OpenAI-compatible
`/chat/completions`; the Anthropic Messages API (`/v1/messages`,
`anthropic-version: 2026-10-21`, separate `system`, structured output, effort
medium, default model `claude-opus-5-5` with `fallbacks: "default"` for the models
that accept it, `stop_reason` checked before reading text, no sampling
parameters). The Anthropic call is plain HTTP, not the official SDK: module code may
not import packages or open connections itself (D-111), the key must be added by the
core so the module never sees it, and a dependency for one request is not needed.
Network errors, 429 and 5xx mean "not reachable": the analysis stays queued and is
retried every 5 minutes, up to the set days (default 3), then expires; an optional
daily window limits when analyses run.

**D-118 Redaction for backends outside the network.** Whether an address is local
(private ranges, .lan, .local, .home, .internal, single-label names, localhost) is
shown on the page. For a backend outside, redaction (on by default) replaces user
names, IP addresses, host and domain names with stable placeholders per request
(`<USER-1>`, `<IP-2>`, `<HOST-1>`, `<DOMAIN-1>`); the map is stored with the
analysis and the answers are shown with the real values.

**D-119 Findings share the core's lifecycle.** One finding per main cited pattern
(key `log:<pattern id>`), in the core findings table with source `log-analysis`,
acknowledged with the same mechanism. An acknowledged finding stays quiet while its
patterns are unchanged and is reopened (audited) when one of them increases; a
finding not reported again is resolved. Optional immediate mail for a new or
reopened finding the model rates high (`mail_now` event, deduplicated per day); the
weekly mail lists new and increased, unacknowledged findings; the overview counts
high findings from modules as needing attention.

## Real verification (item 19, brief continuation 2)

**D-120 How the real paths were verified without the owner's machines.** Through the
HTTP API only, as the UI does it (`scripts/verify-dev.mjs`), against the dev
containers. The Linux patch job needs a safety net, and the dev Linux container has
no hypervisor, so `it19-debian` was linked by hand to a guest of the fake Proxmox
node: the snapshot is fake, everything on the target (SSH, apt, the detached run, the
health check) is real. The Linux target image is built from an older dated Debian 13
image (`BASE=debian:trixie-20261005-slim`), so a real dist-upgrade has real packages
to install. The broken container update uses no extra registry image (the brief
allows no new dependencies, and a local registry would be one more image to trust):
a container whose own command only starts on BusyBox 1.36 runs under the tag
`busybox:1.37`, so the registry's real 1.37 image breaks it, exactly as an
incompatible upstream release would. Two triggers that cannot happen here (two
domain controllers; a high log finding the model chose not to give) were inserted as
events to check their mail, and the log says so. Results and what is still only
fake-tested: docs/verification-log.md.

**D-121 Detached output is followed by byte offset.** The poll used to read the last
30 KB of output and count lines; past 30 KB the count stopped growing and the log
froze, and apt's "N upgraded" line (printed first) fell out of the window. Now each
poll returns the state, the exit code, the output size, the summary lines grepped
from the whole output, the last 3000 bytes for error messages, and up to 64 KB from
the job's offset; the last two travel base64-encoded so byte offsets are exact. Only
complete lines are logged until the run is over; carriage-return progress (dpkg) is
reduced to its final state; the offset is kept in the job memo, so a restarted app
neither repeats nor skips lines. Under systemd the unit's journal is copied to a file
in the job directory on each poll, so offsets are stable there too. Past 2 MB the
rest stays on the target and the log says where.

**D-122 A step can finish as failed and still let the chain continue.** A health
check that finds a problem is not an error (the chain handles it with the rollback),
so it used to finish as "succeeded", and the job page showed a green tick on the step
that failed. `StepOutcome` `done` takes `failed: <text>`: the step is stored as
failed with that text as its error, a warning line is logged, and the next step
runs. Health checks and the checks after a rollback or restore use it; the
container's check after a restore now logs its lines like the first check. The engine
names a failing step once ("Preflight failed: ...", not twice).

**D-123 A stopped container says how it ended.** The health line is "exited (exit
code 3)" plus Docker's own error if it has one, and the last three lines the container
printed are logged with it.

**D-124 A backup counts as the safety net only if this task made it.** After vzdump
ended OK, the code took the newest backup of the guest on the storage as proof. If
the new archive was not listed, an older backup passed, and a rollback would have
restored it. Now only a backup whose creation time is at or after the task's start
counts. The start time comes from the task id (the fifth field of a UPID, hex
seconds, the node's own clock), so clock drift between the app and the node does not
matter; if the id cannot be read, the app's clock minus five minutes is used. Found by
reading the code, not by a run; tested against a stub of the API.

**D-125 "Unreachable" counts from the first failed collection, not the last
success.** With the app stopped for four days, the first failed collection after it
started mailed "unreachable for more than 4 hours" at once. `target_states` has
`failing_since`, set on the first failure after a success and cleared on success.
Migration 0011 sets it to the last attempt for targets failing at upgrade time: at
worst one real alarm comes up to the set hours late after an upgrade, never a false
one.

**D-126 Mail wording found in mailpit.** An error that ends with a full stop is not
given a second one. A held-back container in the weekly mail reads "demo-broken on
it19-dind: image a7dbc319b143" (short digest, name once). An event from a module links
to the module's page (`/m/<id>`), a job's event to the job, other events to Targets.

## Preflight and the first real test (item 20)

**D-127 The owner's preflight is a request, not a job.** CLAUDE.md asks for jobs when
an owner action changes a target (D-089), so its errors land in a job log. The
preflight changes nothing, so it is a request like the connection test:
`POST /api/v1/targets/:id/preflight`, audited as `target.preflight` with the names of
the failed lines. It runs the connection test first (the same function as Targets >
Test, so it also records the target's status) and stops there if that fails; the
readiness checks only add what the connection test does not check. A new provider
method `readiness` goes through the zone's executor like every other target access.
Each check line may carry `fix`: what to change, and where, in words the owner can
act on (a command with the host or path filled in, or the UI path). The dialog offers
"Next: dry run" when everything passed.

**D-128 What the preflight checks, and how it stays read-only.** Proxmox: the token's
privileges on the paths each operation uses (`/vms/<id>` for snapshot, rollback,
backup and start; `/nodes/<node>` for task logs; `/storage/<id>` for a backup that
is the safety net), each missing one named with what it is for and the `pveum role
modify` line that adds it. Checking the real paths, not only `/` like the connection
test, means an ACL narrowed to `/vms` and `/storage` (docs/least-privilege.md allows
that) is judged correctly. Snapshot capability, free space on the storages holding
the guest's disks (a warning under 5 GiB or 10 %), the backup storage (required only
when it is the safety net), and the QEMU guest agent (a warning: snapshots work
without it, but without a file-system freeze). Linux: `sudo -n -l` for each command
the patch run uses (sh, apt-get or dnf, systemctl, systemd-run, journalctl, or
reboot without systemd), locks held (`fuser`) and package processes running, `dpkg
--audit`, free space, and whether the machine can reboot at all: a Docker or Podman
container cannot (found against the dev container: under Docker Desktop even
`systemd-detect-virt -c` answers "wsl", so `/.dockerenv` and `/run/.containerenv` are
checked first). Windows: the helper's version, its task and folders, whether the
Windows Update API can be created, free space on C:. Docker: every compose project's
files (gone and unreadable told apart, found against the dev host whose root file
system had been recreated) and free space for images. Read-only by construction:
only GET calls to Proxmox, and scripts that list, test or print. The tests prove it:
no state-changing call in the fake world's call log, and on the real dev container
the package database and job folders are byte for byte the same afterwards.

**D-129 Deleting a safety-net snapshot that is already gone succeeds.** An owner who
removes the `liminal_…` snapshot by hand (cleaning up, or because ZFS only rolls back
to the newest snapshot) would otherwise leave the cleanup task failing on it at every
run. The delete now lists the guest's snapshots first and does nothing if the name is
not there.

**D-130 The first real test is three scenarios on disposable machines, with a
deliberately failing health check.** docs/first-real-test.md is complete in itself:
the token, the user and key, every click, what to see, what to capture, what to do if
it fails, and the preflight plus a dry run before each scenario. Scenario B breaks the
health check, not the machine: a command check `test /var/lib/dpkg/status -ot
/var/tmp/before-patch` passes before the job (the marker is newer), fails as soon as
any package is installed, only reads, and passes again after the snapshot rollback
because the snapshot holds the older package database and the marker. Its pending
updates come from rolling back to the owner's own `before-test` snapshot, taken after
the user and key are set up. A first idea, downgrading tzdata to an older version apt
still knows, was tried on the dev Debian 13 and dropped: apt knew only one version.

## The job view, live (item 21)

**D-131 The job page follows a running job by polling, not a push channel.** No new
dependency was allowed, and Server-Sent Events or a WebSocket would add a
long-lived connection that proxies, sleeping laptops and app restarts all break.
The page asks for the job every 1.5 seconds while it is active and the tab is visible
(every 10 seconds when hidden), and fetches only log lines newer than the last one it
has (`afterLogId`, already in the API). It stops asking once the job has finished.
Elapsed times tick every second from the server's clock: the job endpoint returns
`serverTime`, and the page keeps the offset, so a browser whose clock is off does not
show negative or wrong times. On the target side, the detached package run is read
every 3 seconds for its first two minutes and every 10 after that, so the first apt
lines appear within seconds.

**D-132 The page tells the run as a story, in words.** The server computes it, so the
memo never leaves the server: `jobOutcome` (running, waiting, dry run, succeeded,
nothing to do, rolled back and healthy, rolled back but still unhealthy, failed,
stopped, cancelled, and for a rollback its cause and the failed checks) and
`jobSafetyNet` (snapshot or backup name, where, when it was taken and how long it is
kept; for containers the recorded image). The header is one sentence: "Running:
Apply updates", or "Rolled back: web-lab is back in its earlier state and healthy"
with what failed, which snapshot it went back to and when that was taken. The safety
net has its own line under it. The step that runs is highlighted with its newest log
line and its elapsed time; in a rollback the failed step, the rollback and the check
after it are captioned "What went wrong", "What the app did", "Checked again". Every
state is written as a word next to its mark, never colour alone. A rollback that
ended healthy is amber (handled); one that did not, a failure or a stop is red. The
active step's mark pulses only when the browser does not ask for reduced motion. The
log draws a line between steps and follows new lines unless the reader scrolled up.

**D-133 The demo homelab has a machine whose update breaks it (development only).**
`seedDemoTrouble` (called from `index.ts` with `LIMINAL_DEV_FAKES=1`, never by tests)
adds a lab VM, `web-lab` (guest 105), whose next update stops nginx, so the fake
homelab can show a whole rollback for the screenshots and a recording; and fake
installs on it and on `docker01` print one line per package four seconds apart, so a
recording of a fake job shows it working. Real jobs are unchanged.

**D-134 "Nothing to install" says why when versions are held.** A job whose pending
updates are all held after an earlier rollback ends "Nothing to install: 8 updates
are held back after an earlier rollback", and the page says how to offer them again.
Found when a real job on the dev Debian target, after scenario B, installed nothing
while eight updates were visibly pending.

## History and the log analysis on the overview (item 22)

**D-135 The activity strip is built from data that already exists.** `GET
/api/v1/activity?days=14` (`services/activity.ts`): patch and container jobs that
ended in the window (patched, rolled back, failed or stopped; dry runs and jobs that
changed nothing are not activity), versions held back (one mark per job that held
them), new findings (counted per day, target and container, the worst severity
named), approvals asked (events) and given (jobs approved). Days are in server time,
the same clock as maintenance windows. Each mark links to its job, or to its findings:
one finding to `/findings?finding=<id>`, a group to `/findings?group=<target>|<subject>`,
with `&view=resolved` when they have since been resolved; the Findings page opens and
scrolls to them. The strip is one row of 14 day columns; each mark has a shape (✓ ↺ ✕
‖ ◆ ?) and a full sentence as its tooltip and accessible name, and a legend names
every shape, so nothing depends on colour. Up to five marks a day, worst first, then
"+N". Failed and stopped jobs are included although the brief's list does not name
them: a strip of "what happened" that hid failures would mislead.

**D-136 A module adds an overview card through the module interface.** A new
permission `ui.overview` and `api.overviewCard(fn)`: the module returns plain data
(title, tone, headline, detail, suggested action, a link to one of its own pages,
time), the host collects the cards of loaded modules (`GET /api/v1/overview/cards`,
a failing card is logged and left out), and the core's overview draws them. The web
app therefore loads no module code for the card, the core imports nothing from the
module (the boundary test is unchanged and passes), and a module that is off is not
loaded, so it has no card. The log analysis card shows the most severe open finding
that is not acknowledged, its explanation and suggested action, and how many more are
open; otherwise when the logs were last read and that nothing needs the owner; or that
no machine is switched on yet. The tone is a word as well as a colour ("urgent",
"needs a look", "note", "all clear").

## Competition material (item 23)

**D-137 The competition texts are Swedish, traceable, and the screenshots are the
dev database as it is.** docs/competition/ holds process.md (timeline from `git log`,
"Det som gick fel" with each problem's decision id, commit or verification-log line),
verktyg.md (versions from the lockfile; the model named by every commit's
Co-Authored-By line), tokens.md (the first session's measured numbers as the owner
gave them, a marked line for this session), bidrag-utkast.md (331 words) and
screens/. No dashes are used as punctuation in the Swedish texts; a small script
checked that and the word count. The screenshots were taken of the dev database as it
stood after items 19 to 22, rather than of a clean demo database: it holds the fake
homelab and also the real jobs against the dev containers (a real 8-package upgrade,
a real container rollback), and staging a cleaner set would have meant inventing a
history. screens/README.md says, per picture, what is real and what is demo data,
and that the pictures show the dev user name and the LAN address of the owner's
model server, for the owner to decide before publishing. The log analysis module was
switched on for the screenshots and off again afterwards, so a dev run does not call
the model on its own.

## Scheduled jobs: scripts and software installation (item 16, brief continuation 3)

**D-138 Item 16 is built on the branch item-16; main stays the demo candidate.** The
owner lifted the hold on item 16 (docs/brief-continuation-3.md) on these terms: all work
on `item-16`, main unchanged except the token usage commit (step 0), everything verified
only against fakes labelled so in the UI where the owner would rely on it and in
docs/verification-log.md, and everything that talks to the Windows helper behind one
narrow interface. The Windows helper and the Proxmox safety-net calls have still only
run against fakes; that has not changed. Item 10 stays on hold.

**D-139 Schedules live in the core and name their work through a registry.** A
schedule is a row in `schedules`: what runs (`what`: a registered kind of work, an item
id, a pinned version, an operation and plain parameter values), which machines
(`targeting`), when (`timing`), the safety switches and the missed-run policy. Kinds of
work register themselves (`jobs/work.ts`): the core's script library is one, a module's
action source another; each says what an item version is, which platforms it runs on,
its parameters, and the job type that runs one machine's share. The scheduler knows
nothing else about scripts or packages, so the module boundary holds and tests can
schedule a test kind. Every run is a row in `schedule_runs` (scheduled, run now, dry run
after saving, missed, not started) listing each machine with its job or the reason it has
none; jobs carry `schedule_id` and `schedule_run_id`, so the history links to the job page.

**D-140 Times are wall-clock times in the installation's time zone; the daylight saving
rules are explicit.** The zone is `TZ` (the compose file sets it), else the system's: the
same clock as the maintenance windows. A schedule stores "03:00", not an instant. A time
that does not exist (the hour skipped in spring) runs when the clock jumps past it; a
time that happens twice (the hour repeated in autumn) runs at its first occurrence only.
So a daily 02:30 neither skips nor doubles at either transition; an hourly cron runs once
in the repeated hour. Computed with `Intl.DateTimeFormat` alone (no dependency) in
`policy/timing.ts`, tested at both transitions in Stockholm and New York. Kinds: run now
only, once, daily, weekly, monthly (day 1 to 28 or the last day: 29 to 31 would skip
months), cron (five fields, Vixie rules when both day fields are set), and the next
maintenance window of each machine's ring (each machine once, in its own window).

**D-141 The machines a schedule means are shown before saving, and saving needs exactly
that list.** The form asks the server for the resolution (`POST /api/v1/schedules/preview`)
and shows the machines with why each is included ("tag web, from Proxmox") and the ones
left out with the reason (a Docker host or Proxmox node, the wrong OS for the script, or
excluded from automatic work). Saving sends that list; the server resolves again and
refuses with 409 and the fresh list if it differs, so nothing the owner did not see is
saved. The rule (ring, tag, zone, OS type) is applied again at every run; a machine that
matches later but is not in the saved list gets its job waiting for approval, with an
approval event, and approving it adds the machine to the list (audited). Excluded
targets are left out of group rules, because exclusion means "nothing automatic here",
and are included when named on their own. Tags are the owner's (`settings.tags`, edited
on the target) plus the Proxmox tags of the linked guest.

**D-142 Dry run first, per schedule, version and machine.** Saving a new schedule, and
saving one whose pinned version, operation, plain parameters or machines changed, starts
a dry run on its machines at once. At a real run, a machine runs for real only when a job
of this schedule with the same pin (kind, item, version, operation and a fingerprint of
the plain parameters) has succeeded there; otherwise it gets a dry run again and the run
says so. Secret values are not part of the pin, so changing a password does not need a
new dry run.

**D-143 The safety rules of patching apply, and a machine runs one job at a time.** The
safety net is on by default and can be switched off per schedule, with a plain warning in
the form and on the schedule page. A machine with no snapshot path (not linked to a
Proxmox guest) gets its real runs waiting for approval unless the schedule allows it,
independent of the safety-net switch (the safer reading). A machine with an active job is
left out of a run with that reason; the runner now also refuses to start a job while
another started job on the same target and subject is running or waiting, so two jobs
created at once still run one after the other. A run is not started while an earlier run
of the same schedule still has jobs queued or running (recorded as "not started"); jobs
waiting for approval do not block it, their machines are busy instead.

**D-144 Missed runs are never caught up.** The scheduler looks every 30 seconds. A run
time it finds more than 10 minutes late was missed (the app was not running). Default:
all missed times are recorded in one "missed" run and an event `schedule_missed` names
them in the installation's time zone; the next run is at its usual time. "Run once when
back" runs once now for all of them. A window schedule whose window passed while the app
was down waits for the next window of each machine and says so. Pausing clears the next
run and resuming counts from then, so a paused period is not "missed".

**D-145 The script library: versions never change, and scripts run inside the patch
chain.** A script has a name, a description, a language (shell for Linux, as root;
PowerShell for Windows, as SYSTEM) and versions; a version holds the body, parameters
(name, description, default, secret, required), expected exit codes and a time limit, and
there is no way to edit one (no route, no service function): a change is a new version, and
a schedule runs its pinned version until the owner moves it. Old versions stay; a script
can be archived (hidden from pickers; pinned schedules keep running). Script jobs (and the
software module's installs) use one chain (`jobs/action.ts`): preflight with the exact plan
(the script text, every parameter with secret ones as "(secret, hidden)", exit codes, time
limit, the command that runs), safety net, the run, health check, rollback on failure, check
after the rollback, cleanup; the memo keys are the patch job's, so the job page tells the
same story. A wrong exit code or a timeout is a failure of the run and leads to the
rollback; with the safety net off nothing is rolled back and the summary says so. A
parameter may not be named like a variable the shell itself depends on (PATH, IFS, HOME,
LD_*...), because it would change how the script runs, not what it is told.

**D-146 Secret parameters: sealed at rest, opened only to run, replaced everywhere else.**
A secret value is sealed on the schedule (`schedule:<id>:secret:<name>`) or as a script
version's default (`script_version:<id>:param:<name>`), resealed to each job
(`job:<id>:secret:<name>`), and never returned by any API (schedules show which secrets
are set; jobs show the names). The step that hands a script its parameters opens them and
registers the values for that job (`jobs/secrets.ts`); from then on every log line, step
error, summary and event of the job has them replaced by `[secret]` (as well as the pattern
redaction of D-092), and mail and the text export open them again and replace them once
more. On Linux the values reach the script as environment variables from a file only root
can read, written through stdin and deleted before the script starts; the job folder is
mode 700 and removed after the run, so nothing secret is on a command line or left behind
(checked for real against the dev Debian container: `ps` never shows the value, no file on
the target holds it afterwards). On Windows they travel inside the job file (base64 in the
script on stdin, never on a command line), the runner moves them into a separate file the
script's wrapper reads and deletes, splats them as named parameters, and hides secret ones
in the helper's own log. A secret shorter than 4 characters is refused: it could not be
replaced reliably. Values a script transforms (base64, reversed) cannot be recognised;
that limit is stated in the library form. To make the job folder root-only, the detached
run is now polled as root as well (the patch path too; re-verified against the dev Debian
container).

**D-147 Everything that talks to the Windows helper is behind one interface.**
`providers/windows-helper.ts` (`helperOver(ssh)`: status, install, put an attachment over
SFTP, submit, poll, start the task, where winget is, read-only detection; and
`runHelperJob`, the resumable submit-and-follow loop) and `deploy/windows/helper/runner.ps1`
are the only two files that know the helper's folders, task, job file and result files.
Windows Update, Windows scripts and installs all go through them, so a later change to
the helper (another delivery, another layout) touches those two files. The runner's
winget lookup is written once, in runner.ps1 between `# BEGIN Resolve-Winget` and
`# END Resolve-Winget`, and the app sends that same block for its read-only preflight. The
helper is version 1.1.0: the new job types (script with parameters from a file, detect,
install-zip, uninstall-zip, winget), live output while a program runs, a time limit that
stops the whole process tree (`taskkill /T`), and one more safety rule: after a restart of
the machine only Windows Update is started again; an interrupted script or install is
reported as interrupted and not run twice. A target with an older helper fails the job's
preflight with the version it needs, and the owner's preflight says "Version 1.0.0
installed, 1.1.0 expected". Dot-sourced, the runner only defines its functions, so the
checksum, extraction and winget lookup can be tested on a workstation without installing
anything. None of this has run on a real Windows machine; the UI, the job log and
docs/verification-log.md say so.

**D-148 Software installation is the second module; the module API grows by two
permissions, both additive.** `server/src/modules/software` (manifest, `packages.ts`,
`index.ts`) imports only the module API, is listed in `builtin.ts` and is off by default.
It keeps packages and their versions in its own records (a version is stored under
"<package>:<version>", the next number always new, so a saved version is never replaced)
and hands them to the core as an *action source*: `api.actionSource({ name, title, list,
get })`, permission `targets.act`. The host registers it as a kind of work and a job type
`software.package` on the core's chain (`jobs/action.ts`), so the module never runs
anything on a target: it says what (a distribution package, a library script with a
detection rule, a stored zip with its commands and detection rule, a winget id), the core
resolves library scripts and stored files, schedules it, shows the machines, runs the dry
run first and the install inside the safety chain. The second permission, `files.store`,
gives a module an upload route `POST /api/v1/modules/<id>/files` (registered by the host,
only while the module is loaded) and `api.files.info(id)`: the core stores the file under
the data folder with its SHA-256, its size and whether it starts like a zip, enforces the
size limit before storing anything (Settings, General, "Largest uploaded file", default
200 MB: a declared length over it is refused unread with 413, a body that grows past it
is cut off and thrown away), and checks size and SHA-256 again every time it reads the
file. The module sees names and checksums only, never the bytes. Both additions are new
permissions and a new call; nothing existing changed, so `MODULE_API_VERSION` stays 1. A
module without the permissions gets `ModulePermissionError` (tested). With the module off,
schedules of its packages are not started and say why ("is its module switched off?").

**D-149 Linux installs: the package manager by name, or a library script with a detection
rule.** By name: `apt-get update` and `apt-get install` with the same keep-local-config
options as patching, `apt-get remove` (not purge: configuration stays), or `dnf install` /
`dnf remove`, detached as root like every long run. "Already installed" comes from the
package database (`dpkg-query`, `rpm -q`), read only, so it also works in a dry run; with
a pinned version, only that version counts. A package the lists do not know yet is a
warning in the dry run (a real run refreshes the lists first) and an apt failure in the
real run. After the install the database is read again; if it still says "not installed",
the step fails. When the preflight finds nothing to do, the job takes no snapshot and
says "Already installed: tree 2.2.1-1 is installed; nothing to do". By script: a shell
script from the library at a pinned version, install only, with an optional detection rule
(a file, or a command that runs only in a real run). A failure names the package
manager's own reason: apt's "E:" or dnf's "Error:" lines, not its last lines (found in the
real run: "Reading package lists..." pushed "E: Unable to locate package" out of the
summary; the patch path had the same weakness and uses the same fix).

**D-150 Windows installs: a zip with its checksum, or winget found for SYSTEM; both
refused before they start when they cannot work.** A zip package is uploaded once
(D-148) and each version names the stored file, an install command, an optional uninstall
command, an optional detection rule (a file, a registry value under HKLM, or a PowerShell
command), expected exit codes (default 0 and 3010, "installed, restart needed"; the job
never restarts the machine for it) and a time limit. At run time the core reads the file
(size and SHA-256 checked), copies it into the helper's inbox over SFTP (the "/C:/..."
path form first, then "C:/..."), and the job file names its SHA-256; the runner checks
the SHA-256 before anything is extracted, checks every entry stays inside the temporary
folder before writing any ("zip slip"), runs the command with `cmd.exe /d /s /c` as
SYSTEM in that folder, reads the detection rule before and after, and removes the folder
and the zip in a `finally`, also when it failed. winget: a package id and an optional
pinned version, installed `--scope machine` (a per-user install as SYSTEM would land in
SYSTEM's own profile), `--exact --silent`, agreements accepted; winget.exe is taken from
the newest installed App Installer folder under WindowsApps (SYSTEM can list it), else from
`Get-AppxPackage`; "already installed" and "no newer version" exit codes count as nothing
to do. The job's preflight refuses to start, with the fix, when winget is missing or the
Windows build is older than 17763 (Windows 10 1809, Server 2019); the owner's preflight
shows the same as a warning line "winget (software installs)", because patching does not
need it. Detection that only reads (a file, a registry value) runs in the dry run over
the SSH session; a command rule runs only in a real run, as SYSTEM, inside the helper. On
this workstation, read only and without elevation (deploy/dev/helper-check.ps1), the
runner's own functions were run in a temporary folder in Windows PowerShell 5.1 and
PowerShell 7: the checksum accepted and refused, a nested zip extracted, a "../" entry
refused with nothing written, a non-zip refused, and winget found (as a normal user, 5.1
cannot list WindowsApps and finds it through Get-AppxPackage; PowerShell 7 lists the
folder). Nothing ran as SYSTEM, nothing was installed. The refusal of a non-zip read like a
.NET stack message ("Exception calling OpenRead ..."); it now says the file is not a
readable zip. Because runner.ps1 changed again after 16.2, the helper is 1.1.1; script
and install job types need 1.1.0 or later.

**D-151 Schedules on the overview: one line per schedule that needs the owner, linked to
where it is fixed.** `computeStatus` asks `scheduleAttention`: a schedule whose latest run
has a failed, rolled-back or stopped job ("Schedule X: it failed in its last run", linked
to that job, or to the schedule when several failed); jobs waiting for approval, with
each machine's reason ("lab-unlinked: it has no snapshot path ..."), linked to the
schedule; a latest run that was missed while the app was down; a schedule that cannot run
at all (its module is off, its item or version is gone), critical. Jobs of a schedule are
left out of the general "jobs failed or stopped" and "waiting for your approval" lines,
so nothing is listed twice. The activity strip gains two marks, each with its own shape and
word as well as its colour: ▶ "script ran" and ⇩ "installed or removed"; a script or
install that failed or rolled back uses the existing ✕ and ↺ with its name in the
sentence ("Rolled back: script bad-script v1 on docker01"); runs that had nothing to do and
dry runs are not activity. The "Scheduled jobs: not in this version" line is replaced by a
section "Built, not yet tried on a real machine" that says what ran for real (Linux scripts
and package installs, against a test container) and what only against fakes (their snapshot
and rollback, everything on Windows); the Jobs page and Settings say the same. Found in the
browser check: the schedule form asked the server for the machines before any were chosen,
which answered 400 and left a console error; it now asks only once the choice is complete
and says itself what is missing. Seen while checking, by design and kept: two schedules
saved one after the other for the same machine; the second's dry run finds the machine busy
and says so in its history, and its first real run is a dry run instead.

**D-152 The first real test gains scenarios D and E; the competition texts tell session 3.**
docs/first-real-test.md: D, a script with a secret parameter scheduled "once" on the Linux
VM from scenario A, then a failing version rolled back by a real Proxmox snapshot (a file
written before the failure must be gone afterwards); E, a zip package the owner builds with
three PowerShell commands and a winget package on the Windows VM from scenario C, each
installed, run again (nothing to do), removed, with the helper updated to 1.1.1 and the
module switched on first. Both say what to capture and what to do if it fails, and how to
go back to main. docs/competition/process.md and verktyg.md (Swedish, no dashes as
punctuation) add session 3: its commits, what went wrong (every point with its decision or
log line), what is still verified only against fakes, and that no library was added.

## The first real test on the lab host (items 24 to 28, brief continuation 4)

**D-155 The lab: one lent hypervisor, built so that the app keeps only the guide's
privileges.** The owner lent the Proxmox VE node `pve-p1` (`ssh liminal-lab`, root) for the
first real test; CLAUDE.md records the exception and its limits, docs/lab.md what was found
and what was made. Checked first, read only: not in a cluster, no guests, no backups on
`local`; the Proxmox Backup Server on the same host and its USB datastore, and the bridge
`vmbr1` (the owner's isolated restore-test network), are protected and unused. Guests are
built from Debian cloud images with a NoCloud seed ISO made by `genisoimage` (already on
the host), because Proxmox's own cloud-init drive would need "snippets" content on `local`,
which would change a storage definition. They get addresses from the LAN's DHCP on
`vmbr0`, read through the QEMU guest agent, so nothing is scanned. Host keys of the guests
were pinned from inside (`qm guest exec ... cat ssh_host_ed25519_key.pub`) before the first
SSH connection. `lab-linux` is the Debian 13.0 image of 2025-08-14 (126 upgrades pending,
a kernel among them); its apt timers are disabled so nothing installs updates between the
scenarios and the owner's demo, which the guide's scenario B would do by hand anyway.
`lab-app` is a current Debian 13 at exactly the README's size (2 vCPU, 2 GB, 20 GB) and
the app is installed with `deploy/install.sh` from a clone whose `origin` is a local bare
repository fed by git bundles: no GitHub credentials in the lab. Mail goes to a lab catcher
(the dev environment's pinned mailpit v1.33.0, on the app's compose network, its inbox on
127.0.0.1 of lab-app only). For screenshots of the Proxmox UI a read-only `lab-viewer@pve`
with the built-in PVEAuditor role was added; the app never uses it. Every owner action is a
click in headless Edge (`scripts/lab.mjs` on `scripts/lib/cdp.mjs`, the app's certificate
pinned by its public key, not by ignoring errors); the API only follows jobs; root only
prepares and checks from outside.

**D-153 A Proxmox node or Docker host is discovered right after its first good connection
test.** Found on the lab host: the guide says the node's guests appear "within a minute",
but discovery ran at start-up (when there were no targets) and then hourly, so a fresh
install showed no guest, and linked no target to its VM, for up to an hour; the owner would
have had to find "Discover now". The test route now discovers a node or Docker host once,
when its test first passes and it has never been discovered, then links the targets; after
that the hourly task and "Discover now" take over. A failed discovery is recorded on the
target and does not fail the test. Main has the same defect.

**D-154 A missing optional privilege is named with its own purpose.** With the guide's role
on Proxmox VE 9 only VM.Migrate is missing, and the warning said "guest IP lookup or
migration will be limited", which is wrong: IP lookup through the guest agent was fully
allowed. The line now names each missing privilege with what it is for ("VM.Migrate (moving
guests between the nodes of a cluster; not used on a single node)"). Main has the same
wording.

**D-156 Debian's idle unattended-upgrades helper is not a package operation.** Found at
scenario A's preflight on the lab: "Package manager free: In use: 764 unattended-upgr", and a
patch job would have stopped on the same check. Debian's `unattended-upgrades.service` keeps
`unattended-upgrade-shutdown --wait-for-signal` running all the time; it holds no lock and acts
only at shutdown, but `pgrep -x` matches the kernel's 15-character process name, which is
"unattended-upgr" for it and for a real `unattended-upgrade` run alike. The dev container has
no systemd, so this never showed. Both the owner's preflight and the patch job now use one
snippet (`PACKAGE_PROCESSES` in `providers/linux-patch.ts`) that lists full command lines
(`pgrep -a`) and leaves the shutdown helper out; a real run still counts, and the lock check
with `fuser` stays the authority. Tested against the dev Debian container with processes named
like both (`readiness.it.test.ts`, fails with the old command) and by a guard that keeps every
script on the shared snippet. Main has the same defect: on a stock Debian VM every patch job
would have stopped in preflight.

**D-157 A generated SSH key is thrown away and made again when ssh2 writes it malformed.** A
full test run during the lab session failed ten module tests in their setup with "Private key
could not be read: Malformed OpenSSH private key". Measured: ssh2 1.17.0 writes an ed25519
public key that starts with a zero byte (1 key in 256) without that byte (31 bytes instead of
32, as if it were an integer), so 22 of 5000 and 74 of 20 000 generated keys did not parse,
and the owner's "New key for this target" would have failed about once in 230. Every key that
parsed was whole (in 19 926 of 19 926 its public half matched the seed), so `generateKeyPair`
generates again when its own parse check rejects the key, up to eight times; a malformed key
never leaves it. Considered: writing the OpenSSH format ourselves from `crypto` (more code to
get right for the same result), a newer ssh2 (a dependency change, not allowed in this brief).
Test: 3000 keys in a row, each with a 32-byte public key (fails without the fix). Main has the
same defect.

**D-158 A patch job collects the target's pending updates before it plans.** Found at scenario
A's dry run on the lab: "Dry run: preflight passed; the plan is ready" with an empty update
list, while 125 updates were pending. The preflight read the pending updates from the
database, which only the hourly state collection fills; lab-linux had been added minutes
earlier and never collected, so a real job would have ended "Nothing to install" without
touching the VM. Item 19 never saw it, because its script collected state by hand before each
job. Every patch job's preflight now collects the state first and logs how old the last list
was ("Collecting the pending updates now (never collected before)", "... (last collected 3
min ago)"); a failed collection is a warning and the plan uses the last list known. A first
version trusted a collection younger than 10 minutes; that was dropped before scenario B,
because a VM rolled back by hand right after a job has its updates pending again while the
last list says "up to date", and a job would again have done nothing. Collecting refreshes
the package lists (`apt-get update` at most every 6 hours, the setting the hourly collection
uses), as before; installed software is not changed, so a dry run still changes nothing that
matters. On Windows it is a Windows Update search, which the job needs anyway. Tests: a
target whose state was never collected gets a plan with its update and a real job "Installed
1 update; healthy"; a minute after that job, with the update back, the next dry run plans it
again (both fail without the fix). Main has the same defect.

**D-159 "Collect now" is always one click away on the overview.** Scenario B starts by rolling
the VM back to `before-test` and, as the guide says, "Collect now" from the target's update
count. After scenario A the count read "up to date", which was plain text, and before the
first collection "state not collected yet" was plain text too: the dialog with "Collect now"
opened only from "N updates". "up to date" now opens the same dialog, and "state not
collected yet" has its own "Collect now". There is no unit test runner for the web app; the
check is the browser: `node scripts/lab.mjs collect <target>` clicks exactly the guide's path
and fails on the old page. Main has the same gap.

**D-160 "Schedule…" in the script library opens the schedule form.** Found at scenario D step 2
on the lab: the button changed the address to `/schedules?new=1&kind=script&...`, but the
Schedules page was already mounted (the library is its second tab), and it read the preset
only on its first render, so nothing opened. The 16.5 browser check went from the Software page,
a different page, where the form did open. The page now opens the form whenever a preset
arrives. Checks in the browser: `node scripts/lab.mjs d-schedule` (the lab) and a new step in
`scripts/check-software-ui.mjs` (dev), both failing on the old page. Item 16 only; main does not
have scripts.

**D-161 The Windows guides fix the existing sshd firewall rule instead of trying to create
one.** Found at scenario C steps 1 and 2 on the lab: Windows Server 2025 has OpenSSH Server and
the rule `OpenSSH-Server-In-TCP` out of the box, open to any address but only on the *Private*
profile, while a fresh server's network is *Public*. The guide's `New-NetFirewallRule ...
-RemoteAddress <app VM> -ErrorAction SilentlyContinue` failed silently, so SSH was unreachable
(the connection test timed out), and on a Private network it would have stayed open to the
whole LAN. docs/first-real-test.md and docs/setup-windows.md now create the rule only when it is
missing, then `Set-NetFirewallRule -Profile Any -RemoteAddress <app VM>`, and show the address.
Not changing the network category to Private is deliberate: that would loosen every other
Private rule. A guide defect, nothing in the app to test; checked on lab-win: port 22 reachable
from lab-app, still closed from the workstation. Main has the same guide text.

**D-162 A guest target that cannot be linked makes the app look for new VMs.** Found at scenario
C step 2: lab-win was created after the node's discovery, so its target passed the connection
test but stayed "Not linked yet" until the next hourly discovery, and the Edit form could not
offer its VM either. When a Linux or Windows target passes its test, is not linked and has no
link set by hand, the Proxmox nodes are discovered again (each at most every 2 minutes) and the
targets matched. Test: a VM added to the fake node after its discovery is in the inventory and
linked right after its target's test (fails without the fix). Main has the same gap; with
D-153 this completes "the target sits under its VM" right after the test.

**D-163 A detached run's output goes to the job folder under systemd too, never to the
journal.** Found at scenario D step 3: the guide's script prints its secret on purpose (to show
that the app's logs replace it), and on the VM `journalctl` held "token: scenario-d-secret-4711".
Under systemd the run was a transient unit whose output went to journald, which is persistent
on Debian 13 and which the app does not clean; the dev container has no systemd, so this never
showed. The unit now runs `/bin/sh -c 'exec /bin/sh <job>/run.sh > <job>/output.log 2>&1'`, so
the output lands in the root-only job folder (removed after a script or install, D-146), as on
the setsid path. Runs started by an older version still read the unit's journal. The patch path
loses only systemd's own start and stop lines from its log. Test: the start script sends the
output to output.log in both branches (fails without the fix); on the lab, rerun from a clean
snapshot. A script that writes a secret to its own files or to syslog is beyond the app's reach;
the library form already says so for transformed values. Main has the same routing, but only
package-manager output goes through it there (no scripts on main), so no secret.

**D-164 A failure's own text ends its sentence in the rollback mail.** Found in scenario D's
rollback mail: "Last lines: ... 18G 5% / The guest was rolled back to ...": the script's last
output line ran into the next sentence. The `sentence()` helper of D-126 moved to
`lib/sentence.ts` and now ends the cause in the script and install mail, and the failure texts
in the patch and container rollback mails, which had the same shape. Test: the wrong-exit-code
script test asserts "expected 0. The guest was rolled back" (fails without the fix). The patch
and container mails on main have the same shape.

**D-165 The Linux health check holds a machine to its enabled services, not to everything that
happened to run.** Found when scenario D step 4 was run again from a clean snapshot: the
rollback ended "still unhealthy after rollback" and mailed "STILL NOT HEALTHY", because the
baseline taken at the preflight held `user@1000.service` (the lab admin had just logged in to
check the VM) and `systemd-hostnamed.service` (started on demand, stops when idle), and neither
ran after the rollback. The same baseline in a patch job would have rolled back a good update
whenever someone logged out of the VM, or an on-demand service went idle, during the job; the
earlier runs only passed because nothing transient was running at their preflights. The
baseline is now the running services whose unit is enabled, enabled at runtime, generated or an
alias: the services the machine starts by itself (nginx, docker, ssh, a database). Static units
(per-login managers, D-Bus services that exit when idle, timer runs such as apt-daily, and core
units like dbus and journald) are left out of the comparison; a crash of any unit still shows
under "Failed units". It matches Windows, which compares automatic services. Tests: the shell
logic against the dev Debian container with a stand-in systemctl answering like lab-linux
(`readiness.it.test.ts`), and a guard that the preflight uses the shared snippet. Main has the
same defect.

**D-166 The helper installs over SSH, and PowerShell's errors read as text.** Found at scenario
C step 3, the first time the app ran PowerShell on a real Windows machine: the helper install
job failed with "Split-Path : Cannot bind argument to parameter 'Path' because it is null". The
app sets `$RunnerContent` and `$HelperVersion` at the top of the script it sends, but its
bootstrap runs the script as `& ([scriptblock]::Create(...))`, a child scope, and install.ps1
looked for them with `Get-Variable -Scope Script`, found nothing, and fell back to reading
runner.ps1 next to its own (non-existent) file. Fakes never run PowerShell, and the workstation
check only dot-sourced runner.ps1. install.ps1 now looks without `-Scope`. The same error
reached the job log as PowerShell's CLIXML ("#< CLIXML <Objs ...><S S="Error">...
_x000D__x000A_"), which PowerShell writes when no console is attached; `PowerShellError` now
decodes it into the lines a console would show (errors, warnings and information; progress
records dropped). Tests: the head of install.ps1 run through the app's own bootstrap in this
workstation's powershell.exe, nothing installed (fails without the fix), and the decoder on the
CLIXML the lab produced. install.ps1 parses in Windows PowerShell 5.1 and PowerShell 7.
runner.ps1 is unchanged, so the helper stays 1.1.1. Main has both defects: there, installing the
helper from the app never worked.

**D-167 A deleted target takes the key made for it alone; a kept key never blocks a new one.**
Found when lab-win's target was deleted and added again to rerun scenario C from a clean
snapshot: *Add target* failed with a raw "Database error: duplicate key value violates unique
constraint credentials_name_uq", because the per-target key "lab-win key" had stayed behind.
Deleting a target now also deletes an SSH key that was generated for it ("<name> key", made by
the app) when no other target uses it: a private key to a machine the app no longer manages is
safer gone, and its public half on the machine is harmless (the delete question says to remove
it). Shared and pasted keys are never deleted with a target. A new per-target key whose name is
taken anyway (a key kept on purpose) is called "<name> key 2", and so on. Test: add, delete, add
again (500 before the fix), a shared key kept, a numbered name. Main has the same defect.

**D-168 On Windows, `before-test` is taken after OpenSSH and the key, like scenario A's.** The
guide listed the snapshot among scenario C's prerequisites, before step 1. On Windows Server
2025, sshd makes its host keys when it first starts, which is step 1; rolling back to a
snapshot from before that gives the VM new host keys at the next start, and the app rightly
stops on "Host key changed" (seen on the lab: it showed expected and new key side by side, and
the identity was replaced only after comparing the new one on the VM). Every rerun from such a
snapshot would also lose the key and the firewall rule. The guide now takes it after step 2
(OpenSSH limited to the app's VM, the key in place, the updates still pending, no helper), as
scenario A takes it after the user and the key. lab-win's `before-test` was moved there.

**D-169 Lines read with Get-Content are made plain text before they become JSON (helper
1.1.2).** Found at scenario C step 5, the first real Windows Update through the helper: the
helper ran and logged its six selected updates, but the job page showed only "Poll failed (will
retry): Command timed out after 60s", and on the VM each poll's powershell.exe went on burning
CPU (130 s for one) after its SSH session had closed. In Windows PowerShell 5.1 every line from
`Get-Content` carries PSPath, PSParentPath, PSDrive and PSProvider, and `ConvertTo-Json -Depth 8`
walks those provider objects for every line, so a log of eight lines took minutes; an empty log
(the helper install) was fast, which is why nothing showed before. The app would never have seen
the helper's progress or its result, and the job would have ended at its time limit. The poll
now turns each line into a plain string (`$_.ToString()`). The runner had the same trap in
`$Version` (from `Get-Content | Select-Object -First 1`), which goes into every status and result
file; it is read as plain text now, and because runner.ps1 changed the helper is 1.1.2 (a target
with 1.1.1 is told to update it; job types need no newer version than before). Tests, in this
workstation's Windows PowerShell 5.1, read only: the app's real poll script against a temporary
helper folder with an eight-line log (without the fix it ran into the 90 s limit, as on the lab;
with it, 1.6 s and plain lines), and the runner's `$Version` serialized as `"9.9.9"`. runner.ps1
parses in 5.1 and 7; deploy/dev/helper-check.ps1 passes. Main has both: there, every Windows
patch job would have run until its time limit without a word from the helper. When the lab's
job ended, the 1.1.1 runner's result file was 100 MB (its `helperVersion` carried the whole
provider object graph), and the poll's answer was cut off as "not valid JSON": a result from
any helper before 1.1.2 (main's 1.0.0 included) could never be read. The poll now turns an
object `helperVersion` back into its `value` before it answers. Test: a result written exactly
as the old runner did, read back with the version "1.1.1" (fails without the fix).

**D-170 "Offer all N again" in a target's pending updates.** After scenario B's rollback, 126
versions were held (a rollback holds every version the job tried, D-087), and trying them
again, as the guide's "Afterwards" says, meant 126 clicks on *Offer again*, each with a
question. The dialog now has *Offer all N again* when more than one version is held: one
question, then the same audited release call for each, so the audit log still names every
version. No server change. Checked in the browser on the lab (`node scripts/lab.mjs release-all
lab-linux`, which fails on the old page). Main has the same gap.

**D-171 `update.sh` removes old build layers after a good update.** On lab-app, the README's
2 vCPU, 2 GB, 20 GB VM, ten updates during this session left 3.9 GB of Docker build cache
(3.3 GB reclaimable) beside 1.1 GB of images: an owner who updates now and then would fill the
disk within a few dozen updates. After the app answers again, `update.sh` now prunes dangling
images and build cache older than a day (never before the new version is up, never an image a
container uses). Verified on lab-app at the next deploy; shellcheck clean. Main has the same
script.

**D-172 On the lab, Windows' own Malicious Software Removal Tool hung, and it was ended by
hand.** During scenario C's first install, KB890830 ran `MRT.exe /Q /W`, finished its scan in
under a minute ("No infection found", 23:38 on the VM), and then waited, idle, for an hour
(in an LPC reply, probably a report to Microsoft's service), while Windows Update's install
call waited for it; the other five updates, the cumulative one among them, had finished. The
app would have waited until its five-hour limit. This is Windows, not the app, so the
behaviour of the app was left as it is: it waits as long as Windows Update does, and a failed
update fails the apply and rolls the machine back, as on Linux. To finish the test the process
was stopped as root through the guest agent (the brief allows breaking things on purpose on
the lab), which made KB890830 fail; what the app did then is the real Windows rollback in the
verification log, and C was run again with that KB held. Noted for later, not built: while one
update hangs, the job page shows only "Installing 6 update(s)"; the helper could log which
update is being installed.

**D-173 The Windows health check leaves out delayed and trigger-started services.** Found in
that rollback: the job rolled lab-win back for real (Proxmox tasks by `liminal@pve`, build
26100.32230 and the older Defender platform back), but the check after it ran 45 s after the
restart and reported "Not running any more: DPS, InventorySvc, MSDTC, StorSvc, UALSVC", so the
job ended "still unhealthy after rollback". All five are "Automatic (Delayed Start)" and ran
three minutes later. After a successful patch's reboot the same would have rolled back a good
update. The baseline (`WINDOWS_BASELINE_SERVICES`) is now the automatic services that run and
start with the machine: not delayed (`DelayedAutoStart`) and without trigger information in
the registry; the existing list of services known to come and go stays. As D-165 on Linux.
Test: the query on this workstation, read only, keeps none of its running delayed or
trigger-started services (fails with the old query). Main has the same defect.

**D-174 Jobs that finish in the same instant are ordered by when they were created.** While
D-173 was being committed, the status test "a rollback needs attention until a later job of the
same kind succeeds" started failing every time, with only a plan text changed: on the test's
fake clock the rolled-back and the later successful job finish at the same instant, the
overview's "last job" was sorted by finish time alone, and Postgres returned the tie in physical
row order, which the longer plan text happened to change. The recent jobs are now sorted by
finish time, then creation time. In real use two jobs on one machine rarely finish in the same
millisecond, but the overview must not depend on row layout. The existing test covers it (it
failed before the fix, passes after).

**D-175 winget runs as SYSTEM with its framework packages on PATH (helper 1.1.3).** Found in
scenario E's winget install, the first time: the job ended "Rolled back after 7zip.7zip: winget
install 7zip.7zip exited -1073741515", which is 0xC0000135, a DLL not found. Started directly
from its package folder (not through package activation, which is the only way SYSTEM can
start it), winget.exe cannot load the DLLs of the framework packages its manifest depends on:
on lab-win, App Installer 1.29.380 (the Store had updated it in the background since the
preflight saw 1.26.510) needs WindowsAppRuntime 1.8, VCLibs 140.00 and VCLibs 140.00
UWPDesktop. Reproduced as SYSTEM through the guest agent (`winget --version` exits
0xC0000135), and with the newest installed folder of each dependency first on PATH it answered
"v1.29.380". The runner's shared `Resolve-Winget` block gains `Add-WingetDependencies` (reads
the App Installer's AppxManifest.xml, picks the newest folder of each dependency for the
machine's architecture, prepends them and the package folder to PATH); the winget job calls it
before `winget list` and the install, and logs which packages it added; the app's read-only
winget preflight calls it before `--version` and says plainly when winget cannot start. The
safety chain did its job meanwhile: the failed install was rolled back by a real snapshot and
the machine was healthy again. runner.ps1 changed, so the helper is 1.1.3, and winget jobs
need 1.1.3 (an older helper is named in the job's preflight). Test: a WindowsApps layout in a
temporary folder with two versions of one dependency and another architecture, the real runner
dot-sourced on this workstation (the newest x64 folders, in manifest order, first on PATH);
runner.ps1 parses in 5.1 and 7, helper-check.ps1 passes; the real check is the rerun on
lab-win. Main has no winget installs.

**D-176 The helper can be updated: its files keep their permissions when install.ps1 runs
again.** Found when lab-win's helper was to go from 1.1.2 to 1.1.3: "Set-Content : Access to
the path 'C:\ProgramData\LiminalHelper\bin\runner.ps1' is denied" (readable thanks to D-166),
and on the VM that file had no access entries at all. install.ps1 ran `icacls $Root
/inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /T`: on a first install the
folders are empty, but on an update `/T` reaches the existing files, strips what they
inherited and cannot apply the folder-only `(OI)(CI)` grants to a file, which leaves an empty
access list; nobody, SYSTEM included, could write the runner again (the Administrators group,
as owner, can still change the list). The grants now go on the folder alone and everything
below it is reset to inherit them (`icacls "$Root\*" /reset /T`), which also repairs a helper
folder an earlier version broke. Test: the script's own ACL lines run twice on a temporary
folder, with this unelevated user's SID in place of SYSTEM and Administrators, and the runner
written after each (fails with the old line). install.ps1 parses in 5.1 and 7. Main has the
same defect: updating the helper from the app, as scenario E's prerequisites ask, fails
there. Two more things seen while repairing the lab: the first install with the fix timed
out after 120 s for a reason not found (its powershell.exe was still waiting when stopped;
the same broken state installed and repaired in seconds afterwards, twice); and `runner.lock`
kept an empty access list, so every runner the app started exited at once, silently, as if
another runner held the lock, and a winget job waited in the inbox. install.ps1 now removes a
leftover `runner.lock` before resetting the permissions (the next runner recreates it with
them). Not changed, noted: a runner that cannot open its lock for any reason exits without a
word, and when an SSH-run PowerShell call times out on Windows, its powershell.exe keeps
running after the session closes.

**D-177 Item 28: a fakes label goes only where the lab reached, and the lab is left ready to
run again.** The "verified only against fakes" warnings were one blanket line for every
Windows script and install. They are now decided per action (`windowsFakesOnly` in
`providers/windows-action.ts`, used by the real and the fake provider alike): a zip with a file
rule, and winget, ran for real on lab-win (item 27) and carry no warning, and so does a zip
with no rule, which runs the same install with the detection step left out; a
PowerShell script, and a zip whose detection is a registry value or a command, keep it,
because those paths never ran on a real Windows machine. The Software page lost its "fakes
only" badge for Windows packages, the Scripts page keeps it for PowerShell, and the overview's
"Built, not yet tried on a real machine" names what is still untried instead of everything on
Windows. The full list of real and fake is in docs/verification-log.md.

The brief asks for each lab guest to be left running "with a fresh before-test snapshot". Read
as: a snapshot at the guide's starting point that is proven to work with the final code, and
the guest left at that point. lab-linux's and lab-win's `before-test` (taken at the guide's
points, D-168) were not retaken, since a new one would hold the same disk; instead each guest
was rolled back to it at the end, tested and collected through the app with the final code
(the host keys and the app's keys in the snapshots still match), and left running there.
lab-linux's holds from scenario B were released in the browser (*Offer all 126 again*), so a
new run starts as the guide expects; lab-win keeps KB890830 held, the update whose hang
caused the first rollback (D-172). lab-app had no snapshot; it got `before-test` last, after
the final deploy, so the owner can also reset the app itself. Rolling lab-app back is safe for
the cleanup: deleting a snapshot that is already gone is a no-op (`deleteSnapshot`).

Scenario A ran once more from `before-test` with the final code (D-165 had changed the Linux
health baseline after A first ran): "Installed 126 updates, rebooted; healthy". For that run
only, `patch.snapshotRetentionHours` was set to 1 (the lowest the setting allows) through the
settings API and put back to 24 afterwards, so that the app's own deletion of a safety-net
snapshot after its retention, never run for real before, would run on the lab before the
session ended. It did: the snapshot expired at 02:31:21 UTC and the cleanup deleted it at
02:32:55 through the token (Proxmox task `qmdelsnapshot` by `liminal@pve!patch`, OK), while
lab-linux had already been rolled back to `before-test`, so the deleted snapshot was off the
VM's current branch. The run's log said "kept for 1 hours"; it now says "1 hour". Noted, not
changed: a deletion that fails is stored in `safety_nets.delete_error` and logged by the app,
but nothing on the overview or in mail says so; snapshots would pile up unseen.


## The website's promises on real machines, and going public (items 29 to 34, brief continuation 5)

**D-178 A release gate before main, and one branch for the session.** Brief continuation 5 lets
work reach main only through a gate: the branch deployed to lab-app, lab-linux rolled back to
`before-test`, scenario B run as the guide says, and the result checked from outside as in item
25. `node scripts/lab.mjs gate <label>` does exactly that and throws unless the job ended rolled
back and healthy, a `qmrollback` by `liminal@pve` ended OK, the marker check passes again and
the app holds every version it tried; it then does the guide's "Afterwards" so the lab is ready
again. It passed on `item-16` (838f36e) on 26 November, and `item-16` was merged into main with a
merge commit (d13a733). Everything since is on the branch `next`, made from main. Found on the
way: the guide's "Afterwards" starts the apt timers again, and `apt-daily-upgrade.timer` is
persistent, so its missed run fired at once and unattended-upgrades installed all 125 pending
updates on lab-linux within three minutes. The lab keeps those timers off on purpose (docs/lab.md),
so the gate removes only the marker; on an owner's own VM the guide's line is right. `deploy` now
follows the current branch (`git checkout <branch>` on lab-app, then the README's `git pull` and
`update.sh`).

**D-179 A Proxmox node added for inventory only is never "unreachable" while its API answers.**
Found on the lab at the start of item 29: the overview's verdict said "1 target cannot be reached:
pve-p1 (no answer since 2026-11-25 21:46 UTC)", and the lab catcher held "pve-p1: unreachable for
more than 4 hours" from 01:48 that night, while the node answered its API every hour. The guide
adds the node with the token and no SSH key ("inventory only"); the hourly state collection then
failed by design ("No SSH key set for this Proxmox node: package and kernel state need SSH"), and
the unreachable rule read the failed collection as an outage. Every owner who follows the guide
would get that mail on the first night. Now the hourly collection leaves such a node out, and
whether it answers comes from its discovery through the API: it is unreachable when discovery has
failed for longer than the setting. A node with an SSH key is collected as before. Test: an
inventory-only node through six hourly collections and a discovery has no state row and no event;
with its discovery failing for five hours it is mailed as unreachable (fails without the fix).
Main has the same defect.
Later the same day the overview's inventory still showed "state failed" beside pve-p1: the failure
stored before this fix stayed, since such a node is no longer collected. The hourly collection now
removes any state row of an inventory-only node, *Collect now* on one answers 409 with why it has
nothing to collect instead of recording a failure, and the inventory shows "inventory only" in
place of state badges and a *Collect now* link. Test: a stored failure is gone after the next
collection, and *Collect now* is refused without recording one.

**D-180 A backup that cannot be restored is no safety net.** Found in item 29.2, the first real
backup safety net: lab-nosnap's disk is raw on a directory storage, so the job took a backup to
`lab-backup` (vzdump by `liminal@pve`, OK, found on the storage), applied 125 updates, failed the
health check as planned, stopped the VM for the restore, and then Proxmox VE 9.2 refused the
restore task: "403 Permission check failed (/sdn/zones/localnetwork/vmbr0, SDN.Use)". Since
Proxmox VE 8 a restore checks SDN.Use on every bridge the restored configuration uses, and the
guide's role did not have it. The job ended "Roll back failed" with the VM stopped; its disk was
untouched (started by root afterwards: the updated system). With the guide's privileges a backup
could never have been restored, on main as well. Four changes:
- The role in docs/first-real-test.md, docs/least-privilege.md and docs/setup-proxmox.md gains
  `SDN.Use`, with a line for roles made earlier; the connection test requires it on Proxmox VE 8
  and later (`REQUIRED_PRIVILEGES_PVE8`), so an existing install names it at the next test.
- `HypervisorOps.restoreBlockers` (read only) lists what the token lacks to restore over a guest:
  SDN.Use on `/sdn/zones/localnetwork/<bridge>` for each plain bridge, on `/sdn/zones` for an SDN
  VNet (its zone would need SDN.Audit to look up), nothing before Proxmox VE 8.
- The job's preflight and its safety-net step treat such a backup as no safety net: the job stops
  before anything changes, with the `pveum` line, and the owner's preflight shows "Token
  privileges to restore". A preflight that fails on its safety-net line now raises
  `safety_net_failed`, which is mailed at once like a safety net that failed one step later; other
  preflight failures stay optional mail.
- The rollback checks the same before it stops the guest, so a restore Proxmox will refuse never
  leaves a machine stopped; it fails with the guest running as it is, and says what to do.
Tests: the fake node without SDN.Use stops the job in preflight with no backup and nothing applied
(`safety_net_failed`); `restoreBlockers` against a stub for Proxmox VE 9 with and without the
privilege, Proxmox VE 7, and a container with a plain bridge and a VNet. Both fail without the fix.
Not done: the app does not start a guest that a refused restore left stopped, because it cannot
tell a restore refused before it wrote from one that stopped halfway; D-181 makes sure the owner
hears of it.

**D-181 A rollback that fails is mailed at once.** In the same run the job's only event was
`job_failed`, which is mailed only when the owner turns on failure mail: the worst outcome the
app can have (a machine stopped, or still carrying the change that failed) would have reached the
owner in the weekly mail. A failing step with the key `rollback` (patch, scripts and installs,
container restore) now raises `rollback_failed`, critical and in `IMMEDIATE`: "<name>: rollback
failed", the error, and "Check it now: it may be stopped, or still have the change that failed".
Test: a fake rollback that fails gives exactly that event. Main has the same gap.

**D-182 The plan says "backup" when the safety net will be a backup.** The job page's plan for
lab-nosnap read "Proxmox snapshot of qemu 9004 on pve-p1 without RAM state; if the storage cannot
snapshot, a verified backup instead; kept 24 h after success", while the preflight line above it
already said a snapshot was impossible and the job took a backup, which is kept by the storage's
own retention (D-075), not 24 hours. `safetyNetPlanText` (`jobs/story.ts`) now says "A verified
backup of qemu 9004 on pve-p1 to lab-backup, because its storage cannot snapshot; restoring it
replaces the whole guest; the backup is kept by the storage's own retention" when the preflight
line says so, for patch jobs, scripts and installs. Test: the plan of the fake backup job.

**D-183 A safety-net snapshot the cleanup cannot delete is in the verdict.** D-177 left it open:
a failed deletion was stored in `safety_nets.delete_error` and logged, and snapshots would pile up
unseen. `computeStatus` has a warning line per such snapshot, linked to its job; the job page's
safety-net line says why and what to do (the app retries every 15 minutes; a snapshot deleted in
Proxmox by hand counts as deleted, D-129). Test: the fake node refuses the deletion like a locked
VM, the line and the job API name it, and both go once the next cleanup succeeds.

**D-184 PowerShell reads exactly the script's length, never waits for the end of its input.**
D-176 left one helper install that timed out after 120 s with no cause found. On lab-win it came
back at once: after a fresh install (11.7 s), the next installs timed out after 123 s, and their
powershell.exe processes stayed idle afterwards (1.9 s of CPU, every thread waiting). The same
script through the guest agent's stdin took 1.4 s. A trace written by install.ps1 showed that the
hanging runs never reached its first line; a trace in the bootstrap itself (patched into lab-app's
bundle for one run, rebuilt away by the next deploy) showed that they never got past
`[Console]::In.ReadToEnd()`: for the 38 KB install script, Windows OpenSSH sometimes did not pass
the end of the input on to PowerShell, so it waited for more. Short scripts (358 bytes) always
arrived. Every PowerShell call depended on that end of input. The app now sends the script's
length in characters on the first line (`powershellInput`), and the bootstrap reads exactly that
many characters; input that ends early exits 97 with "The script arrived incomplete: N of M
characters". Considered: uploading large scripts over SFTP and running them with `-File` (a second
path to maintain, and SFTP into a folder the script then has to clean), and a read with a deadline
(still fails the install, only sooner). After the fix, five installs in a row on lab-win took 9.1 to
9.7 s each and left no process behind. Test: the real bootstrap in this workstation's Windows
PowerShell runs a 40 KB script with stdin left open (the old bootstrap waits until it is killed),
counts non-ASCII characters right, and refuses input that ends early. The leftover processes from
the reproduction were stopped as root through the guest agent. Main has the same defect.

**D-185 The deadline test waits for real time; the following items go on meanwhile.** Item 29.1
asks for "a deadline that has passed". A deadline counts from the day an update was first seen,
the shortest a ring allows is one day, and lab-linux's updates were first seen at 22:10 on 25
November (the first seen date survives a rollback, as it should). Changing that date in the
database would test a database edit, not the app. So the deadline test runs after 22:10 on 26
November, and items 30 and later go on in the meantime, each committed when done; item 29 is
committed as done once the deadline test has run. The window that closes before the job can
finish runs on lab-win (a Windows patch takes about 35 minutes) in a 15-minute window.
It ran as planned on 26 November: the overview said "past the patch deadline" 21 s after 22:10,
the mail "patch deadline missed" came at 22:10:47, and at 22:20:17 the planner made the job in
the window and patched lab-linux (126 updates, checked from outside). Nothing in the database was
touched; item 29 is done.

**D-186 Item 30: the licence, and what a public reader sees.** `LICENSE` is the GNU AGPL version
3 as published at https://www.gnu.org/licenses/agpl-3.0.txt (SHA-256 0d96a4ff...abcb0), and every
package.json (and the lock file's three workspace entries) says `AGPL-3.0-only`: "only", because
the owner chose version 3 and a later version is the owner's decision. The README has the usual
notice with "Copyright (C) 2026 PostLiminal Systems". Because the AGPL asks that users of a
program over a network can get its source, the sign-in and setup pages and Settings show one line
with the licence and a link to the source, from `BRAND.url` (`components/SourceNotice.tsx`).
CONTRIBUTING.md, SECURITY.md and docs/licensing.md say what the brief asks and nothing more; the
contributor agreement and the module exception are named as coming, not drafted. The history was
scanned with gitleaks 8.24.3 pinned by digest, through Docker, and by hand (docs/going-public.md):
no real secret anywhere; the low findings in the tree were fixed: the dev scripts' default user is
`owner` (was the owner's first name), the log module's address hint is `http://ollama.lan:11434`
(was the owner's model server), `verify-dev.mjs` reads the Ollama address from `LIMINAL_OLLAMA`,
and the 16 screenshots from the development environment, which showed both, were removed: the
lab's screenshots replace them, and item 31 takes the full set. The history itself was not
rewritten (the brief forbids it); going-public.md gives the owner the optional commands.

**D-187 Item 31: the night and the morning, and the mark through the brand.** The app takes the
website's identity (docs/design.md): the dark theme is the night (the website's colours exactly), the
light theme the morning (derived from the dawn tone and the ink, toned down for long tables, with
darker failure and healthy colours). Fonts are the website's WOFF2 files, served by the app from
`web/public/fonts` with their OFL licence, so the page asks no one else for anything (the CSP
already allows only its own origin). The mark and the favicon are brand files: `brand.json` names
`brand/mark.svg` and `brand/favicon.svg`, `vite.config.ts` serves and builds them under
`/brand/<file name>` and fills the favicon and the two theme colours into `index.html`, and the
app draws the mark only as `BRAND.markUrl`, as a CSS mask in the theme's `--mark` colour, so one
file serves both themes (an `<img>` could not follow the theme; inlining the SVG would have put
markup from a brand file into React). Considered and left: Syne for every label (it is wide at
12 px; table heads and form labels stay in Plex Sans), and a third accent colour (the night's
moonlight and the morning's night blue carry links and the primary button, so failure and healthy
keep their meaning). `scripts/contrast.mjs` checks 66 colour pairs in both themes; the lowest
text contrast is 4.73:1. Relative times are set in the mono face like logs and code.

**D-188 Item 32: the vulnerability watch, a module that needs the internet and says so.** The
module `vuln-watch` (off by default; permissions findings.read, targets.read, net.endpoints,
ui.overview) answers "what is happening in the world" and "what of it is unpatched here".
- *Sources.* The NVD's CVE API 2.0 and CISA's catalogue of known exploited vulnerabilities, both
  authoritative and both free. The owner's SecurityDashboard also used CIRCL; it is not used here,
  because the NVD's own filters give the weekly counts by severity directly and every source is
  one more address the owner must confirm. What was taken from SecurityDashboard (MIT, the owner's
  own, read in a clone outside this repository, nothing copied verbatim): periods fetched one at a
  time with a ledger of what is complete (here weeks, re-asked while the NVD still scores them, at
  most twice a day for 30 days); the NVD's limit kept by spacing requests (6.5 s without a key, 0.7
  s with one); the CVSS fallback chain, here newest version first (4.0, 3.1, 3.0, 2) and the NVD's
  own "Primary" score first; the KEV catalogue as a set by CVE id, counted by the day it was added.
  Not taken: its invented scores for CVEs without one (here such a CVE has no severity), its
  missing filter for rejected CVEs (here they are left out and counted), unbounded fetches without
  timeouts, hard-coded addresses, Chart.js from a CDN.
- *What the NVD really gives.* Recorded on 26 November: of 4,601 CVEs published in the week of 9
  November, the `cvssV3Severity` filter found 5 critical and 94 high; the v4 filter found none,
  even for August. The filter counts only CVEs the NVD has scored itself, and it scores most of
  them weeks later. The chart therefore shows exact totals, the NVD's severities where they exist,
  and "not scored by the NVD yet" for the rest, and the page says why. The per-CVE lookups read the
  CVE record, which carries the CNA's own score, so "here" has a severity for nearly everything.
- *The internet, visible and confirmed.* The manifest gained an optional `network` list (each
  endpoint name, the https address, what is fetched, what an optional key changes); Settings,
  Modules shows it before the module is switched on. Nothing is fetched until the owner presses
  *Confirm this address* on the module's page, which sets the module endpoint (D-110: requests
  never leave it, no redirects, timeouts). The optional NVD key is the endpoint's sealed secret,
  put into the `apiKey` header by the core; the module never sees it.
- *Slowly, from a cache.* A background round every 30 minutes, at most 36 NVD requests without a
  key (about four minutes): the three newest weeks, then the CVEs here, then older weeks, so
  neither view waits an hour for the other. The catalogue once a day. A refusal or an outage (429,
  403, 5xx, a network error) stops asking that source for the round and is recorded; the page says
  "down since ..." and keeps showing what was fetched before.
- *Here.* The core's findings came only to the core so far; a module may now read them with the
  new permission `findings.read` (`api.findings.known()`: the open findings of trivy, apt, dnf and
  wua with the machine, package, versions, severity, whether a fix exists and the pending update
  for it; never another module's). Rows are CVEs, sorted known-exploited first, then severity, then
  how long they have been open; each says where it is and what fixes it ("the pending update ...
  fixes it", or for a container "a newer image is waiting; whether it fixes this shows after it is
  scanned", or "fixed in ..., not yet in a newer image of this tag"). Security updates without CVE
  numbers (Debian's apt, Windows KBs without CVE ids) are listed by package. The page says plainly
  that this is not a software inventory.
- *The chart* is SVG drawn by the app: severity is ordinal, so one hue light to dark (new tokens
  `--sev-*`, checked with the dataviz validator in both themes), never the status colours; "not
  scored yet" is hatched; a legend, a tooltip per bar (also on keyboard focus) and a table with the
  same numbers. The CVEs added to CISA's catalogue are another measure, so they have their own small
  chart instead of a second axis.
Tests: the parsing against answers recorded from the real NVD and CISA (fixtures/), and the module
end to end against a fake NVD and CISA serving them: nothing fetched before a source is confirmed,
the spacing on the fake clock, the order of a round, nothing asked when fresh, the key in the header
and never returned, the rows and their order, the overview card, a source that is down.

**D-189 Item 33: one language model for the app, and reports whose prose is checked.**
- *One place.* The owner sets the language model once, in Settings, Language model (kind, address,
  model, context size, answer limit, a sealed key, a test). Modules ask for it with the new
  permission `llm.use`: `api.llm.config()` (kind, model, address, whether it is on the owner's
  network; never the key) and `api.llm.chat()`. The core sends the request: the three request
  shapes of item 13d (Ollama's native API with num_ctx and think: false, OpenAI-compatible
  endpoints, the Anthropic Messages API) moved from the log module to `services/llm.ts`, so no
  module holds an endpoint or a key for a model and the boundary is kept: a module still cannot
  reach the network or a secret. Considered: a shared endpoint name that every module may read
  (each module would still build its own requests and carry its own copy of the shapes); a
  "model module" others call (modules cannot call each other by design). The log module now
  uses the app's model (permission `net.endpoints` replaced by `llm.use`; its page names the
  model and links to Settings); an installation that had set a model in the log module gets it
  as the app's model once at start, key included (`migrateLlmFromLogModule`).
- *Secrets.* The core removes the secrets it recognises (`redactSecrets`: keys, tokens, passwords,
  private keys) from everything sent to a model, for every module. The log module keeps its own
  pseudonyms for names and addresses when the model is outside the owner's network.
- *The facts come from the app.* The module `reports` (off by default; permissions summary.read,
  llm.use, mail.send, findings.read, targets.read) gets what happened from the core through the new
  `api.summary.period()` (permission `summary.read`: the same data the weekly mail uses, now
  `collectPeriod` in notify.ts, plus the overview's current verdict), and with the vulnerability
  watch on (new `api.moduleActive`) the critical and high CVEs from `api.findings.known()`. The app
  writes every fact as one sentence with its machines, its CVEs and the page where it is checked
  (F1, F2, ...). The model gets the facts and writes a summary and a paragraph per section, citing
  fact ids, as JSON with a schema.
- *The rule, in code* (`check.ts`): every number in the prose (digits, or a number word from two
  to a thousand) must occur in the facts; a CVE id must be one of the facts'; a machine the app
  knows that is not in the facts must not be named; every sentence that states something checkable
  must cite a fact, and every cited id must exist. A report that breaks the rule gets one retry
  with the violations listed; a second violation drops it: it is stored with its reasons, shown as
  dropped, and nothing of it is shown or mailed. Considered: letting the model write the numbers
  and checking them against computed totals (it would invite arithmetic, which the rule forbids).
- *Marked and linked.* Every kept report says "Written by a language model: <model> (<kind>)", the
  model's paragraphs link each cited fact to its page in the app, and the app's own list of facts
  stands under each paragraph. On a schedule (daily or weekly at an hour) the same goes out by mail
  through the app's mail path (`api.mail.send`, permission `mail.send`, which redacts like every
  mail and turns `{{app:/path}}` into links with the app's address); once per slot, never a slot
  that passed before the schedule was set.
- Module API additions: `llm.use`, `summary.read`, `mail.send` and `api.moduleActive`, all additions;
  the module API version stays 1.

**D-190 A job that started in its window is finished, and says when it ran past it.** Item 29.1 asked
what the app does when a window closes before the job can finish. On the lab, the planner started a
Windows patch at 08:49 in a 15-minute window (08:46 to 09:01); it installed, rebooted and checked
health until 09:22, 21 minutes after the window closed, and nothing in the job said so. The app
was right to finish: a window bounds when work may start (an unstarted job is still cancelled when
its window closes, D-073), while stopping Windows Update or apt halfway, or skipping the health
check and the rollback, would leave the machine worse off than finishing. What was wrong is that
the owner could not tell. A job that finishes a minute or more after its window now logs "The
maintenance window closed at HH:MM UTC; the job had started in it and was finished, not stopped
halfway", and its summary ends "finished N min after its maintenance window closed". Considered and
left: predicting a job's length and not starting it late in a window (Windows Update times vary
from minutes to hours; a guess would skip work for no gain). Test: a job whose window closes while it
reboots finishes and says so.

**D-191 A report says what the vulnerability watch's page says: the NVD's rating reaches the core.**
The first scheduled report on the lab (09:08, 26 November, mailed) said "4 CVEs are open on your
machines, none rated high or critical", while the vulnerability watch's page beside it rated
CVE-2026-4738 critical, 9.4 from the NVD. The report's facts used the severity on the core's finding,
which is the image scanner's own (Trivy said medium); the watch shows the NVD's once it has fetched it.
Both are true, but a report that covers "what is unpatched" because the watch is on must not
contradict the watch. The two modules cannot read each other's data (the boundary, docs/modules.md),
so the core carries it: a new permission `findings.rate` lets a module attach a public rating to a CVE
(`api.findings.rate`: severity, score, a short source such as "NVD", one line), stored in the table
`vuln_ratings`, one row per CVE id; `api.findings.known()` gives it as `rating`, beside the finding's
own severity, which is never changed. The vulnerability watch rates every CVE found here from its cache
at the end of each round (also when the NVD is down). The report's fact then reads "CVE-2026-4738
(critical 9.4, NVD) is open on ...; What it is: ...", and without a rating "(medium, the scanner)",
so the reader always knows whose rating it is. Considered: letting the report module read the
watch's records (breaks the boundary), a generic way for modules to share data (much more than this
needs), changing the finding's severity to the NVD's (the Findings page and the scanner's own view
would then disagree with the scanner, and switching the watch off could not undo it). Module API
version stays 1 (an addition). Tests: the reports test with a finding the scanner calls medium and a
rating of critical; the vulnerability watch's test that its round stores the NVD's ratings; the
module host's test of the permission and the checks on what can be rated.

**D-192 The chart says what the NVD's counts are, not what they will become.** D-188 assumed, from
two recent weeks, that the NVD rates most new CVEs some weeks after publication, and the page said
so: recent weeks are "mostly not scored yet and fill in later", the legend "Not scored by the NVD
yet". With all twelve weeks fetched on the lab (26 November) the data says otherwise: the NVD's
severity filter finds a CVSS v3 rating for about 8 of every 100 CVEs of the week of 7 September and
17 of every 100 of the current week; old weeks are no more rated than new ones. The page now states
the share from the data it shows ("in these 12 weeks: N of M, X%"), says that most of each bar is
hatched because most CVEs have no rating there, in older weeks as in new ones, and the hatched part
is called "No v3 rating at the NVD". It also says that the CVEs on the owner's machines are rated
one by one from their own records (which carry the CNA's rating), so the two views are not mixed
up. The legend reads "From the bottom:" in the bars' order, so a segment is found by its place as
well as its colour. Considered: counting severities from the full CVE records (a week's 4,000 CVEs
are two or three pages of 2,000 and several megabytes each, twice a day for the recent weeks: far
past what a homelab module should fetch), and leaving the chart's colours out (the rated part is
still the part with a known severity, which is what the owner looks for). Test: the world view
gives the rated share of the weeks it has.

**D-193 The guests item 29 made are removed before its last test; the lab is quiet while the owner
is away.** Item 29 added `lab-nosnap`, `lab-docker` and `lab-lxc`; the brief says to remove the
guests the session created when the item is done, unless a later item needs them. Only the deadline
test was left, and it runs on lab-linux; the screenshots that needed the extra guests (items 31 to 33)
were taken. So they were removed at 10:44 on 26 November, before the deadline test rather than after:
the same result, and the host's footprint smaller for the hours of waiting. Their targets were
deleted in the app through the UI first, because a target that no longer answers would put a
critical line in the verdict and send a mail; deleting a target deletes its jobs in the app, so
those jobs' logs and pictures are kept in docs/competition/screens/real and the verification log,
and links to them from older reports on the Reports page no longer open. Then as root: the guests,
the two directory storages and the files made for them (docs/lab.md lists each). `SDN.Use` stays in
the role, since the guide's role has it now. For the same reason of a quiet lab: lab-win was taken
out of its ring (it would have been patched at 08:46 the next morning), the report schedule set to
never and the path to the owner's model server closed (item 33), and the vulnerability watch
switched off with both sources unconfirmed, so lab-app does not reach the internet while the owner
is away (it keeps its cache; switching it on and confirming the two addresses brings it back).

**D-194 A second reading of `next` before it reaches main, and what it changed.** While the lab
waited for real time (the deadline test), a separate reviewer read what `next` adds to main, with
the project's rules and nothing of the author's reasoning, and reported nine defects; each was
checked against the code before anything changed, and each fix has a test that fails without it.
- *A saved model key followed any new address or kind.* Saving without a key kept the old one, so
  switching from Anthropic to an OpenAI-compatible address sent the Anthropic key there as a
  bearer token; anyone with a session could collect it the same way. A key now belongs to its kind
  and origin: change either without typing a key and the key is removed. A key is only sent over
  https or to an address on the owner's network, and an address with a user name or password in it
  is refused (it would be stored and shown in the clear).
- *A removed model came back at every start.* The migration from the log module's own endpoint
  (D-189) ran whenever no model was set, so removing the model restored it, key included, at the
  next update. It now runs once (a marker), removes the old row it copied, and removing the model
  removes that row too.
- *Public addresses counted as local.* Every IPv6 literal (no dot) and any name starting with
  "fd" or "fe80" was "on your own network", which turns off the log module's extra redaction. Now
  only private, loopback and link-local IPv4 and IPv6 addresses, names without a dot and local-only
  domains count.
- *The report checker could be passed.* Digits with letters attached ("48h", "3rd"), a count that
  happened to equal the minute of a time in some fact, a lower-case sentence riding on the citation
  of the one before, a clause after a semicolon or a list line, spelled numbers missing from the
  list, and invented names all passed. The rule is now checked per sentence: every number, date or
  time, machine and CVE in a sentence must be in the facts that sentence cites; dates and times
  never count as numbers for anything else; sentences end at any full stop and at line breaks; all
  spelled numbers count and vague ones ("hundreds") are refused; a name with digits is caught as a
  number, and a hyphenated word that starts like one of the app's own names (`lab-…`) must be in
  the cited facts. Ordinary hyphenated words are left alone: the first version of that check
  dropped a good report on the real model ("non-existent"). With the stricter rule the owner's
  model kept 5 of 5 reports in dev, each within the one allowed correction.
- *A mailed report could carry a link or a command.* The facts include text from outside (NVD
  descriptions, task errors); model text with a link, a mail address or code is now refused.
- *Empty PowerShell input ran nothing and reported success.* With no length line, `[int]$null` was
  0; it now exits 97 like any input that ends early.
- *A guest that never came back after its rollback* raised only "job failed" (not mailed at once),
  and the job's clean-up step, skipped, neither held the versions it tried nor kept the safety net
  longer. Now that raises `rollback_failed` ("not back after the rollback"), the versions are held,
  and any job that fails or stops keeps its safety nets for a week from then: after a failed
  rollback the snapshot may be the owner's only way back, and the normal 24 hours could delete it
  first.
- *The model endpoint's answers in error messages* are cut shorter and redacted like everything else.
Left as it is: a module with `findings.rate` can replace another module's rating of a CVE; only the
vulnerability watch has the permission.

**D-195 Closing the session: the gate's last step, its record, and the lab left fresh.** Three choices
in item 34. *The gate's "Afterwards".* D-178 says the lab keeps the apt timers off and the gate removes
only the marker afterwards, but `scripts/lab.mjs` still started `apt-daily.timer` and
`apt-daily-upgrade.timer`; the code was never changed. Read before the closing gate: had it run,
unattended-upgrades would have installed all 125 updates on lab-linux minutes after the gate,
without the app, and left it unfit for the owner's recording of scenario B. Now only the marker
goes. *The gate's record.* Its result can only be written after it ran, so it goes into one commit
on `next` that changes only docs and screenshots (checked: no file outside `docs/` and the
Markdown files differs from the gated commit), and that commit is part of the merge. Running the
gate again for it would test the same code twice and only wear lab-linux. *"Fresh before-test
snapshots".* Each VM's `before-test` is taken again at the very end, after main is deployed to
lab-app. lab-linux and lab-win are first rolled back to their earlier `before-test`, so the new
snapshot holds the starting point every scenario used (125 upgradable on lab-linux; the app's key
and no helper on lab-win), only newer. lab-app's holds the app on main, tidied: no ring has
members (the two rings of item 29 stay, empty), the vanished guests of item 29 removed from the
inventory, lab-linux and lab-win collected at their starting point, nothing held on lab-linux.
Rolled back together, the three agree. The earlier snapshots go in the process (a snapshot name
is unique per VM); for lab-linux and lab-win they held the same starting point, for lab-app the
code of `item-16`. After the merge, checking the lab before lab-app's snapshot showed two things
docs/lab.md had not said exactly (lab-win's update list had changed from 6 to 5 on its own, and
the overview also lists the gate's own rollback). They were corrected in one more docs-only commit,
merged the same way: nothing outside the docs differs from the gated commit e035be4. A second gate
for it would only put another rollback on the overview the owner records.

## Brief continuation 6 (items 35 to 43)

Work is on `next`, which was fast-forwarded to main (54ac553) at the start: `next` was already an
ancestor of main (merged by c160624 and 54ac553), so a fast-forward is "a branch named next,
created from current main" without a second branch name, a force-push or a history rewrite.

**D-196 Item 35: tokens counted completely, in the cloud and on the owner's network.**
- *The script.* `scripts/token-usage.ps1` showed a subagent's log with its name cut to eight
  characters, so two subagents of session 5 both read `agent-af`. A subagent's log is
  `<project>/<session id>/subagents/agent-<17 hex>.jsonl`; it is now shown with its whole name, the
  session that started it (`Huvudsession`) and its task from the `.meta.json` beside it, and is
  counted when its parent session is counted, whether or not it mentions the repository itself (a
  log that mentions it is still counted, as before). A second table gives each session with its
  subagents, which is how ccusage counts a session. Each message id is still counted once, across
  all files. Checked: for the same logs the totals are what the old script gave, and per session
  exactly what ccusage gives (352 576 931, 322 717 308, 357 852 720 and 546 625 438). A new
  `-Until` reproduces the owner's ccusage run of 26 November at 21:20 to the token: 1 546 875 777.
  `-OutDir` lets a test run it on made-up logs (`server/src/test/token-usage-script.test.ts`, which
  skips without PowerShell).
- *The app counts its own calls.* Every call to the app's language model is a row in `llm_calls`:
  time, kind, model, whether the address is on the owner's network, what it was for
  (`<module>.<purpose>`, the module id put there by the host so a module cannot pose as another;
  `settings.test` for the test button), the outcome, the duration, and the tokens as the provider
  reports them: Ollama's `prompt_eval_count` and `eval_count`, an OpenAI-compatible endpoint's
  `usage.prompt_tokens` and `usage.completion_tokens`, Anthropic's `usage.input_tokens` (plus the
  cache reads and writes it counts apart) and `usage.output_tokens`. The provider's numeric usage
  fields are kept as reported beside them. Never the prompt or the answer. A call with no answer is
  counted with no tokens. Recording can never fail the call it records. *"The reports settings
  page"* is read as Settings, Language model, where the model the reports use is set: the counts
  belong to the core (the reports module cannot read them across the boundary, D-111), and that
  page is where an owner looks for what the model costs. It shows the split into the owner's network
  and outside it, totals per model and purpose, and the last 20 calls.
- *Before the app counted (35c).* The app's own stored data has no token counts: neither the
  reports nor the log analyses kept any. But the provider's own log does: Ollama's server log on
  the workstation prints, for every request, the prompt's tokens, how many of them it had to
  evaluate, and the answer's tokens. Those are real numbers, written when the calls were made, so
  they were used instead of re-running the prompts. Every request to qwen2.5:14b or qwen3-vl:8b
  from the workstation since 20 November (35) was matched, to the second, with a record in the app
  or a command in the session logs: the 4 reports on lab-app (6 calls, 2 of them second attempts)
  and its test of the model, the 11 reports in the dev database (18 calls), the 4 log analyses and
  3 model tests in the dev database, and 3 integration-test calls. None was left over; the owner's
  other programs use other models or other machines. Each call is in
  `docs/competition/lokala-token.csv`, with the prompt's whole size and the part the server log says
  was computed outside Ollama's cache (the local equivalent of cache reads).
- *What Ollama's `prompt_eval_count` is.* The first draft of tokens.md said it was the computed part.
  The real run on the lab (26 November, 23:34; three calls through the relay of item 33, opened for
  the run and closed after) showed otherwise: the app recorded 1 744 for a second attempt whose
  server-log line says 207 computed; 1 744 is the prompt's whole size there. So the app's prompt
  tokens are whole prompts, the same measure as the recovered "prompt, whole" column, and tokens.md
  says so. The three recorded calls matched the server log exactly (29 + 6, 1 234 + 304, 1 744 + 262).
- *Not measured* (tokens.md says so): planning in chat with Claude, and ChatGPT's own estimate for
  six rounds of design review.

**D-197 Item 36: five screenshots from the lab, two of them on the website; the overview image left.**
- *How each was made, for real.* (1) A first connection needs an address the app has never trusted,
  and the app has no way to forget a trusted identity (no route removes one), so the dialog was
  shown by adding a new Linux target for `lab-app`, the app's own VM (192.168.1.220), with a new key:
  its test stopped at *Confirm identity*. The fingerprint shown was compared with the VM's key from
  inside, not trusted, and the target was deleted again (its new key went with it), so nothing in the
  app changed. (2) The preflight of lab-linux, every line passed. (3) The calm overview needed four
  things to be true, each done as an owner would: lab-linux patched for real (126 updates, healthy;
  that also ends "rolled back this week", which counts until a later success), scenario D's schedule
  pinned back to v1 (a dry run, then *Run now*: passed), lab-win's held KB890830 offered again, both
  machines in the rings Lab nightly and Lab windows (automatic, delay 7 days, deadline 14 days, so
  nothing runs by itself during the session), and the inventory's new items acknowledged. (4) The
  closing gate's rollback of 26 November. (5) The Rings page with those two rings. The rings lose
  their members again in item 43.
- *The website.* identity.png and preflight.png were replaced as the brief says, cut out of the
  1360 px window at the dialog's own size like the files they replaced: 820 px wide, the height the
  dialog has (478 and 865; the old ones were 581 and 850). The page sets `height: auto`, so nothing is
  stretched. **overview.png was left as it was**, although the calm shot shows the calm state far
  better: its caption says "The overview of the lab in the middle of a day of deliberate failures"
  and its alt text says "five things need attention", and the brief forbids changing text there; a
  calm image under that caption would make the page say something false. The same applies, more
  mildly, to identity.png, whose caption and alt text describe a changed host key; it was replaced
  because the brief asks for it without a condition. The final report gives the owner the exact text
  for both captions and alt texts, and the overview swap, to apply together.
- *Rolled out* as on 26 November: the site's Action built the image (success), Portainer's git
  redeploy of stack 64 only (6.6 s; container fd0a09f25675 replaced by e4629b856b8b), `nginx -t` in
  the new container passed, and identity.png, preflight.png and overview.png answer 200 with
  `Cache-Control: no-cache` at the origin and through Cloudflare; headless Edge loads all of them.

**D-198 Item 37: a Status page that says why, and a wall view, from what the app already knows.**
- *One state per row, the worst reason decides.* Down (does not answer, stopped, gone, node offline,
  not running), problem (rolled back, check failing, job failed, identity changed, sign-in fails),
  being worked on (a job running now), needs a look (held back, past deadline, waiting for approval,
  one failed collection, node unreachable, end of life), healthy, listed. Rows are ordered down,
  problem, needs a look, being worked on, healthy, listed: a machine that is being patched is fine
  right now, so it comes after the ones that need the owner; inside a row a running job outranks a
  hold or a deadline, because it is what is happening.
- *No new probing* (the brief). Health checks run only inside jobs, so "a named health check fails"
  is the last job's: a job that rolled back and whose check after the rollback still failed gives
  "Answers, but its health check still fails after the rollback by <job>: <check>: <what it said>".
  The last job of each kind counts for 7 days, as on the overview's verdict, unless a later job of
  the same kind succeeded. "Stopped in Proxmox" is the guest's status at the last discovery (hourly,
  or *Discover now*), with the time it was seen. A Proxmox node whose API does not answer is down;
  its guests get "its node does not answer, so no snapshot can be taken" (needs a look), because
  they may still answer themselves.
- *Every machine the app knows* includes the guests Proxmox reports that are not targets (listed,
  not managed; templates left out) and the containers of each Docker host, with Liminal's own
  containers marked as part of the app. A row links to the machine: Targets now takes
  `?focus=<id>` and outlines that row. A container links to its Docker host; a guest that is not a
  target to the overview's inventory.
- *Times.* The server sends each reason's time with a word ("since", "until", "seen", "started")
  and the browser shows it in its own time zone, so the text carries no time of its own.
- *The wall view* is `/wall`, drawn by the app outside its frame when signed in: full screen, the
  night look set on the page without changing the owner's theme, large type, a clock, updated every
  30 seconds. It is behind the normal sign-in; no unauthenticated link was built (the brief), and
  docs/status.md says why one would be a password in an address. Items 40 and 41 add their sections
  below the machines.
- *Found on the lab.* `lab.mjs check-add` joins every argument after the exit code into the
  command, so a screenshot name passed after it became part of the check (`test ... S37-1-check-added`,
  exit 2 before and after the update). The app did the right thing with a check that can never pass:
  applied, checked three times, rolled back, checked three times, "still unhealthy after rollback",
  and the Status page said so; that run is kept as the real "check failing" case. In Git Bash the
  command's paths also need `MSYS_NO_PATHCONV=1`. Scenario B then ran as the guide says. On a 390 px
  phone the four columns were cramped: the rows stack as small cards there.

**D-199 Item 38: the app shows its own patch state, and its image was trimmed where the scan said.**
- *What runs.* The version is the build's (as before); the commit and build time are build arguments
  (`LIMINAL_COMMIT`, `LIMINAL_BUILT_AT`) set by `install.sh` and `update.sh`, last in the Dockerfile so a new
  commit changes one layer. The containers' image ids and digests cannot be known from inside a container
  without the Docker socket, which the app does not get (least privilege), so `deploy/lib/record-running.sh`
  writes them after the stack starts to `/etc/liminal/state/running.json`, mounted read only into the
  app; a malformed record is ignored, a record from another commit is said to be one. Found on the lab:
  the script was committed from Windows without its executable bit; the scripts now call it through
  `bash`, and the bit is set.
- *Its own image, offline.* `trivy rootfs /` of the app's own file system, with `--skip-db-update`,
  `--offline-scan` and the cache the image scans keep: the self-scan never fetches anything, so the
  brief's rule for internet access does not come into play; the price is that its database is only as
  fresh as the last image scan of a Docker host, and the page says how old it is (a warning past a week).
  Considered: letting it update the database (a new fetch from ghcr.io, whose downloads redirect to
  another host, which the module rule forbids), and scanning in `update.sh` on the host (only as fresh as
  the owner's updates). Once a day in the background and on *Scan now*; a failed scan keeps the last good
  findings with their date. Findings are counted per CVE and package, by place (OS, npm, other).
- *The verdict.* As for guests: a finding with a fix asks the owner to update; one without a fix is
  counted and listed but asks nothing ("Nothing to install: 52 high findings have no fix released yet"),
  and its severities are named exactly.
- *Fixed from the real scan* (26 to 27 November, Trivy database of 26 November): 0 critical, 63 high, 11 of
  them with a fix. Ten were in the npm CLI that the Node base image bundles (pacote 19.0.2 and 20.0.1,
  sigstore 3.1.0, ip-address 10.1.0, picomatch 4.0.3, brace-expansion 2.0.2 with five CVEs), under
  `/usr/local/lib/node_modules/npm`; the app never runs npm, so the runtime image now leaves out npm, npx
  and corepack (the app's own brace-expansion is 5.0.13 and was not flagged). One was libzstd1
  1.5.7+dfsg-1, fixed in Debian's 1.5.7+dfsg-1+deb13u1, newer than the base image: the runtime stage now
  runs `apt-get upgrade` when it is built. Rescanned on the lab: 52 high, none with a fix; the app healthy.
  No dependency was added or changed. Not changed: `postgres:18-alpine` is shown by digest but neither
  scanned (it would need a registry fetch) nor pulled by `update.sh` (it only pulls the base images it
  builds on); keeping the database image current is `docker compose pull db` before an update, a choice
  left to the owner and named in the final report.

**D-200 Item 39: backup status from Proxmox Backup Server, read only, and a lab server of its own.**
- *Read only by construction.* The client the service gets has one method, `get`; it is built in `index.ts`
  (`transport/pbs-api.ts`: the Proxmox API client with PBS's token header and the same certificate
  pinning), because services may not import transports (the executor boundary test). Paths read:
  `/version`, `/access/permissions`, `/admin/datastore`, a datastore's `namespace` and `snapshots`.
  The token needs `Datastore.Audit` only (role DatastoreAudit); the preflight reads the token's own
  permissions and fails *Token rights* for anything more, naming each privilege and the fix. Found on
  the lab: Proxmox Backup Server gives a token at most what its user has, so the user needs the role
  too; the docs say so. The PBS is not a target (it is not patched, it is read like the mail server is
  written to), so it lives in Settings, Backups with its secret sealed and kept only for the same
  address and token (D-194), its certificate confirmed like a node's.
- *Matching.* A guest's backups are the groups `vm/<vmid>` or `ct/<vmid>` in every namespace of every
  datastore the token sees; the newest gives the age and the verify state. VMIDs are unique per Proxmox
  cluster, so two clusters backing up to one server with the same VMIDs would mix; not handled in this
  version. Read every hour and on *Read the backups now*; a failed read keeps the last list with its time.
- *Shown* on the overview's inventory beside each guest, as one verdict line ("N guests have no backup
  newer than 7 days", the number of days the owner's), and on the Status page: missing or too old needs a
  look, a failed verification needs a look, a fresh verified backup is said quietly on a healthy row.
  Guests that are not targets count on the overview too: a VM nobody patches still wants a backup.
- *The lab server.* The host's own Proxmox Backup Server was not touched, listed or used. A new guest,
  `lab-pbs` (VMID 9010, tag liminal-lab, 2 GB, 16 GB on local-lvm, current Debian 13), got Proxmox
  Backup Server 4.2.14 from Proxmox's no-subscription repository, with the host's own public archive
  keyring copied in. A datastore `lab-store` on its disk; a user and token for the host to back up with
  (DatastoreBackup) and one for the app (DatastoreAudit), their secrets only in `.dev/lab/`; a new
  storage definition `lab-pbs` on the host (nothing existing changed); lab-linux backed up once
  (`vzdump 9002 --storage lab-pbs`) and verified on the server (0 errors). About 15 minutes from
  creating the VM to the verified backup. Everything of it is removed in item 43.

**D-201 Item 40: outside services, as a module that needs the internet and says so.**
- *Which services.* Only official, documented status endpoints that need no account and no key, each
  checked by its documentation and one real fetch from the workstation (27 November): GitHub
  (githubstatus.com/api; `/api/v2/summary.json` 200, 4 KB, no redirect) and Cloudflare
  (cloudflarestatus.com/api, "All endpoints are public and need no authentication"; 200, 224 KB, no
  redirect). Microsoft 365 (admin center and Graph need a tenant sign-in; status.cloud.microsoft
  documents no feed), Steam (the Web API needs a key and has no status interface; steamstat.us is a third
  party) and Battle.net (OAuth; support pages behind a sign-in) have none and are left out, said in the
  manifest, the module page and docs/status.md. The owner can add any Statuspage page by its address.
- *Smaller than the documented summary.* Cloudflare's `summary.json` is 224 KB (every data centre);
  the module asks `status.json` (the overall indicator) and, only when it is not "none",
  `incidents/unresolved.json`, every ten minutes.
- *The internet rule* (D-188's pattern): off by default; GitHub and Cloudflare are the manifest's
  network list, shown in Settings, Modules before it is switched on; nothing is fetched until the owner
  confirms each address (an added service's address is confirmed by adding it); requests go through
  the core's endpoints (that origin only, `redirect: manual`: a 3xx is an error, never followed), with a
  15-second timeout; answers are parsed for known fields only, control characters removed, cut short,
  and shown as text. Cloudflare's page asks for an identifiable User-Agent with a contact; the module
  sends a plain client name and no contact, so nothing about the owner leaves the home.
- *On the Status page and the wall* through a new permission `ui.status` (`api.statusSection`), like the
  overview cards (D-136): plain data, checked by the host (lengths, states, links only http or https
  without credentials) and drawn by the core; links open in a new tab with noopener and noreferrer.
  Module API version stays 1 (an addition).
- *Real run* on lab-app (27 November, 00:53): the module switched on through Settings, Modules (with its
  restart), both addresses confirmed on its page, *Check now*: GitHub "All Systems Operational",
  Cloudflare "Partially Degraded Service" with its live incident about Workers events; the section on the
  Status page and the wall. Then *Stop checking* on both and the module switched off again: no address
  is confirmed and nothing is fetched.

**D-202 Item 41: Portals, links and nothing more.**
- *Stored* as one settings row (`portals.list`, at most 100 links; `portals.wall` for the wall), not a
  table: a short list the owner edits by hand needs no migration. Each link: a group (default "Other"),
  a name, an address and a note, control characters removed and lengths cut on the server.
- *Checked* when saved: `new URL`, http or https, a host, no user name or password, at most 500
  characters; the page renders a link only if it starts with http:// or https:// as well, and always
  with `target="_blank" rel="noopener noreferrer"` (read back from the page on the lab). React writes
  the name and note as text.
- *Never fetched*: no route visits an address, and the test replaces `fetch` to show nothing is asked.
  No reachability (the brief): a later version could ask the browser, never the server.
- *Suggested* only from what the app knows: Proxmox targets (`https://<address>:<apiPort>/`), the backup
  server (`https://<host>:<port>/`), the app address in Settings, Mail; an address already listed is not
  suggested again.
- *On the lab* (27 November): the three suggestions added through the form (pve-p1, lab-pbs, the app
  itself), the wall display turned on, the wall shot; both themes at 1360 and 390 px.

**D-203 Item 42: ntfy and Discord next to mail.**
- *Which events, which words.* Exactly the ones mailed at once (`immediateLabel`, now shared by the
  mail and the channels: `IMMEDIATE`, failed jobs when the owner chose that, a module's mail-now events),
  grouped by the same heading, with the text of `composeEventMail` minus the mail footer (it names the
  mail settings) and plus one line with the app's address. Checked on the lab: ntfy's message is the
  mail's text, word for word, up to the footer. Not the weekly summary: it is a report, not an event.
  Whether or not mail is set up; a channel gets only events raised after it was added, and only from
  the last day, so adding one never sends a backlog.
- *The address is a secret* (a topic or a webhook URL lets anyone post or read): sealed per channel
  (`channel:<id>`), the optional ntfy token separately; the API returns only the origin (`https://…/…`);
  the audit log gets the origin only. An error never names it: every channel's address, path parts and
  token are cut out of any error, and only a server's short `error`/`message` field is kept. Found in
  the tests: a server's answer could echo another channel's topic.
- *Checked when added*: Discord only `https://discord.com` (and discordapp.com, ptb, canary)
  `/api/webhooks/<id>/<token>`; ntfy https, or http to an address on the owner's network (the rule of
  D-194 for keys), ending in a topic; no credentials, no query. Sending: no redirect followed (a 3xx is a
  failure), 15 seconds; ntfy by its JSON publishing (the topic and title in the body, so nothing
  non-ASCII goes in a header); Discord with `allowed_mentions: { parse: [] }`, 2000 characters at most.
- *Delivery per channel* is a new column `events.channels` (id to status, attempts, time, error), merged
  in the database: found in the tests, writing the whole object from one channel overwrote another's
  record and the next round sent again. Retries 1, 2, 4, 8, 16 minutes, then given up, as mail.
- *Real run* only with ntfy, inside lab-app (the brief): `binwiederhier/ntfy:v2.11.0` (pinned; digest
  4a7d0f0a…) on the app's compose network, its port on lab-app's loopback only; the channel added through
  Settings with the address `http://lab-ntfy/<topic>` (on the owner's network: a name without a dot);
  *Send a test* arrived; then scenario D's failing v2 run once: rolled back, mailed to the lab catcher
  and published to ntfy with the same title and text, the scenario's secret in neither. Then the channel
  removed in the app, scenario D back on v1 (passed), the ntfy container and image removed. Nothing was
  sent to a public ntfy server or to Discord; Discord only against fakes.

**D-204 Item 43: a second reading of this session's work, and what it changed.** A separate reviewer
read everything `next` added since 54ac553 (security and correctness; fetching from the internet, stored
secrets, addresses the owner typed), with the rules and none of the author's reasoning, and reported two
medium and five low findings. Each was checked against the code first; each fix has a test that fails
without it.
- *The backup token's extra rights could pass unseen (medium).* Proxmox Backup Server's
  `/access/permissions` gives each privilege's *propagate* flag, not whether it is granted: a role given
  without propagation comes back as `false`. The preflight read `false` as "not granted" (and the test
  said so), so DatastorePowerUser without propagation passed as "only Datastore.Audit", and a
  non-propagated DatastoreAudit failed. Now a privilege that is present is granted.
- *Backups matched by VMID alone could belong to another guest (medium).* Two standalone nodes with the
  same VMID, or several nodes in namespaces of one server, made one guest look backed up by another's
  backups. Now a guest whose type and VMID another guest also has, or whose backups are in more than one
  namespace, is *Backup unclear*: neither fine nor lacking, a line on the overview, a reason on the
  Status page. Matching by namespace per node is left for a later version.
- *A mistyped backup host broke the Portals page (low)*: `192.168.1.300` passed the address check and
  made the suggestion throw. The check now asks the URL parser too, and the suggestion is guarded.
- *An empty secret kept the old token for a new address (low)*, through the API only: now anything but
  "left out" removes it unless it is a new secret.
- *A database error during a self-scan could end the process (low)*: `scanSelf` now never rejects, and
  the route catches as well.
- *A module endpoint's answer was read whole before the limit (low)*: `readCapped` reads at most 8 MB and
  cancels the stream.
- *A busy day could starve the channels (low)*: they read the oldest 500 events of the day before
  filtering; now only the events that may go out at once, newest first.
Nothing was found in the fetching rules of the outside-services module, the channels' secrets and
errors, the language-model counts, the rendering of addresses, the routes' authorization, the Status
page, the deploy scripts or the token script.

**D-205 Closing the session (item 43).** The review's fixes (D-204) went in before the gate, so the gate
tested them: it passed on `next` at c2e3f1c (scenario B: rolled back after the failed check and healthy
again; `qmsnapshot`, `qmrollback` and `qmstart` by `liminal@pve` OK; the old kernel 6.12.41 and libc6
2.41-12 back; the marker check 0; 126 versions held, then offered again). Its record and two marked
corrections of the entry draft are a docs-only commit (nothing outside `docs/` differs from c2e3f1c),
and `next` was merged into main with a merge commit (a00965e), as D-178 and D-195 say. The pinned gitleaks
over all branches: 30 findings, all of the harmless classes going-public.md lists (public host-key
fingerprints in the lab's transcripts, the made-up scenario D secret, test values, a private-key stub), new
this session only of those classes (two transcripts, a made-up backup-server secret in a test); and no
value of `.dev/lab/` (passwords, token secrets, private keys) in any commit or in the tree.
*The lab left for the owner*: main on lab-app; lab-pbs, its storage and files removed (D-200); no ring with
members; the outside-services module off with nothing confirmed, the vulnerability watch off, no backup
server, no channel; lab-linux and lab-win rolled back to their `before-test` and collected (126 updates
pending on lab-linux, none held; 5 on lab-win, none held), then a fresh `before-test` on all three,
lab-app's last. KB890830 on lab-win is no longer held: it was offered again for the calm overview of item
36, and holding it again would be an owner's choice; docs/lab.md says what happens if it hangs again. The
docs written after the merge (this record, the lab's state, the token count) are docs-only commits on
`next`, merged the same way.

**D-206 Item 44: the demo, a pretend home that cannot reach anything real.** A stranger should see the
app work in five minutes without owning a Proxmox host, and the demo must never become a way to touch a
real machine or a real database.
- *One command*: `docker compose -f docker-compose.demo.yml up --build`, then http://localhost:8080/ and
  `demo` / `demo`. The compose file builds the Dockerfile's new stage `demo` (the runtime without Trivy,
  with `LIMINAL_DEMO=1` built in) and a Postgres whose data lives in `tmpfs`. The default target of the
  Dockerfile is still the app, unchanged in what it contains (the runtime split into a stage of its own,
  Trivy added on top). No prebuilt image is published: that would need a registry and a visibility the
  owner decides; building from the source takes minutes the first time (docs/demo.md has the measured time).
- *Only the environment turns it on*: `LIMINAL_DEMO=1` read from the process environment at start, never
  from the dev `.env`, a setting or the database; a test checks that no setting names it. It refuses a
  database that holds a user, target or credential it did not make (`prepareDemoDatabase`), and a normal
  start refuses a database the demo made (`refuseDemoDatabase`, by its marker row `state:demo.database`, which only records who made the database and turns nothing on). Its database is
  emptied and the story played again at every start, so a demo never mixes with a real installation.
- *Nothing real can be reached*, three ways: the provider registry's new mode `demo` builds no real
  provider at all, and the targets service refuses any address that is not `fake:`; an allow-list of
  routes (`demo/policy.ts`: jobs, approvals, preflight, collection, rings, holds, checks, scripts,
  schedules, portals) answers every other change with "Switched off in the demo", so targets,
  credentials, trust, mail, channels, the language model, the backup server, module switches and
  addresses, restart and password change are refused, and anything added later is refused until someone
  lists it; and a guard under every library (`demo/guard.ts`) refuses any socket except to the
  database's host and port, any DNS lookup of another name, UDP and child processes. The guard is
  tested with a raw socket, fetch over http and https, DNS and spawn; fetch and SSH go through the same
  `net.Socket.prototype.connect`. The backup and self-scan background tasks are left out in the demo,
  its image scanner answers from a fixed list (made-up ids with the impossible year 0000, `CVE-0000-0101` and so on: real 2026 CVE numbers already reach the 90000s, found in item 47), its mailer
  refuses, and its secret key lives only in memory.
- *The history is made by the app*: `demo/seed.ts` adds the pretend home (`providers/fake/demo-home.ts`)
  through the services the UI uses, then runs the real job engine against the fakes on a clock set back
  up to 20 days: dry runs, three good patches, a container update, git01's failed health check and
  rollback with its versions held, dc01 approved and patched, then a new update the real planner puts
  in front of the owner for approval, and app01 past its deadline after joining its ring late. Nothing is
  inserted into the job tables by hand. The rings' windows are set hours away from the start, except the
  approval ring's, which is open, so a visit is not interrupted by a planner run.
- *Watchable*: a visitor's job runs on the real clock, but the demo's runner keeps a tenth of every wait
  (`RunnerOptions.waitScale`) and looks for work each second, and each package takes 1.5 s; web-lab fails
  its check and rolls back in about a minute. Both are said in docs/demo.md.
- *Labelled*: `/api/v1/auth/state` carries `demo` (the account) only in the demo; the UI shows a fixed,
  unclosable label above the menu on every page, on the sign-in page (which names the account and can
  fill it in) and on the wall view, and the browser title starts with "Demo".
- *Localhost by default*: the compose file publishes on `127.0.0.1:8080`; `LIMINAL_DEMO_BIND` and
  `LIMINAL_DEMO_PORT` change it. The demo serves http, so its cookie is not `Secure` (it follows TLS, as
  before).
- The boundary test now treats `demo/` as a second composition root: it may import the fake world and the
  registry, never a real provider or a transport.

**D-207 Item 45: the README for a stranger, and what it shows.** A visitor decides in a minute, so the
README says what the app is in two sentences, shows a real rollback, gives the demo command, the real
install in four steps, what undo means per kind of machine, what is real and what only faked, the
modules, the security model, the licence, contributing and how it was made; everything else moved.
- *The moving picture is new and real*: the B-frames of item 25 are real but in the old look and the
  morning theme, and the brief wants the new look in the night theme. So scenario B ran again through the
  gate on `next` (ed3ef76) with frames in the night theme (`node scripts/lab.mjs gate c7-frames --frames
  <dir> --scheme dark`, a new option of the lab script): it passed, checked from outside. 121 frames, one
  every 2 s; `scripts/frames-to-gif.py` (Pillow on the workstation, a tool, not a dependency) keeps every
  second one, the top 760 px, 860 px wide, one palette: 61 frames, 1.7 MB,
  `docs/competition/screens/real/B7-rollback-night.gif`. The frames themselves (20 MB) are not committed;
  the gate's own shots are. The Status page shot (`R45-status-dark.png`) is from the same lab right after.
- *Moved, not lost*: the old README's requirements, install details, every day, update, backup, where
  things are, the documentation table and development are now docs/install.md, linked from the README;
  the docs table also lists demo.md and verification-log.md.
- *Only true sentences*: "the preflight fails anything with more rights than needed" held only for the
  backup server's token (D-200), so the README says that; "Proxmox VE 8 or 9" became "the guides cover 8
  and 9; it ran for real on 9.2"; apt is real, dnf is listed under fakes until item 48 says otherwise.
- *README.sv.md* is the same content in Swedish without dashes as punctuation; the guides it links stay in
  English and it says so.
- *Followed*: `scripts/check-links.mjs` (new) follows every link and picture in both files, docs/install.md
  and docs/demo.md: every relative path exists, the demo address answered. The demo commands were run as a
  stranger would, from a fresh clone of the repository from GitHub (branch `next`, since main does not have
  the demo yet), with `LIMINAL_DEMO_PORT=8090`: built, answered on 127.0.0.1:8090 only, and *Patch* on
  web-lab and on docker01 in headless Edge did what the README says. The install commands are followed in
  item 46 on a fresh lab guest.
- *Found on the way*: the overview listed a machine once per rollback ("lab-linux, lab-linux, lab-linux,
  lab-linux"); it now says "lab-linux (4 times)", with a test. And the test tooling's headless Edge was never
  fully closed: about 150 browsers (1 144 processes) from this and the last session still served their
  debugging ports, and a run that picked one of those random ports drove an old lab page, which showed as
  console errors from the lab's address. `scripts/lib/cdp.mjs` now closes the browser over CDP, kills the
  process tree, and never uses a port that answers; the leftovers were stopped by process id.

**D-208 Item 46: the install guide tried as a stranger, on a fresh lab guest.** The README and the guides it
links were followed on a new Debian 13 VM, `lab-fresh` (VMID 9020, the current Debian 13.8 cloud image, 2
vCPU, 2 GB, 20 GB on local-lvm, tag `liminal-lab`; only the lab admin's key and the guest agent prepared,
`deploy/dev/lab/lab-fresh.user-data`), typing only what the text says, as root through `sudo -i`.
- *One step differed, as the brief allows*: the repository is private, so `git clone https://github.com/...`
  became a clone of a git bundle of `next` copied over SSH (`git clone -b next /tmp/liminal-homelab.bundle
  /opt/liminal-homelab`): the same checkout, without GitHub credentials on a lab machine. Two things were
  the lab's state, not the guide's: the Proxmox user `liminal@pve`, the role `LiminalPatch` and the token
  `patch` exist already, so `pveum user add` and `role add` answered "already exists" and the token's stored
  secret stood in for the one `token add` prints; and lab-linux has the `liminal` user already, so `useradd`
  answered the same. Every other line ran as written, the key with `from="<lab-fresh's address>"`.
- *Round 1* (01:58:39 to 02:03:04 UTC, 4 min 25 s, typed by script): install.sh in 1 min 23 s, the
  printed fingerprint the same as the certificate the browser was given, the setup page, the token as a
  credential, the node (inventory only) with its TLS fingerprint compared with the guide's `openssl x509 -in
  /etc/pve/local/pve-ssl.pem` line, lab-linux with a new key, linked to its VM by itself, *Preflight*: Ready,
  the dry run: "preflight passed; the plan is ready". Found: the credential and target forms ask for a
  *Name* that neither guide mentions; "as root" says nothing about signing in as another user, as on a
  Debian cloud image (`sudo -i`); and the README said *Dry run* where the UI's path is *Preflight*, then
  *Next: dry run*. The guides now say so (2c651d9).
- *Round 2*, from the guest's clean snapshot with the corrected text (02:07:08 to 02:09:24 UTC, 2 min
  16 s): no correction needed. The times are a script typing; a person reading the guides takes longer, and
  that was not measured.
- *Removed afterwards*: VM 9020 with its disk, its seed ISO and user-data on the host; its host key, SSH
  entry, secret key copy, bundle and config on the workstation (the install logs stay in `.dev/lab/`).
  lab-linux rolled back to `before-test` (its key file held lab-fresh's key), and lab-app's test of it passed.
- The lab script can now drive a second app VM (`LIMINAL_LAB_APP`, `LIMINAL_LAB_HOST`, `LIMINAL_LAB_TAG`);
  its shots carry that VM's name, because the first run of `setup` overwrote item 24's real
  `00-first-sign-in-overview.png` (restored from git at once).

**D-209 Item 47: which known vulnerabilities wait on my machines, joined to the updates that fix them.**
- *In the vulnerability watch, not the core*: everything fetched from the internet stays in the module that
  already does so with the owner's confirmation per address (D-188); the core only stores and shows what a
  module says, through two new permissions: `updates.read` (open pending updates with the OS release and the
  source package) and `updates.annotate` (per pending update: the CVEs it fixes, those in CISA's catalogue,
  the source and when it was fetched; table `update_fixes`, migration 0018, with `rings.fast_kev`).
- *The sources, each checked by its documentation and one real fetch on 27 November*: Debian's security
  tracker (`/tracker/data/json`, linked from the tracker's home page as all its information in JSON; 92.9 MB,
  keyed by source package, a fixed version per release), Ubuntu's security notices (the Ubuntu Security API,
  documented in its OpenAPI `spec.json`; per notice the binary packages of a release with their fixed version,
  and the CVEs), and Microsoft's Security Update Guide (the CVRF API v3, no key: `/cvrf/v3.0/updates` lists
  the monthly documents; a document, about 20 to 32 MB, maps each CVE to the KB numbers that remediate it).
  CISA's catalogue is the module's existing one. No account, no key, https only, no redirect followed.
- *Large answers*: a module's request reads at most 8 MB (D-204), so the host gained `http.jsonValues`, which
  reads a JSON answer as it arrives and keeps only the paths a module asks for (`lib/json-select.ts`, tested
  byte by byte against JSON.parse; the real Debian file in 1 s with 106 MB of heap, keeping 8 packages).
- *"Fixes"*: an update fixes a CVE when the installed version is older than the version that fixed it and the
  update's version reaches it, compared as dpkg does (the module's own `dpkg-version.ts`: epochs, `~`). Debian
  is matched by source package and source versions, so the state collection now records each pending update's
  source (`dpkg-query` and `apt-cache show`, read only); the signed kernel is tracked as `linux` by the binary's
  version. Ubuntu is matched by binary package; Windows by KB number, plus any CVE Windows Update itself names.
  An update no source mentions gets no statement at all; the UI says that updates without a CVE are not known
  to be safe.
- *Costs*: Debian once a day at most and with If-Modified-Since (a 304 costs nothing) unless a new source
  package appears; Ubuntu newest first until a known notice, at most a year back; Microsoft the newest four
  documents, each again only when its CurrentReleaseDate changes. Requests 1.5 s apart per source.
- *Shown*: the machine's update list (known exploited first, the count and the first CVEs, the source and
  fetch time), one overview line ("N machines have a known exploited vulnerability waiting", linked to
  Findings), a section on the Findings page, a Status page reason ("Exploited CVE waiting"). CVEs without one
  known exploited are information, not a problem by themselves.
- *Known exploited first* (a ring setting, off by default): an update that fixes a CVE in CISA's catalogue
  skips the ring's waiting days and is due in the next window; the deadline, window, safety net, health check
  and rollback stay, and an approval ring still asks. The planner's job names those updates
  (`params.knownExploited`). On Linux a job installs every pending update, so the others come along; the ring
  form says so.
- *Found on the way*: real 2026 CVE numbers already reach 111497, so the demo's made-up ids moved to the year
  0000; the first real round on the lab stored exactly 5000 CVEs for lab-linux's kernel update, a cap in the
  host, while Debian's tracker says 7577 (counted again from the file on the workstation): the cap is now 50 000
  with a test of 8000.

**D-210 Item 50: a watch on certificates, only of what the app already knows, by a handshake that sends nothing else.**
- *What is watched.* Each Proxmox node under Targets (its address and `settings.apiPort`, 8006 by
  default), the backup server of Settings, Backups (its host and port), the app's own certificate (the
  file `cfg.tls.cert`, read from disk without a connection; none when the app serves http) and the
  addresses the owner adds in Settings, Certificates as one host and one port, with a name (at most 50).
  An address known twice is read once, under its first source (node, backup server, own, added); a
  manual entry that duplicates one is refused when added, and if a node is added later on a manual
  entry's address the entry is merged into it ("also added by you") and can still be removed. Nothing is
  ever discovered: the host field takes one host name or one IP address; a URL, a path, a user, a
  wildcard, a range (`1.2.3.4-20`) or a subnet (`/24`) is refused with a message, never expanded; the port
  has its own field (1 to 65535). Addresses that start with `fake:` are left out everywhere (the dev fakes
  and the demo).
- *The connection.* `transport/tls-cert.ts`: `tls.connect` with the host name as SNI (none for an IP),
  `rejectUnauthorized: false` because the certificate is only read (self-signed is normal at home and
  nothing is sent that a wrong certificate could expose), the peer certificate taken on `secureConnect`,
  then `end()` (the client's Finished and TLS's close_notify go out, then FIN) and `destroy()` after a
  second at most. No HTTP request, no application data, no credential. Found in the tests: `destroy()`
  right after `secureConnect` cut the client's Finished, so the server never completed its side of the
  handshake (a handshake error in its log); `end()` lets it complete, and the test checks the server saw
  a completed handshake and zero bytes of application data. One 10-second limit for the connection and
  the handshake; Node's default minimum of TLS 1.2 is kept (a server that offers only older TLS is said
  to, found in the tests: OpenSSL's "alert protocol version" was not mapped at first); OpenSSL's codes and
  source paths are cut from errors. Like the backup client (D-200) it is registered in `index.ts`
  (`setCertificateReader`), because services never import transports; the demo registers a reader that
  refuses. The parser (`lib/x509.ts`, Node's `X509Certificate`) is shared with the own-file read:
  subject CN, issuer (CN and O), subject alternative names (DNS and IP, at most 50), validity, SHA-256
  fingerprint, and self-signed = issuer equals subject and its own key verifies the signature (not
  `checkIssued`, which also wants keyCertSign and calls a typical self-signed leaf "not self-signed").
  Every text in a certificate is untrusted: control characters removed, lengths cut, React writes it as
  text.
- *When.* A background task `certificates` every 6 hours (persisted, so a restart does not re-read), and
  *Check now*; adding an address reads that address alone at once. Four at a time. All reads go through
  one in-process queue, so Check now never races the task. The demo leaves the task out (`DEMO_SKIPS`),
  `checkCertificates` returns at once in the demo, and none of the routes is on the demo's allow-list.
- *Stored without a migration* (another item adds one at the same time): the setting
  `certificates.warnDays` (DEFAULTS, 21, 1 to 365), the owner's list as the settings row
  `certificates.manual` (like `portals.list`, with `updatedBy`), the results as `state:certificates.results`
  (per key: last attempt, ok, error, failing since, the last good certificate and when it was read).
  A failed read keeps the last good certificate with its date; days left are computed from `notAfter` on
  every request, so they count down without a new read and an unreachable server's certificate still
  warns.
- *Where it is said.* The overview (D-100): *N certificates have expired* (critical), *N certificates
  expire in fewer than 21 days* (warning), and *N certificates could not be read for more than a day*
  (warning; not for a Proxmox node, whose API its discovery already reports), each linked to
  `/settings#certificates`. The Status page (D-198): a node's certificate is a reason on its row through
  `addStatusReasons` (expired: problem, "Certificate expired"; inside the number of days: needs a look,
  "Certificate expires"; otherwise quietly healthy); the backup server, the app and the added addresses
  are not machines, so they are a core section **Certificates** below the machines (and on the wall), drawn
  like a module's section (item 40) through a new `addStatusSection` in machine-status.ts; its rows carry
  their own badge word and the time beside the text (`when`: "until", "expired", "checked"), so the
  browser shows it in its own time zone. Considered: a row per certificate in the machine table (they are
  not machines, and the table's counts would change meaning) and leaving them off the Status page (the
  wall is where a household looks).
- *Notifications.* Two event types in `IMMEDIATE`: `certificate_expiring` (warning) and
  `certificate_expired` (critical), so mail and ntfy and Discord send them like the other events that go
  out at once (D-203). The dedupe key is `certificate:<stage>:<host:port or self>:<fingerprint>`: each
  certificate and stage is told once; a renewed certificate is a new one; a certificate already expired
  when first read is told as expired only; a node's event carries its target id. The body says where to
  renew and, for a node or the backup server, that the pinned fingerprint must be confirmed afterwards.
- *Built beside the other items*: on a branch of its own (`item-50`, 1f9ea97) by a second agent of the same session, with its own databases and ports, merged into `next` (a6d2c32); this record was its notes.
- *Real run on the lab* (after the merge): on lab-app a certificate made with `openssl req -x509 -days 10` and served by a throwaway `openssl s_server` on port 8444, added as an address in Settings, Certificates: "9 days left", issuer, names, fingerprint as `openssl x509` printed it; the overview line, the Status section, and the mail "certificate expires in 9 days" in the lab catcher at the first notifier round. pve-p1's API certificate (713 days, PVE Cluster Manager CA) and lab-app's own file (823 days) read beside it, both fingerprints those in docs/lab.md. The server's log: a completed TLS 1.3 handshake, then the close, no application data. Found there: a first `s_server` under `systemd-run` ended at the first connection because its stdin was closed (the lab's mistake, not the app's); with stdin held open it served every check. The address removed in the page, the server and its files removed.

**D-211 Item 49: what is installed where, read with the state collection, and the app's own changes told
from changes outside it.**
- *Read in the collection that already runs*: the Linux state script gained one section, `##installed-dpkg`
  (`dpkg-query -W` with status, package, version, architecture, source package) in the apt branch and
  `##installed-rpm` (`rpm -qa` with `epoch:version-release` written as dnf writes it, architecture, source
  rpm) in the dnf branch; the Windows state script gained a block that reads the uninstall entries in HKLM,
  64-bit and 32-bit views (DisplayName, DisplayVersion, Publisher, InstallDate), leaving out entries without a
  DisplayName, with `SystemComponent=1` or with a `ParentKeyName`, as Programs and Features does. Same SSH
  session, nothing installed, no agent, no root and no elevation needed. Proxmox nodes with an SSH key get it
  from the same script; Docker hosts have no list (their containers are on Targets).
- *winget is left out, and said so*: `winget list` contacts its sources on the internet from the target and
  needs the App Installer for the signed-in user, which the app's administrator over SSH often lacks; the
  uninstall entries are what winget itself lists as installed for desktop programs. The page and the doc say
  "what winget reports is not shown"; per-user (HKCU) entries and Store/MSIX apps are not read either.
- *Bounded and safe on failure*: at most 20 000 entries per machine (`MAX_INSTALLED`), fields cut at fixed
  lengths; a list cut off (no `rc=` line, no `##end`, over the limit) is stored as incomplete and nothing
  missing from it counts as removed; an error, or an empty answer from a machine that had a list, keeps the
  last list and shows the error; storing it never fails a collection. The list never goes into
  `target_states` (it is split off in `collectTargetState`).
- *Storage with history, never a copy per collection*: migration 0019: `installed_packages` (the current list,
  unique per machine, name, architecture, version), `installed_changes` (added, removed, or one version out and
  one in as "changed", with the collection that saw it and the one before, `by_app`, `job_id`, `why`), and
  `installed_scans` (per machine: source, last and previous collection, the baseline, count, incomplete, last
  error, `settled_job_ids`). The first list is the baseline: nothing in it is a change. Changes are kept 400
  days. One machine's lists are stored one at a time (a transaction-scoped advisory lock), and a reading older
  than the one stored is ignored, so overlapping collections (a patch job's own and the hourly one) never count
  a change twice.
- *The app's own change, or outside the app* (services/installed.ts `explainChange`, tested): a job explains a
  change when its apply or rollback step ran between the two collections that saw it and (1) it rolled back a
  snapshot or backup: every change in that time; (2) a Linux patch: every change (the job reads the list right
  before and after it, and apt or dnf install what the upgrade needs besides the plan); (3) a Windows patch: a
  change to an entry published by Microsoft (Windows Update also updates some Microsoft programs; KBs are not
  entries); (4) a software install or removal: the package it named, plus on Linux packages added with an
  install or removed with a removal; on Windows an entry named like the winget id or the package's name; for a
  zip or script install whose entry is named otherwise, an entry added or changed (removed for a removal) in
  that time, marked "its entry is not named like it". A plain script is the owner's own code: outside. A job
  explains changes only up to the first collection after its change ended (`settled_job_ids`, exact also when
  timestamps are equal); a job's change has ended when no apply or rollback step can still run. Action jobs now
  keep what they touch in their memo (`touches`: kind, op, package name, winget id or zip name; never a secret).
- *Not a Status reason or an overview line*: on machines where unattended-upgrades or a person installs
  software, outside changes happen every day; the Status page and the verdict are for what needs the owner.
  They are on the page (per machine at its last collection, and over 7 or 30 days).
- *The page* is "Installed" at `/installed` (the menu already has the module page "Software"): search, a name's
  detail (versions side by side, the pending update on each machine and the CVEs it fixes with source and fetch
  time, the machines of the same kind without it, its changes), versions that differ, changed outside the app,
  machines with their whole lists. Read-only GET routes only, so the demo needs nothing in its allow-list.
- *Found on the way*: a test with all timestamps equal showed that a time window alone made a finished job
  explain the next collection too; `settled_job_ids` fixed it. A collection made while a patch waits for its
  health check must not settle the job, or the rollback after it would count as outside: settled only once no
  apply or rollback step can still run (test). The first whole test run hung: inside the locked transaction the
  job lookup asked the pool for a second connection, and with four collections at once (the test pool has four
  connections) every transaction waited for a connection none would free; the lookup now runs in the same
  transaction, and a test runs eight collections at once (it fails on the old code with "a deadlock"). The live
  demo collects again at start, so "the last collection" is often empty there: the page's default is 7 days.
- *Built beside the other items*: on a branch of its own (`item-49`, a4c11d0) by a second agent of the same
  session, with its own databases and ports, merged into `next` (f2d4500); this record was its notes.
- *Real run on the lab* (`next` 359ffed, 27 November): lab-linux from dpkg, lab-win from the registry and
  lab-dnf (item 48's AlmaLinux guest) from rpm, each count equal to the one read from outside; changes made by
  root outside the app (a package with apt and with dnf, a registry entry) shown as outside, added and removed;
  the app's winget install and removal of 7-Zip and its patches of lab-linux and lab-dnf shown as the app's
  with their jobs; root's rollback of lab-linux by hand shown as outside. Found there: the name's detail broke
  "amd64" mid-word at 390 px (fixed, 13059bc). docs/verification-log.md.

**D-212 Item 48: fakes made real on the lab, each with a case that fails, and the labels taken off only for what ran.**
- *What ran for real* (docs/verification-log.md, 27 November): a PowerShell script through the helper on a
  schedule with a secret, and a version that fails, rolled back by a real snapshot; zip packages detected by a
  registry value and by a command (installed, nothing to do, removed); a Linux package installed and removed
  through the Software module behind a snapshot; Ubuntu 24.04 with apt and AlmaLinux 9 with dnf, each a good
  patch and scenario B rolled back; a guest whose disk cannot snapshot, rolled back from a backup on a Proxmox
  Backup Server and then patched with a backup as its safety net; and the status cases: a stopped container, a
  missed deadline, an approval waiting, a backup that failed verify, a backup server that does not answer.
- *The labels came off only for what ran*: the app's note that Windows scripts and detection were verified only
  against fakes (`windowsFakesOnly`, d78e217), and dnf, Ubuntu, PowerShell scripts and detection in the READMEs'
  list of what ran only against fakes. Still listed there: Fedora and RHEL themselves (dnf ran on AlmaLinux, a
  rebuild of RHEL; Fedora's dnf 5 did not run), Windows Server 2019 and 2022, clusters, a Proxmox VE node whose
  API is down (the backup server's was). The overview's "Built, not yet tried on a real machine" (D-151) held
  only the scheduled jobs and, for a while, item 49's page; it now names what is built and still untried
  (clusters, several domain controllers, Discord, hosted language models, Ubuntu's notices, Fedora and RHEL,
  Windows Server 2019 and 2022), which earlier sessions had listed only in the README.
- *The guests* came from official cloud images, each checked against the checksum file published beside it
  (`deploy/dev/lab/fetch-images-c7.sh`): Ubuntu 24.04's release build of 14 August 2026 and AlmaLinux 9.8's
  GenericCloud build of 10 August 2026 from the project's archive. The brief allowed Rocky or Alma; AlmaLinux's
  archive keeps the dated 9.8 build, one minor release behind, so real updates (9.8 to 9.9) waited. Neither
  updates itself between runs (unattended-upgrades off on Ubuntu, `dnf-makecache.timer` off on AlmaLinux), as
  on lab-linux. AlmaLinux's guest agent refuses `guest-exec`, so the host key the lab compares before the app
  trusts it could not be read through the agent as on the Debian guests: the seed carried a host key made on the
  workstation (its private half only in `.dev/lab/`, deleted with the guest).
- *The backup server* was a lab-only Proxmox Backup Server again (VM 9010, as in item 39, and removed again); the
  one already on the host was not touched or listed. The app read it with a token that has DatastoreAudit only
  (D-200), and the restore ran as `liminal@pve` with the role as the guide gives it.
- *Every failure was made for real, never by editing the database* (D-185): `docker stop` for the container; for
  the deadline, a ring whose deadline counted from the day lab-linux's updates were really first seen; for the
  verify, root damaged one chunk file in lab-pbs's datastore and ran a verify there; for the server, root
  stopped `proxmox-backup-proxy` and started it again after.
- *Found*: a stopped backup server was said to refuse "the API port (default 8006)", Proxmox VE's; the message now
  names the port that was asked and the product's own default (8007 for the backup server), with a test
  (359ffed). `scripts/lab.mjs` overwrote a committed screenshot of item 29 (restored); it now refuses a name that
  is committed and adds a suffix.
- *Removed afterwards* (docs/lab.md): the four guests, the storages `lab-pbs` and `lab-nosnap`, their seeds and
  images, the token secrets and host key on the workstation; in the app the targets, the script, the packages and
  the schedules of the item, and Settings, Backups. lab-linux went back to its `before-test` (item 49), which also
  took away libncurses6, left by the `sl` test.

**D-213 Item 51: a second reading of this session's work, and what it changed.** A separate reviewer agent
read everything on `next` since main (076b2ba..b302eb4) without the reasoning behind it, with the demo, the
fetching from the internet, the connections to addresses the owner types and every README claim first. It
edited nothing and ran no test. Each finding was checked against the code before it was fixed, and each fix
has a test that fails on the old code.
- *Medium: a visitor could not make a schedule in the demo.* The schedule form saves only after its preview,
  and `POST /api/v1/schedules/preview` was not on the demo's allow-list: the form said "Switched off in the
  demo", which was not true. The preview only reads; it is on the list now, and a test makes a script and a
  schedule as the form does.
- *Medium: the inventory took the start of a collection as the moment the list was read.* An install that
  began a few seconds into an hourly collection, before the list was read, showed as a change outside the app.
  `syncInstalled` now gets both ends: a job that started before the answer came back may explain a change, and
  a job counts as seen through only if it ended before the collection began. Both lean towards the app's own
  jobs; the stored times are unchanged, so no migration. A patch job was already safe (it collects first, and a
  reading older than the stored one is ignored).
- *Low to medium: a name like `constructor` stopped the fixes for every machine.* A source package, a release
  codename or a package in a notice named like an Object method found Object's own function, and one TypeError
  ended the round before anything was annotated. Lookups now read own keys only (`Object.hasOwn`), the caches are
  maps without a prototype, and one update the data cannot answer for is left out with an error instead of the
  round.
- *Low: the demo migrated a database before refusing it.* A newer demo pointed at a real installation's
  database changed its schema and only then refused, and an installation whose setup never finished counted as
  empty. `prepareDemoDatabase` now decides before any migration: only a database without any table, or one with
  the demo's marker; anything else is refused and left exactly as it was.
- *Low: the guard was not below every library, as D-206 and its own comment said.* The resolver family of
  `dns` (resolve*, reverse, lookupService, the Resolver objects and the promise versions) asked DNS servers
  without the guard, and libraries that keep a built-in function when they load (ssh2 keeps `spawn` and
  `execFile`) held the unguarded one, because the guard came in `main()`. All of `dns` is refused now, and
  `demo/early.ts`, the first import of `index.ts`, installs the guard before any library is evaluated. Nothing
  of it was reachable in the demo (no real provider, a mail recorder), but the promise is now what the code
  does. Its comment names what it still does not cover: native code that opens sockets by itself (ssh2's
  optional crypto helpers open none) and worker threads (the app starts none).
- *Low: the streaming JSON reader had no limit on nesting or on the kept values together.* 128 MB of `[[[[`
  made one frame each, and a source could have the app keep up to the whole answer. Now at most 512 levels, a
  key of at most 64 KB, and the kept values at most 96 MB and 500 000 together.
- *Low: README claims.* "Debian 12 or 13": no install had run on 12; the install test then ran on Debian 12
  (bookworm) and 13 (trixie), and both ended "ALL INSTALL CHECKS PASSED" (install, a third run that keeps the key, certificate and .env, backup and restore, update). Running it found that its own check still asked the old
  `/api/health` (every route moved to `/api/v1` in item 15, D-112, after the test was written in item 12, so it could not have passed since): fixed. The demo's
  commands fail from Git Bash on Windows (Compose 5 refuses a build in a `/c/...` folder): both READMEs now say
  to use PowerShell. Ubuntu's notices in the vulnerability watch were missing from the list of what ran only
  against fakes (the overview already named them): added in both.
- *Checked and found sound by the reviewer*: only `LIMINAL_DEMO=1` from the process turns the demo on; no real
  provider in it; the backups, the self-scan and certificates left out; the port bound to 127.0.0.1; every new
  route under `/api/v1` behind the session and the `X-Liminal` header; the fetching only after each address is
  confirmed, with no redirect to another origin, timeouts and size limits; the certificate reader sending
  nothing after the handshake and refusing ranges, subnets, URLs and wildcards; the inventory parsers' limits
  and parameterised SQL; no product name in new UI text and colours only as tokens.

## Brief continuation 8 (items 52 to 58)

**D-214 Item 52: the recording of scenario B, made from one real run, and the stills for the entry.** The owner meant
to record the demo by hand and no longer has the time, so the session made it from a real run on the lab.
- *One page, a steady rate, nothing staged*: `scripts/record-b.mjs` prepares the lab exactly as the release gate does
  (the branch deployed with the README's update, lab-linux back at `before-test`, collected, nothing held, the guide's
  marker) and then records one headless Edge page (night theme, 1360 x 900) while it does what the owner would do in that
  page: the check, the preflight, the dry run, Patch now, the job page live to its end, the Status page, the wall view,
  the rollback mail in the lab's catcher and Proxmox's task list as the read-only viewer. A frame every 500 ms whatever
  is on the screen (737 frames, none missed), each with its time, and marks for every action and every step change. Inside
  the app it moves by clicking the menu, as a person would, not by reloading; the wall view, which the page opens in a new
  tab, is opened in the same tab, because the recording has one. It then checks the result from outside as the gate does
  (passed: `qmsnapshot`, `qmrollback`, `qmstart` by `liminal@pve`, kernel 6.12.41 and libc6 2.41-12 back, marker check 0,
  126 held) and tidies as the gate does. The run (14defaf, 27 November 07:40:16 to 07:46:31 Swedish time) took six
  minutes: the apply 1 min 22 s, the reboot 33 s, the three failed checks two minutes, the rollback and the check after
  it 12 s.
- *Two videos from those frames, cut by nothing*: `scripts/video/make-video.py` draws each real frame unscaled above a band
  with the caption, the time the frame was taken and how much faster it plays, and picks for every moment the last frame
  taken at or before it, in order. A plan is a list of stretches that must follow each other without a gap (the script
  refuses a gap), so both videos show the whole recording: the short one (86.6 s, 3.1 MB) at speeds from 1 to 16 with a
  caption per step, the long one (188 s, 4.1 MB) every frame at twice the speed. Captions in Swedish with the wall time,
  checked by the script for dashes as punctuation and for length. A caption appears when the page shows the step, not
  when the API mark came (the page polls every 1.5 s, so the rollback's caption was moved one second, to 07:45:02).
- *Tools, not dependencies*: Pillow on the workstation, and ffmpeg 7.1.5 from Debian 13's own archive in a local image
  built from the `debian:trixie` image already on the workstation. A pull of a third-party ffmpeg image from Docker Hub was
  refused by the workstation's permission check; Debian's signed archive is the source the install tests already use.
  No ffmpeg was installed on Windows.
- *Kept*: both videos are small enough for the repository (docs/competition/video/, with a README in Swedish: the date,
  the commit, every caption's claim and its evidence, how they were made); the 115 MB of frames stay in `.dev/recording/b8/`
  on the workstation, outside git.
- *Stills* (`scripts/stills-e.mjs`, docs/competition/screens/entry/, each with a text file in Swedish): the overview, the
  finished rollback of this run, the status page, the wall, lab-linux's pending updates with the CVEs they fix (item 47's
  real data, with its source and fetch time), the installed inventory, the certificates, and the demo's label from the
  local demo. The plan (item 54) does not exist yet. Items 53 and 54 change the look, so the whole set is taken again at
  the close (item 58) and replaces these; the folder is the script's own, so nothing committed elsewhere is overwritten.
- *The lab after*: the check and the marker removed, the held versions offered again, then lab-linux rolled back to
  `before-test` and collected: 126 pending, none held, the apt timers off. lab-app keeps the run's job in its history (it is
  the stills' rollback and the video's job); it is not rolled back, because that would remove the record the stills and the
  videos point to.

**D-215 Item 53: the app understandable at first sight: a menu by what a person wants to do, a page per machine, a
search, empty pages that say what to do, one word for one thing.** The app grew from nine pages to fifteen in two
days, each added where its item needed it, and the menu said how the code was organised (Portals, Installed, Rings and
Targets side by side, module pages at the end). Gone through as a newcomer in the dev app, on an empty installation and
on the lab.
- *The menu*: four parts named for what a person wants to do, each with its pages in a row under it: **Overview** (is
  everything all right: Overview, Status), **Machines** (what do I have and how is each: Machines, Installed software,
  Findings, Portals), **Patching** (what will happen, when, and what did: Jobs, Schedules and scripts, Rings and
  windows), **Settings**. A module's page names the part it belongs in (`api.page({ group })`, optional, "machines" when
  left out): Logs and Vulnerability watch under Machines, Software under Patching, Reports under Overview. Considered: a
  drop-down per part (a second click and hidden pages, worse on a phone), a side bar (a big change to every page for
  the same grouping), and leaving the flat menu with better names (still fifteen words in a row). Each page's heading is
  now its menu name (Installed software, Rings and windows, Schedules and scripts, Vulnerability watch).
- *Every old address still works*: `/targets` and `/credentials` show the machines list as before; `/machines` is the
  new name. Old links in mails and jobs (`/targets?focus=`) still land on the list; the Status page, the overview's
  inventory, Jobs, the job page, Findings, Installed software and Rings now link to the machine's own page. An address
  that is no page says so and where to go, instead of "Nothing here yet" (the old placeholder, which looked unfinished,
  is removed).
- *One word*: "machine" for what the app manages, everywhere a person reads it (the page, the button *Add machine*, the
  overview's lines, the next steps, the fix hints of the preflight and of stopped jobs, which now say "Machines, its
  page, Edit" instead of "Targets > Edit"). "Target" stays only in code and in the API's paths. The guides and the lab
  scripts follow. Jobs written before keep their old summaries; they are history.
- *A machine's page* (`/machines/<id>`, `GET /api/v1/machines/:id`, `services/machine-page.ts`): its state and why
  (the Status page's own row, so the two never disagree), the ring and next window (the planner's own evaluation), the
  safety net a job would take (from the link to its guest and the settings; the preflight still decides for real and the
  page says so), pending updates with the CVEs they fix (the same panel as the overview's dialog), health checks,
  backups, certificates on its address, installed software, the schedules that include it, and its history as one
  timeline (its jobs, the events that are not a job's own, and changes outside the app per collection, newest first).
  Each part is read on its own: a part that fails says so and the rest shows. A Docker host shows its containers instead
  of updates. The page's buttons are the row's.
- *Search* (`/` or `Ctrl+K` on any page, or the button): pages and settings are matched in the browser (with a few words
  a person may type, "mail", "token", "password"); machines, containers, packages, CVEs (only a term of at least eight
  characters that starts like a CVE id, because the fix lists hold tens of thousands), jobs (by machine, container, summary
  or the start of the id), scripts, schedules and rings by the server, at most six per group, with ILIKE on a literal
  (`%`, `_` and `\` in the term are text). The keyboard alone is enough: type, arrows, Enter, Escape; tried in headless
  Edge with key events only.
- *Empty pages and errors*: an empty installation was opened page by page. Findings, Portals, Installed software,
  Schedules, Jobs, Rings, Status and the machines list now say what belongs there and what to do first; the Status page
  lost a stray "·" when there was nothing to count; the default ring "Hypervisor" no longer says "(item 10)" (new
  installations; an existing one keeps the text it was given, as the owner may have changed it). Links in tables and
  lists are underlined, because in the night theme a machine's name looked like plain text.
- *Measured* (`node scripts/check-ui.mjs time 3`, headless Edge, a full load of each page until its landmark shows,
  median of three, which includes the driver's own 300 ms pause after a load): on the lab with its real data (61c1ead
  on lab-app; lab-linux with 126 pending updates and 7987 CVEs known for them, 324 installed packages) every main page
  in 0.34 to 0.49 s, the slowest API call the overview's `/api/v1/status` at 66 ms and the machine page's own call at 64
  ms; in the demo 0.33 to 0.50 s, no call over 24 ms. Nothing was slow, so nothing was changed for speed. Every page in
  both themes at 1360 and 390 px on the dev app, an empty installation, the lab and the demo: no sideways scroll, no
  console error.
- *Left as it is, on purpose*: the job summaries already stored; "target" in the API and the code; the overview's "This
  app: needs a look" right after a new installation (the scan runs within hours; saying so is true); colours of
  "rolled back" (red on the Status page, amber on the job page: one is the machine's state, the other a handled outcome).

**D-216 Item 55: signing in to a tool that holds the keys to every machine: a second factor, asked again before
the dangerous actions, sessions, a sign-in log, and a delay nobody can turn into a lock-out.** What the sign-in had:
scrypt passwords, a random session cookie (HttpOnly, SameSite=Strict, only its hash stored, 24 hours idle, 7 days at
most), the `X-Liminal` header, and D-103's limits in memory. What was missing is built, with Node's own crypto
(createHmac, randomBytes, hkdfSync, timingSafeEqual) and no new dependency. Migration `0020_spicy_pepper_potts.sql`.
- *The second factor* (`auth/totp.ts`, `auth/second-factor.ts`): RFC 6238 with HMAC-SHA1, 6 digits, 30 seconds,
  because every authenticator app reads exactly that; SHA-256 or 8 digits would be refused or ignored by some.
  A code is accepted for the step before and after the current one, and only for a step later than the last one
  used (`users.totp_last_step`, set by one conditional UPDATE, so two requests with the same code cannot both
  win); that also refuses an older code still inside the window, which RFC 6238 section 5.2 allows. The key is
  160 random bits, sealed as `user:<id>:totp`, shown once (QR code, text, `otpauth://` URI) and switched on only
  by a current code. Ten recovery codes of 12 characters in Crockford's base32 (60 bits; no I, L, O, U), each
  used once by a conditional UPDATE; only an HMAC-SHA256 keyed by HKDF from `secret.key` is stored, so a stolen
  database alone cannot test guesses. Turning it on ends every other session (they were opened with the password
  alone) and counts as the step-up for five minutes. Considered: storing the codes with scrypt (ten 128 MiB hashes
  per attempt; the keyed HMAC gives the same protection against a database thief at no cost); SHA-256 alone
  (60 bits could be ground offline).
- *Sign-in asks for the code only after the right password.* A wrong password, an unknown user name and a user
  with the second factor all get the same 401 body (a test compares them byte for byte), and the time stays the
  dummy hash's. After the password, a 256-bit challenge in memory waits five minutes, for the same address, for at
  most five wrong codes; then the password again.
- *Step-up* (`auth/step-up.ts`): one table of routes. With the second factor on, each needs a code entered on the
  same session in the last five minutes (`sessions.step_up_at`); otherwise 403 with `code: step_up_required`, and
  the UI's API client opens a small dialog (`components/StepUp.tsx`), sends the code to `/api/v1/auth/step-up` and
  repeats the request. On the table: targets (create, change, move, the guest link that decides which VM is
  snapshotted and rolled back), credentials (create, change, move), trusting a host key or certificate, and every
  route that seals a value: mail, the language model, the backup server, channels, module endpoints, schedules and
  script versions when the body carries a secret (a `when` rule, so an ordinary schedule asks nothing), the second
  factor's setup, new recovery codes, turning it off. The guard runs at preValidation: after the body is parsed,
  before anything about the route is answered. Two ways keep the table complete: `SecretBox.onSeal` lets the HTTP
  layer refuse a seal made inside a request that is not on the table (an AsyncLocalStorage scope per request), so a
  forgotten route fails its first test with a 500 instead of storing a secret unguarded; and a test counts every
  `box.seal` call in the source and fails until a new one is accounted for with the routes that reach it. Moving an
  existing sealed value into another context (a schedule's secret into its job, a script version's default into
  the next) is now `box.reseal`, which is not a new secret (three call sites changed). Left out on purpose:
  deleting a secret or a connection (it cannot send a secret anywhere), and jobs on the machines the app already
  knows (the owner's daily work; asking for a code there would teach the owner to type codes without reading).
- *Sessions* (Settings, Account and segmentation): created, last seen, address, the browser shortened, "this
  session"; End one, End all others. They are named by a new random `public_id`, never by the token's hash.
- *The sign-in log* (`sign_ins`): every attempt with the user name as typed (at most 64 characters), address,
  browser and result (success, recovery code, password right and no code given, wrong password, wrong code,
  unknown user, delayed), kept 90 days by an hourly cleanup that also removes expired sessions. A sign-in that
  reached the code is one row that ends as its result, so a normal sign-in is one line; "password right, no code
  given" stays visible, because it means the password is known. A delayed attempt is written at most once a minute
  per address and name, so a loop cannot fill the table. The first-run setup writes its sign-in too.
- *The delay* (`SignInThrottle`, replacing D-103's per-user-name lock): D-103 refused a user name for 15 minutes
  after ten failures from anywhere, so anyone could keep the owner out for good by failing ten times every quarter
  of an hour. Now, after OWASP's "Slow down online guessing attacks with device cookies": a successful sign-in gives
  the browser a signed device cookie for the user name (HMAC keyed from `secret.key`, a year, path
  `/api/v1/auth`; it opens nothing). Failures from clients without one count per user name: five free, then a delay
  doubling from 30 seconds to at most 5 minutes, fading 15 minutes after the last failure. A browser with a valid
  device cookie is never delayed by those; it has its own budget (10 failures in 15 minutes, then it counts as a
  stranger for 15 minutes). The per-address limit (5 in 15 minutes) stays for clients without a device cookie; a
  trusted device is not held by it, so a shared address (a proxy, NAT) cannot keep the owner out either. A success
  from a client without a cookie clears the strangers' count; one from a trusted device does not, so the owner
  signing in does not hand strangers five new tries. Still in memory: a restart clears every count.
- *Recovery only from the console*: `node server/dist/cli.js disable-2fa <user>` (`auth/console.ts`, next to
  `reset-password`) turns the second factor off, ends every session of the user, writes
  `auth.second_factor_disabled_cli`; it needs only the database. Nothing on the web turns it off without a code.
  A shell on the VM already holds `secret.key`, so this gives nobody more than they have.
- *The demo* (one shared account): setting up, confirming or turning off the second factor, step-up and ending
  sessions stay off the allow-list and get their own words (`DEMO_LOCKOUT_REFUSED`: "every visitor shares one
  account here"); the per-user-name delay is off (the password is printed on the sign-in page), the per-address one
  stays. A visitor still sees the second factor (off, with the demo wording), the sessions and the sign-in log; other
  visitors' rows show no address, browser or typed user name, and the audit log shows no address and no typed name
  in the demo (it showed every visitor's address before).
- *The QR code* (`lib/qr.ts`): no QR library was in node_modules, and one was not needed: byte mode, level M,
  versions 1 to 10 (an otpauth URI needs 7 or 8), the mask by the penalty rules, under 400 lines with comments. The server encodes,
  the UI draws an SVG (dark on light in both themes, tokens `--qr-dark` and `--qr-light`, as scanners expect).
  Checked: Reed-Solomon against the published codewords of ISO/IEC 18004 annex I ("01234567", 1-M) and Thonky's
  tutorial ("HELLO WORLD", 1-M); the format bits of all four levels and eight masks and the version bits of 7 to
  10 against the standard's tables; the function patterns and the count of data modules for every version; and
  fifteen whole symbols, every mask and versions 1, 2, 4, 7, 8, 9 and 10, bit for bit against an independent
  implementation, node-qrcode 1.5.4, run once on the workstation from another project's node_modules (the matrices
  are kept as data in `test/qr-reference.ts`; it is not a dependency). A whole symbol copied from a published
  figure was not available offline, so the independent implementation stands in for it. The mask the app picks
  differs from node-qrcode's in three of those cases: implementations read the finder-like rule (N3) and the dark
  share (N4) differently; this one counts the quiet zone as light and a pattern with light on both sides once, as
  ZXing does, and every mask gives a valid symbol. Not done: a scan with a real phone.
- *Found while building*: the first recovery codes were hashed in their printed form with dashes, which the
  normaliser refused, so all ten got the same hash; the unique index on (user, hash) failed the first real
  insert, and a test now signs in with one. The schedules' and scripts' re-sealing would have tripped the new
  guard; that is why `reseal` exists.
- *Checked in a real browser* (headless Edge, the built app on its own port and database): turning it on with
  the QR code, the recovery codes, signing in with a code, a guarded action asking for the code, a wrong code, the
  action going through after the right one, Cancel saying "Not done"; the Account tab, the code step and the
  dialogs in the night and morning themes at 1360 and 390 px without sideways scroll; and the demo's Account tab
  with a second visitor hidden. Not run on the lab in this branch.
- *Not covered*: one admin account and no roles; real-time phishing that relays the password and the code at once
  (true of every one-time code); passkeys (WebAuthn); the limits and challenges live in memory (a restart clears
  them, as D-103 chose); a device cookie stolen from the owner's browser gives its thief the device's budget,
  which matters little to someone who could take the session cookie from the same place.

**D-217 Item 57: the public demo, narrowed and hardened for strangers, prepared and deployed nowhere.** People
who vote may not install anything, so the owner may want the demo on a server of his own; strangers then
share one account between resets, and the machine it runs on is exposed. Built on the branch `item-57` by a
second agent of the session, with its own database, compose project and image tag; docs/public-demo.md.
- *One flag, only with the demo*: `LIMINAL_PUBLIC_DEMO=1` from the process environment (never `.env`, a setting
  or the database, as D-206), valid only with `LIMINAL_DEMO=1`; anything else at start is refused, also any
  other value (a typo must not give the wider demo) and its two settings without it
  (`LIMINAL_PUBLIC_DEMO_RESET_MINUTES`, default 120, 0.1 to 1440; `LIMINAL_PUBLIC_DEMO_EDGE`, one IP).
  `Config.publicDemo` is optional, so every hand-made Config is a normal installation or the plain demo.
- *The allow-list narrowed, not a second list*: `PUBLIC_ALLOWED` in `demo/policy.ts` is a subset of the
  demo's: sign in and out, Dry run, Patch now, a container update, approving, the pretend Windows helper,
  test, preflight, collect, discovery, the pretend scan, offering a held version again. Everything that keeps
  text a visitor typed (rings, exclusions with reasons, health checks, scripts, schedules, portals, finding
  acknowledgements, the software module) or rearranges the story for the next visitor (membership, removing an
  inventory item or a health check) is refused with its own message; so is Stop, because one visitor would
  stop another's job and a job ends by itself in about a minute. `demo/public.test.ts` has one row with the
  reason per entry of the demo's list and fails on a new one. The schedule preview only reads but was refused
  too: there is nothing to save it into. Considered: hiding the refused buttons in the UI; the plain demo's
  pattern (a button that says why) was kept, so no page changed but the label.
- *Free text that still reaches the app*: a container update names its containers, and the job keeps the name
  as its subject in every visitor's job list; the public demo accepts only the pretend host's own containers.
- *Reads reviewed too*: the audit log shows every visitor's address and what a failed sign-in typed as the
  user name, so the public demo answers it with "Not shown in the public demo". Every read route the app
  registers must be listed in the test as shown or in `PUBLIC_HIDDEN_READS`; a new one fails the test until
  someone decides. Item 55's sessions list and sign-in log will show addresses and user agents (a header a
  visitor chooses): at merge they belong in that list.
- *Limits*: in the app, per address (IPv6 by its /64): 10 sign-ins in 10 minutes, counted whether they succeed
  or not (each is a 128 MiB scrypt hash), 10 job starts in 10 minutes, 120 changes of any kind in 10 minutes;
  and at most 4 jobs queued or running at once for everyone (the story's waiting approval not counted), checked
  and started one request at a time so the cap is exact. The sign-in rule per user name is dropped in the
  public demo: the account is shared and its password public, so it would only let one visitor lock out
  everyone. Messages say which limit and when to try again, with `Retry-After`.
- *The edge*: an `internal: true` network cannot publish a port, and no new image may be pulled, so a reverse
  proxy written for this in Node's `http` (`server/src/demo/edge.ts`, built as `server/dist/edge.js`, run from
  the demo image) stands between `front` and a normal network. Plain HTTP/1.1 to one upstream, no upgrade,
  CONNECT, absolute URL or needless percent-escape; body 64 KiB, head 16 KiB in 10 s, request 30 s, answer
  30 s, 24 connections per address and 512 in all, 120 requests then 10 a second per address; drops what a
  client says about itself and names the visitor in `X-Forwarded-For`, which the app trusts from the edge's
  fixed address alone (Fastify's `trustProxy` with one IP). A TLS proxy of the owner's can be trusted by the
  edge (`LIMINAL_PUBLIC_DEMO_PROXY`). The edge's process runs under the demo's guard, allowed only the app.
- *The containers*: users 70 and 1000, read-only file systems, `cap_drop: [ALL]`, `no-new-privileges`, no
  socket or host mount, memory without swap, CPU and process limits, `restart: always`, rotated logs. Postgres
  writes only its tmpfs data and socket; the app and the edge write nothing (an empty read-only tmpfs on the
  image's `/data`, so Docker makes no writable anonymous volume). Two internal networks, so the edge cannot
  reach the database. Postgres runs as its own user, which needs no capability for its entrypoint.
- *The reset*: the app exits with code 0 on its timer and Docker starts it again; the start empties the
  database and plays the story (D-206). A watch on the demo's marker row makes the app exit too when its
  database was emptied under it (a restarted database container, whose tmpfs is new), at once when the
  settings table is missing. Proved by a run (a visitor's session and job gone after a 2-minute reset) and by
  a test that starts the real process with a 6-second timer and waits for exit code 0.
- *Found while attacking it, and not only in the demo*: the app's `onRequest` hook decided by the raw URL
  whether a request was under `/api/v1/`, while the router decodes escapes, so `GET /%61pi/v1/audit` answered
  the audit log without a session, and the X-Liminal check and the demo's policy were skipped the same way. In
  a normal installation every read answered anyone who could reach the app (D-213's review had checked the
  routes, not other spellings of them). The hook now decides by the route matched as well, with a test that
  fails on the old code; the edge refuses such paths too.
- *Measured* (docs/public-demo.md): building without cache 21 to 28 s, ready 6.5 to 7.2 s, a reset 3.7 s; at
  rest db about 100 MiB, app 50 to 91, edge 15; Patch now adds little; six sign-ins at once took the app to
  308 and 349 MiB in two runs, under its 640.
- *Not done*: nothing deployed or published beyond 127.0.0.1; no TLS proxy, Linux host, IPv6 visitor or
  distributed flood tried; no firewall rule for the edge's way out. The guide's Swedish paragraph tells the
  owner what risk remains and what to put in front of it.

**D-218 Item 56: the app updates itself behind the safety net it gives others, and can never update anything else.**
The failure cases were thought through and written down first (docs/self-update.md, "What can go wrong"), then built.
- *Two halves*: the app (a job type `self_update`, its routes, Settings, This app, *Update this app*) and an updater
  that runs as root on the app's own VM outside the container (`deploy/self-update.sh`, started by a systemd path
  unit that `install.sh` and `update.sh` install). They share one folder: the app writes requests into `inbox`
  (owned by the container's user), the updater writes answers into `outbox` (root's; the app can only read them). A
  request is a few `key=value` lines; the updater checks every value against a strict pattern and runs nothing from
  it. Considered: giving the container the Docker socket or SSH to its own host (it would be root on the VM for any
  bug in the app), and an update the app does itself from inside (it cannot rebuild its own image, and a new version
  that does not start could not roll itself back).
- *Which VM is "itself"*: root reads `/sys/class/dmi/id/product_uuid` (root-only on the VM) into `identity.json`; the
  app looks for the VM whose `smbios1` UUID is the same on every connected Proxmox node (`self.find`) and refuses to
  guess when two match. Every action that changes something (`self.snapshot`, `self.note`, `self.rollback`,
  `self.delete`) reads the VM's configuration again and refuses unless its UUID is this machine's
  (`providers/self-guest.ts`, the same code for the real and the fake Proxmox). The rollback command checks it too.
  So the job type cannot snapshot or roll back any other VM, whatever its parameters say; tests try every action
  on another VM.
- *Which version*: only a tag of the clone's own `origin`, `vX.Y.Z`, newer than the running version, whose commit
  continues the running commit's history (`git merge-base --is-ancestor`), and, when the owner configured
  `gpg.ssh.allowedSignersFile`, with a good signature. Nothing is fetched until the owner confirms the address in the
  app (the clone's origin, as the machine reports it; any other address is refused). The update request names the tag
  and its commit; the updater fetches again and refuses when the tag points anywhere else. Starting an update and
  confirming the address need the second factor again when one is on (item 55's table).
- *The safety net and the rollback*: the job takes a snapshot of its own VM (no RAM state) after storing the snapshot's
  name in its memo, so the snapshot itself holds that name. The updater keeps the running image as
  `liminal-homelab:previous`, fast-forwards the clone, runs `update.sh`, then checks from outside: the API answers over
  HTTPS on the VM, runs the expected commit, and its `selfCheck` is "ok" (every migration of the version applied, the
  background work went round in the last three minutes; new in `/api/v1/health`). Three tries a minute apart. When they
  fail, the previous image's `cli.js self-rollback` (no migrations; it reads only the node's row and token) writes the
  reason into the snapshot's description and asks Proxmox to roll back with `start=1`, because the caller is inside the
  VM it rolls back. The VM comes back as it was at the snapshot, in the old version's safety-net step; that step finds
  its snapshot, reads the reason, and the job ends "rolled back" with it, after the old version checked itself again.
- *What is refused*: an installation that is not a Proxmox guest the app reaches (no match), a database outside the VM
  (the snapshot would not bring it back with the code), a VM that cannot snapshot (no backup fallback for itself), a
  missing right on its own VM, an updater that does not answer. Each says why and that the update by hand still works.
- *While it runs*: the planner and the schedules start nothing (a rollback of the VM would forget it).
- *What it does not do*: no release is made or downloaded; no tag is created by the app; the updater does not run when
  the app is not a Proxmox guest; Proxmox unreachable after a failed update leaves the new version running with the
  snapshot named in the updater's status and in Proxmox (docs/self-update.md says how to roll back by hand).
- *How a version reached the lab*: lab machines hold no GitHub credentials, so lab-app's origin is the lab's local
  repository; the two test versions (lab-only commits, never pushed, their branches deleted after) came over SSH as a git
  bundle and were tagged in that repository alone. The brief's "you create no tag" is kept for the repository on GitHub
  and the workstation's.
- *Real on the lab* (docs/verification-log.md, item 56): the app found its own VM by its SMBIOS UUID; a first pair of tags
  on an older commit was refused as "not a continuation of the running commit"; moved tags were refused by git itself (the
  updater's message for that was then improved: it said only "see the log", and the log was empty); a good update to
  v0.1.1 in about a minute; a failing v0.1.2 rolled back by Proxmox at the request of the previous version, and the job
  ended rolled back with the reason, read from the snapshot. The job page crashed on a self-update job (a plan field of
  another shape); fixed both ways with a test. lab-app went back to its `before-56` snapshot afterwards and the test
  snapshots were removed.
- *Risk that stays*: a local user on the VM with uid 1000 (the first user the installer's Debian made, the container's
  user) can write the inbox; a request still installs only a verified tag of the confirmed origin, so the worst it can do
  is an update the owner could also start. The README's VM is dedicated to the app; nobody else should have a login on it.

**D-219 Item 58: what the review of the session found, and how each was fixed.** A separate Claude Opus 5.5 read
everything on `next` since main 7fb5d11 without the reasoning behind it, ran the tests against a database of its own and
attacked the public demo on 127.0.0.1. It found one high, four medium and three low problems and a set of claims that
were not true or not shown. Each was fixed with a test that fails on the code before it, or the claim was corrected.
- *High: codes sent at the same moment got past every limit* (`/login/code`, `/step-up`, `/second-factor/enable`). The
  handlers checked the limit, awaited the check of the code, and only then counted the failure, so every request in
  flight passed the check: 61 codes at once on one challenge were all tested, and the right one, 46th, signed in. Now
  every password and every code counts as a try before it is checked, in the same tick as the check (a right one clears
  it), and the fifth try closes the challenge for the ones still in flight. A right password still waiting for its code
  keeps its try until the code is right, so the password step cannot be used to reset the count between codes. The
  password step had the same pattern since item 12 (on main); fixed the same way.
- *Medium: the user name's delay could be held for good.* After the five free failures, each failure delays the name up
  to five minutes; someone who fails again each time a delay ends keeps it delayed, and a refused attempt costs nothing.
  The comment and D-216 said "at most five minutes, never longer" and "a delay nobody can turn into a lock-out". A
  device cookie was never affected; now an address the user name signed in from before (the sign-in log, 90 days) is
  not delayed by the name's count either, so a new browser at home gets in too. It keeps its per-address limit (five in
  15 minutes): a first version gave it a device's budget instead, and the D-103 test caught that it then allowed more.
  Its failures do not feed the name's count, and its success does not clear it. A new
  browser on an address the owner never signed in from can still be held off while the guessing goes on: that is said
  in the code, trust-model.md, SECURITY.md and both READMEs, with the way back (a known browser or address, or a restart
  on the console). The alternative, no delay per name at all, gives guessing from many addresses free rein.
- *Medium: in the public demo one request filled every job slot until the reset.* `when: 'window'` made jobs queued for
  hours that counted toward the four at once, and visitors cannot cancel. The public demo now refuses `when` (it runs
  jobs now only), and a queued job counts only once it is due.
- *Medium: a self-update could start beside other jobs, and its rollback rewound the database under them.* A job type can
  now run alone (`exclusive` in jobs/engine.ts; the self-update is one): it is refused while any job runs or waits; while
  it is queued or running no other job starts and `createJob` refuses every new one (409, from any route or the planner);
  a job made before and not started waits until it is done; a job that had started may still finish, so the two never
  wait for each other.
- *Medium (a design choice of D-216): step-up did not cover new code that runs as root.* A new script or script version
  and a new software package or package version now ask for the code always, not only when they carry a secret. Running
  what is there (Patch now, Run now, a schedule) stays daily work.
- *Low: setting up the second factor needed no password*, so a stolen session could set its own authenticator and keep
  the owner out until the console. Setup now asks for the password (Settings, Account: a dialog before the QR code), with
  the same five tries in 15 minutes as the codes.
- *Low: the updater followed links in its inbox as root* (`[ -f ]` and `cat`): a link to `/proc/kcore` would be copied,
  a named pipe would block the unit for good. Now the request is renamed into a folder only root reaches, read only if it
  is a plain file, and at most 4 KiB of it. `deploy/dev/self-update-test/run.sh` tries a link to `/proc/kcore`, a link to
  a root-only file, a named pipe and a 64 MiB file in a Debian container; the old updater fails it at the first.
- *Low: the database password was on a command line during a rollback* (`docker run -e "DATABASE_URL=..."`). It now goes
  to Docker through its environment.
- *Found while fixing*: looking for the app's own VM when none matched failed on the database (`setState` wrote SQL NULL
  into a column that cannot hold it); `setState` now removes the row for null. Before anyone had looked, the page said no
  VM had this machine's UUID; it now asks to look. The page's "last job" was the newest of the oldest fifty.
- *Claims corrected*: a lost phone is not "handled on the console only" (a recovery code signs in; the console is for
  both lost); "asked again before the most dangerous actions" now lists what; the first caption of the films said "an
  update that goes wrong", but the update worked and the check built to fail failed, and the video README said
  "nothing is arranged" of a scenario arranged to fail (both films rendered again from the same frames); the films were
  said to play in Windows Media Player and on a phone, which nobody tried (now: what was tried); both films are uncut
  and captioned, not one of each; two times in the evidence were a second off the job log; the token's role also holds
  VM.Migrate (for clusters); the README's list of what ran only against fakes now has the log analysis on a VM's journal,
  Windows event logs and a node's task failures, and the self-update with the database outside the VM or outside Proxmox.
- *Checked and found sound by the reviewer*: TOTP against RFC 6238 with a constant-time compare and an atomic replay
  guard, recovery codes, the challenge, the device cookie, the sessions ended where they should be, the step-up decided by
  the matched route, the tripwire, the escaped-address fix, 27 spellings of the hidden routes with GET, HEAD and OPTIONS
  in the public demo, the spoofed forwarding headers, the demo's container limits, the updater's request patterns, the
  checkout by commit after the tag, descendant, version and signature checks, and the UUID check on every `self.*` change.
- *Left for the owner*: the reviewer's own public demo containers on 127.0.0.1:8081 and its image, which the permission
  system refused to let it remove (the final report has the two commands).

## Brief continuation 9 (items 59 to 62)

**D-220 Item 59a: a job runs in the window of the ring it was planned in; the claim was true, and worse.** The outside
review (ChatGPT, reading main 4d22fac without running it) said a container job approved "for the next window" used the
Docker host's ring, and ran at once when the host had none. True, and in every case: a Docker host can never have a ring
of its own (`setTargetRing` refuses it since item 18, its containers have rings), so `approveJob` found no ring for every
container job and queued it with no start time and no end. A container in a ring with a Sunday window, approved on a
Wednesday, ran on Wednesday. The same lookup had two more holes: a machine taken out of its ring (or whose ring was
deleted) after the planner made its job ran at once when approved "for the next window", and so did the job of a window
schedule; the API's "Patch in the next maintenance window" on a machine in no ring made a job that ran at once (the
button is disabled then, but a page loaded earlier or a direct call got through).
- The ring a job is planned in is stored on the job (`params.windowRingId`): the planner for machines and containers,
  a window schedule for each machine, and "Patch in the next window". `plannedRingId` reads it; jobs made before it was
  stored, and jobs made without a window (a schedule at a set time), fall back to what the planner uses: the container's
  own ring, otherwise the machine's.
- "Approve for next window" uses that ring's next window. When there is none (the ring was deleted, or the machine is in
  no ring and the job was planned without one), it is refused with what to do (approve to run now, or cancel), instead
  of running now. "Patch in the next window" on a machine in no ring is refused before any job is made.
- The runner's claim itself never starts a job that has not started after its window closed (`not_after`), so the
  order of the expiry and the claim in a tick no longer matters.
- Using the ring's current window (not a copy taken when planned): an owner who edits a ring's window means it. A
  stored copy would only matter for a deleted ring, and refusing is clearer there.
- Tests that failed on main 4d22fac: `jobs/window-ring.test.ts` (the Sunday container approved on a Wednesday, a machine
  taken out of its ring, a deleted ring, the API on a machine in no ring, the claim after the window; 5 of 6 failed, the
  sixth states that a host has no ring) and one in `services/schedules.test.ts` (a window schedule's job).

**D-221 Item 59b: a restore never removes the working database before its replacement works; the claim was true.**
The review said `deploy/restore.sh` read the archive's table of contents, stopped the app and dropped the database, so
a dump that then failed to load left no database and the app stopped. True: the old script did exactly that, under
`set -e`, so it also ended without starting the app again. Its health check after a good restore accepted any answer
of the API (the health route always says 200; only its `selfCheck` says whether the app works). And a dump made by a
newer version loaded without complaint: the older code then ran on a schema it did not know, and its own check said ok,
because it only compared "migrations applied" against "migrations this version has" in one direction.
- The restore loads the dump into a new database next to the working one while the app keeps running. A dump that does
  not load, a dump without the app's migration table, and a dump whose newest migration is newer than the newest the
  running code knows (read from the app's image, else the checkout) are refused there; nothing has changed.
- Only then the app stops, the two databases swap names (`ALTER DATABASE ... RENAME`, after ending every connection),
  and the app starts on the restored one. The script waits for the app's own check to say "ok" (up to 4 minutes). Then
  the old database is dropped. When the check does not pass, the app is stopped, the old database put back, the app
  started and checked again, and the script says what the check said and that the backup was not restored.
- An EXIT trap does the same going back when the script fails or is interrupted (INT, TERM, HUP) after the swap. A left
  `liminal_before_restore` (a power cut during the swap) makes the next restore refuse and say how to look at it, since
  it may be the only copy of the data from before; a left half-loaded copy is simply made again.
- `selfCheck` says "failing: the database is from a newer version" when more migrations are applied than the code has,
  so the restore's check, the self-update's check from outside and the Status page all see it.
- Why rename, not load into `liminal` after a dump of it: the swap takes a moment and never leaves a state without a
  complete database; the cost is room for a second copy while the restore runs (the database is a few MB).
- The self-update's rollback (item 56) was checked against the same reasoning and holds: it never drops or replaces the
  database. The snapshot of the whole VM, database included, is taken before anything changes; on a failed check the VM
  goes back to it. The rollback command of the previous version reads the newer database without migrating it (it was
  built so in item 56); if it cannot ask Proxmox, the snapshot is kept and named, and `update.sh` made a backup first.
  A database outside the VM is refused by the self-update's preflight.
- Tests that fail on main 4d22fac: `deploy/dev/install-test/restore-checks.sh` (in the install test: a truncated dump
  whose table of contents still reads, a dump from a newer version, a dump the app cannot start on, a restore
  interrupted after the swap, a good backup; each time which data the app runs on, its own check, and which databases
  are left) and `services/health.test.ts` (the newer schema).

**D-222 Item 59c: every change of a job's or step's state is conditional on the state it expects; the claim was true.**
The review said a cancel could overwrite a job the runner had just claimed and skip the steps it was working on. True:
`cancelJob` read the status, checked it, then wrote `cancelled` and skipped every pending step without a condition. A
test that holds the cancel's write until the runner has claimed the job, taken its snapshot and installed the updates
(it then waits for the reboot) shows the old code cancelling that job: its health check and rollback were skipped, the
machine was left changed and unchecked, and its snapshot would have been deleted when its retention ran out (24 hours by
default) as after a success. The same
pattern was in `approveJob` (an approval read before a cancel and written after it put a cancelled job back in the
queue, with its steps already skipped) and in the runner, whose step and job writes were not conditional on still
holding the job.
- `cancelJob` is one conditional statement (queued or waiting for approval, never started) and skips the steps in the
  same transaction only when it won. A cancel that loses says so: the job has started and runs its chain to the end, with
  its health check and, if that fails, the rollback to its safety net; its page says how it ended. So a cancel can never
  stop a job between its snapshot and its check: such a job ends succeeded, rolled back, or failed with its safety net
  kept for a week, as every job does.
- `approveJob` writes only while the job still waits for approval.
- Every runner write to a job it drives (memo, plan, waiting, its end) and to a step (skipped, running, its end) holds only
  while the job is running under this runner's lease, and a step changes state only from the state it was read in. When
  a write finds neither, another writer has the job (a second runner after a lost lease) and this runner stops driving
  it: it writes no step end, no failure, no event. The end of a job and the skipping of its last steps are one
  transaction. The claim's update also checks the status again, beside `FOR UPDATE SKIP LOCKED`.
- The expiry of a job whose window closed before it started skips its steps in the same transaction (it left them
  pending before).
- Looked for elsewhere: the other read, check, write paths in the services are not state changes of jobs or steps; two
  "Patch now" at the same moment can make two jobs for one machine, but the claim never starts two on one machine.
- Tests that failed on main 4d22fac: `jobs/transitions.test.ts`, 8 of 9 (the ninth, a cancel that comes first wins, is
  the correct behaviour on both). The races are made on purpose: one writer's read goes through, its write waits at a
  gate while the other writer runs, then the gate opens.

**D-223 Item 60: the conclusion first everywhere, presentation only.** The reviewer rated the job page highest because it
gives the conclusion first and the detail when wanted. These changes apply that elsewhere; nothing stored and nothing the
planner decides changed (the Status page, the wall view and the machine page are computed on every request).
- *Health now apart from the last job* (`services/machine-status.ts`): a reason can say `about: 'last-job'`. Such
  reasons are told after the health now and never decide the row's state. Two kinds are: a rollback that passed its
  check again ("Rolled back", the machine is healthy) and the versions it held back. Everything that says the machine is
  not healthy now stays a reason of the health now: a rollback whose check still fails or whose machine does not answer,
  and a failed or stopped job. Failed and stopped stay "not healthy" because they can leave a machine changed (a failed
  rollback; a domain controller is stopped after a failed update without a rollback), so they cannot be called healthy.
  The overview's verdict follows: "N machines healthy again after an update was rolled back" is a warning (it was a red
  line), "N machines not healthy after a rollback" is critical; "Since yesterday evening" says "web-lab is healthy again:
  it was rolled back after ..." The reports module skips the new title as it skipped the old one.
- *One short sentence, the whole text one click away*: a reason has `short`, a line of last night `detail`. The Status
  page, the machine page and the overview show the short sentence with *details*; the wall view shows only the short
  sentence and a time, larger (26 px), with "Last job: ..." under a card and the last job's word beside a healthy
  machine's name; the wall says "All N machines healthy" under the heading "Healthy" (it said "on plan"). The morning
  message shares the code: each line is the short sentence with its detail under it, since a mail has no click.
- *The night theme*: page `#0F1634` (was `#121A3A`), panels `#1C2753`, borders `#34417C`, quiet text `#B4BAD5`,
  faint `#AAB1CF`. The table heads stay: the flare on them is the lowest pair (4.73:1) and would fall below 4.5:1 if they
  were lighter. The brand's colours (mark, favicon, browser bar) are unchanged; the morning theme too.
- *The updates dialog* is nearly as wide as the page (`Modal wide="page"`, at most 1400 px): the smaller change than
  a page of its own.
- *The plan*: days in a row with nothing planned are one line ("Mon, Nov 30 to Wed, Dec 2: nothing planned (windows
  with nothing due: ...)"). The calendar keeps a cell per day.
- *Certificates*: the expiry, the names and the issuer (a self-signed one says "itself") first; where it was read, the
  issuer's full name, the dates, the fingerprint and when it was read are under *Technical details*.
- *The demo shows each*: git01's rollback (healthy first), the folded quiet days (the ring *Windows servers* now opens
  once a week, on the day the demo starts, still open as the visit begins), the wide dialog, and two made-up
  certificates as if read from addresses the owner added (`seedDemoCertificates`: a NAS's self-signed one that expires
  in ten days, a reverse proxy's from the home's own authority). The demo still reads no certificate: its check returns
  at once, and its test now checks that a check leaves the seeded results as they were.
- Left as it was: the inventory on the overview (as the brief says), the job page, the activity strip, every mail other
  than the morning message.

**D-224 Item 61: the texts say what the app knows, and no more.** The reviewer found that after the recorded rollback
all 126 package versions of the run were held back, and that which single package made the check fail is not known,
while the README, the entry text and parts of the app said "the version that failed is held back". The code was right
(D-087: the versions a rolled-back job tried are held, each exactly, newer ones offered); the words claimed more. Every
place that said or implied one known bad version now says: the versions that were part of the failed run are held back,
newer ones are offered as usual, and the app does not know which package was at fault: README.md, README.sv.md,
docs/setup-linux.md, docs/first-real-test.md, the competition texts, the rollback mail (`patch.ts`), the overview's
verdict, the job page and the two tooltips ("held back" on an update and on a ring's member). Where a container
rollback is described, it says that the previous image and its configuration are restored and that data in volumes is
not rolled back (docs/setup-docker.md, the job page and the website already did; the READMEs' table and the entry text
now do). Historical log lines in process.md that described item 18 as holding "exactly the version that was rolled back"
were reworded to what item 18 did: the versions instead of the whole package. Not changed: the films (their caption says
"the versions that were tried are held back", which is true) and the code comments that say "exact version", which
mean "this version and not the package".

**D-225 Item 62: what the separate review of the session found, and how each was fixed.** A separate Claude Opus 5.5
read everything on `next` since 4d22fac without the reasoning behind it, ran single test files against a database of
its own, and proved its findings with throwaway tests and a stub of docker. It found five things; each is fixed with a
test that fails without the fix.
- *Going back in restore.sh could be cut off* by a second Ctrl-C, or a dropped SSH session, while it renamed the
  databases: the app was left stopped, or with no database named `liminal`. `go_back` now ignores INT, TERM and HUP
  from its first line, so it always finishes. Test: case 3b of `restore-checks.sh` (TERM twice while it goes back).
- *A restore could never succeed when there was no `liminal` database* (exactly what the restore.sh of 4d22fac left
  after a failed load, or a hand `dropdb`): the rename failed and the script went "back" to nothing. Now, with no
  database, the restored copy simply becomes it, and a left `liminal_before_restore` with no `liminal` beside it is
  named as the database the app had, with the two commands that put it back. Test: case 8.
- *The restore cut the running app's connections* when it dropped a leftover copy, and right after a good restore when
  it dropped the old database; a query in flight then failed, and in the runner that read as an internal error that
  skipped the health check and rollback. Now only the databases being renamed or dropped are disconnected. Test: case 1
  keeps a connection to `liminal` open while a leftover copy is dropped.
- *Jobs caught in the middle*: the nightly backup runs at 03:30, inside the default windows, so a backup often holds a
  job that is running or waiting; restored as it was, it carried on at once from a step its machine had left behind.
  And a swap while a job ran cut it off halfway on its machine, with no record. Now the restore refuses while a job runs
  or waits (checked before loading and again just before the swap), and in the restored copy every job that was in
  progress is stopped ("Stopped by a restore of the database ... Check the machine"), its running step failed, its other
  steps skipped and its safety net kept for a week; one that had not started is cancelled. Tests: cases 6 and 7.
- *The runner could drive one job twice.* If a job's lease ran out while the same process still had it in a step (the
  database away for five minutes, the clock stepping forward), the next tick claimed it again with the same runner id,
  and both drive loops passed the new lease checks, so the step ran twice. This was on main before this session, but it
  contradicted "two writers never both win". The claim now leaves out the jobs this runner is still driving. Test: in
  `jobs/transitions.test.ts`, a step held at a gate, the clock moved six minutes, another tick: the step runs once.
- *A design note, not changed*: a queued job keeps the start and end its window gave it when it was planned or approved;
  a ring edited or deleted later does not move it. That is "the window it was planned for"; the Plan page shows the new
  window for new jobs.
- *Checked and found sound by the reviewer*: every path that makes or approves a job and the window it gets; the claim
  and the expiry leave no gap; windows past midnight; the restore's happy path, truncated and newer dumps, leftovers and
  a single signal; every job and step write conditional; no job hangs, and the self-update resumes after its rollback;
  item 60 presentation only (the reports module's filter covers the new titles); the texts of item 61.
- *Found in the lab's stills after the first gate (c9-close)*: the short sentence said a script that failed "failed to
  install" (only updates and packages install; a script now "failed"), and the wall's heading "Healthy" also held a guest
  that is only listed (now "Healthy, and listed only" when there is one). Both fixed, the first with a test; the gate
  ran again on the result.
- *Left for the owner*: the reviewer's throwaway test `server/src/jobs/review-reclaim.test.ts`, which the permission
  system refused to let it delete; it asserts the double run and fails now that it is fixed. It is not committed, and
  the session's test runs left it out. The final report has the command.


**D-226 Item 63: jobs, the safety net and the window; all seven claims were true.** The second outside review (ChatGPT,
reading main b7083fc without running it) made seven claims about jobs against promises 1 to 3. Each was made to happen
in `jobs/safety-window.test.ts` before anything changed, and each test failed on b7083fc for the reason given; two
further tests there state correct behaviour and passed on both (an approved script without a net still runs; a job
whose change has begun finishes after its window). A runner that "dies" is a context whose database calls all fail from
the moment the test names (after the step was saved as failed, after the preflight): what was written stays, as after a
power cut, and a second runner takes the job over after the lease.
- *a. A failed step and its consequence in one transaction (true, both splits).* On b7083fc a snapshot that failed was
  saved as a failed step in one write and the job's stop in another: a runner that died between them left the job
  running, and its successor went on to the first pending step, the install, with no safety net. An install that failed
  was saved as failed before its error reached the memo, so a successor skipped the rollback, passed the health check
  and called the job succeeded. Now `finish` takes a `first` part that runs in its transaction, conditional on this
  runner holding the job: the step's failure, the memo, the safety net kept for a week, the event and the job's end are
  one write; an `onError: 'continue'` failure and its recorded error are one write; and a step's end and its memo are one
  write too. *The last guard*: a step that begins to change the machine is marked `changesMachine` (the install of a
  patch, a container's update, a script's or package's run, the Windows helper's install, the self-update's hand-over),
  and a job type that promises a safety net says so (`needsSafetyNet`: patching and container updates always, the chain
  of scripts and installs unless its preflight recorded that it may run without one, the self-update always). Before such
  a step the engine refuses unless the job's safety-net step succeeded and its memo holds the net; it stops the job
  ("No verified safety net is recorded for this job ... nothing was changed"), mailed at once as `safety_net_failed`.
  The self-update's resume, which found its snapshot already taken, now records the net in its memo too (it did not, and
  the guard would have stopped it).
- *b. A container "in the next window" (true).* The API's container branch ignored `when` entirely, so "window" made a
  job with no bounds that the next tick ran, and a container in no ring passed too. Now every container's ring is found
  before the first job of the batch, the job gets that ring and both bounds, and a container in no ring refuses the whole
  request. Every other way a job is made was checked: "Patch in the next window" (already checked, D-220), the planner
  for machines and containers (bounds from the open window, or the approval's), window schedules (the window's end and
  ring), schedules at a set time and every "now" (no window by the owner's choice), a module's job and the self-update
  and the helper (started by the owner, now), the demo's story (the demo only). None other skipped the window.
- *c. The window checked again before the first change (true).* A job claimed a minute before its window closed ran its
  preflight and installed after the window; a job resumed the next day did the same, since having started exempted it.
  Now the engine checks the job's `notAfter` right before its safety-net step and its first `changesMachine` step, on
  every resume too, as long as no change has begun: then the job ends `cancelled`, "The maintenance window closed at
  HH:MM UTC before anything was changed on the machine; nothing was done", and the planner makes a new job in the next
  window (a job the owner started: start it again). A snapshot already taken is deleted after its retention, as after a
  success. Once the change has begun the job finishes its chain, rollback included, and says it ran past the window
  (D-190). What is promised, in the ring form and docs/troubleshooting.md: no job begins to change a machine outside its
  window, and a job that has begun is allowed to finish.
- *d. The rollback acts on the guest the net was taken of (true, and worse).* With a backup as the net, a job whose
  machine was linked to another guest while it waited for its health check restored the first guest's backup over the
  other guest's VM (the test saw `restoreBackup` on VM 104 with VM 101's backup). The node, kind and VM ID were already
  stored with the net (its `ref` and the `safety_nets` row); the Proxmox node's target is now stored with it too.
  `guestRollback` compares them with the live link first and refuses with what to do by hand when they differ. And a
  machine with an active job (queued, waiting for approval, running or waiting) can no longer be linked to another guest,
  moved to another zone, or given another address, port, credential, SSH key or API port; discovery leaves its link
  alone until the job has ended. A name or other setting may still change.
- *e. No deletion under an active job (true).* Deleting a machine after its install and before its health check
  cascaded through the job, its steps, logs and safety-net record; the machine kept the change. Now deleting a machine,
  a Proxmox node with an active job on a machine in one of its guests or holding a job's safety net, or forgetting a
  vanished guest or container whose job is active, is refused with what to do. `lockWithoutActiveJob` locks the
  machine's row (and for a node the rows of the machines in its guests) `FOR UPDATE` before it looks, in the transaction
  that deletes or changes; making a job takes a key-share lock on its machine's row through its foreign key, so the two
  wait for each other and no job can be made between the check and the deletion. The test holds a job's insert open
  while the deletion starts: on b7083fc the deletion waited, then removed the new job with the machine. Deleting a ring
  is not refused: it removes no job or record, and a waiting job's approval then says the ring is gone (D-220).
- *f. A command check on a container (true).* The container health check runs from the app's side and leaves command
  checks out, and the API accepted one (the UI's dialog never set a container). The smaller fix: such a check is refused
  when it is made (for a Docker host and its containers), the dialog no longer offers it for a Docker host, and a
  container job that finds one saved earlier stops at its preflight, before anything changes, saying to remove it and
  add an HTTP or TCP check.
- *g. Approval of a job whose ring is not known (true).* A waiting job without the ring it was planned in (made before
  item 59, main 4d22fac and earlier, or by a schedule at a set time) was approved for the ring its machine is in today.
  Now "Approve for next window" is refused for it, with what to do: approve it to run now, or cancel it and let it be
  planned again. (The reviewer's "created before b7083fc" means before item 59's change; b88e523 already stored it.)
- *Item 66a's one change was made in the same edit of the engine*: a runner whose memo or plan write finds that it no
  longer holds the job throws `LostJob` and stops driving it (D-229 has the limitation it belongs to). Test:
  `transitions.test.ts`, "item 66a", which failed on b7083fc's engine.
- Tests: 581, 564 passed, 17 skipped.

**D-227 Item 64: restoring and updating the app itself; all four claims were true.** The review's claims against
promises 3 and 5, each shown first against the scripts of b7083fc. The restore cases need a real Docker and Postgres,
so they are new cases 9 to 13 of `deploy/dev/install-test/restore-checks.sh`, run in the install test (`RESTORE_SH_FROM`
runs it with another restore.sh: b7083fc's passed cases 1 to 8 and failed 9 to 12; case 13 was not reached, because the
test's capture of a printed command stopped the run when nothing was printed, fixed since). A stand-in `docker` on the PATH
runs the real one and, at the moment a case names, does what happens there: the job runner claims a job just before
the app stops, the query for running jobs fails, a load is slow, the machine dies in the middle of the swap (`kill -9`
of the script right after the first rename it sends), a rename fails while going back. The update path has a test of
its own with stubs for docker, git and curl (`deploy/dev/update-check/run.sh`), and the updater's inbox test got a case.
- *a. The last look at the jobs (true).* The final check ran while the app was running, so its runner could claim a
  job after it and before the stop; and a failing query counted as "none" (`|| echo 0`). Now the app is stopped
  first and the jobs are read again: one running or waiting, or a query that fails, starts the app again on its own
  database, drops the loaded copy and refuses. The check before loading stays, so this is rare. A step cut off by the
  stop resumes when the app starts again, as after any restart. The property of D-221 holds: nothing is renamed or
  dropped before the copy has loaded and the app's own check passed on it.
- *b. The swap (true).* The live database was renamed away in one psql call and the copy given its name in the next;
  a crash between left no database named `liminal`, and the next run only knew "a database named liminal_before_restore
  is left". Now each pair of renames (the swap, and going back) is one transaction (`psql -1`); one restore runs at a
  time (`flock` on `/run/lock/liminal-homelab-restore.lock`, a second one is refused); when going back fails nothing is
  dropped, both copies are named and the commands to go back by hand are printed (the test runs them); the copy of a
  restore whose check failed is dropped only after the app passed its check on its own database again. (Read in the
  old script, for case 13: when its first rename back failed it ran the second one anyway, which failed too, then
  started the app on the restored copy whose check had failed and said the database it had did not pass either; both
  copies happened to be kept, but nothing said which was which.) Every database
  the script makes or renames carries a note (`COMMENT ON DATABASE`: "Loaded by deploy/restore.sh from <file> at
  <time>", "The database the app had before a restore of ..."), so a run after an interruption says exactly what it
  found, whether the app is running, and how to go on (go back, or keep the restored data). A swap that fails changes
  nothing and starts the app again; an interruption right after it is treated as a swapped state. On lab-app the cases
  ran again for real under a snapshot, as in item 59: `next` c82a63e deployed to lab-app with the new update.sh (accepted: commit and own check), a snapshot `before-64`, then all fifteen cases on the lab's real database (28 November, 03:21 to 03:27 Swedish time), `ALL RESTORE CHECKS PASSED`, the app's own check ok after it and only `liminal` left; lab-app rolled back to `before-64` and the snapshot deleted.
- *c. The manual update's acceptance (true).* `update.sh` read only the version from the health route, so a version
  whose own check failed ("failing: 41 of 42 migrations applied") or an old container still answering was reported as
  updated, exit 0. Now it waits (up to `UPDATE_WAIT`, 240 s, since a new start says "starting" for 90 s) for the commit
  it built and `selfCheck` "ok"; otherwise it exits 1, says why, and prints the commands that go back: `git checkout`
  of the commit that ran before (read from the health route before the update), `./deploy/update.sh`, and, if the old
  version then finds the database newer, `./deploy/restore.sh` with the backup made first. No automatic rollback.
  The self-update's host script calls `update.sh` and so now also waits for the app's own check before its own checks.
- *d. The updater's states (true).* Refusals before the update started (address, tag, history, version, signature),
  "rolling back" and "rollback failed" were written without the job's id; the job only reads states with its id, so
  it waited an hour and reported a timeout. Every state written for an update request now names its job (a request
  that cannot be read at all still has none, since nothing in it can be trusted). On b7083fc the new inbox case failed.
- Not changed: the backup that `update.sh` takes is not taken under the restore's lock (a backup during a restore fails
  on its own, when its connection is cut, and says so).

**D-228 Item 65: sign-in, secrets and the demo; all five claims were true.** The review's claims against promises 4
and 6, each made to happen in `http/promises-c10.test.ts`; each test failed on b7083fc.
- *a. The setup token in the log (true).* Before the first owner exists, the start wrote "use this setup token: <the
  token>" into the container's log, which a log collector or anyone with `docker logs` reads. Now the log says only how
  to print it on the machine (`docker compose exec app node server/dist/cli.js setup-token`) and which file holds it.
  The test starts the real server against an empty database and reads its whole output: no token, no secret key, no
  database address with its password. The other lines at start were read: the demo prints its own account, which is
  public by design (its sign-in page shows it); nothing else names a credential.
- *b. An HTTP check's address (true, and in two more places).* The whole check config went into the audit log, the
  check was named by its whole address in the job log, the step's output and the text export, and the API's list of
  checks (and the machine page) returned it as stored. Now `safeAddress` (lib/redact.ts) gives the address without its
  user part and with every query value replaced ("?sig=…&expires=…"), then through the existing redaction; it names the
  check (`httpCheck`), is all the audit records (with the kind and the expected status), and is what the API shows. The
  stored check keeps the whole address, so it still works. The redaction got a rule for "user:password@" in any
  address, for text that reaches a log some other way.
- *c. The step-up table (true).* `POST /api/v1/targets/:id/health-checks` was missing; a command check runs on the
  machine after every job, and an HTTP check is an address the app calls, so it is on the table now, without a
  condition. Every route that stores something was gone through: everything that adds or changes a connection, a
  secret, code that runs on machines, an address the app sends to or the app itself was already on it. Left off, with
  why, now in the table's comment: a schedule without a secret (it runs only scripts and packages whose code went
  through the table, on the machines its preview showed), a certificate address (a TLS handshake that only reads), a
  portal (a link, never fetched), the log collection (the app's own read-only commands), a ring or its members (they
  decide when, not what).
- *d. A sign-in from a stale copy (true).* The test lets the sign-in's read of the account through, then turns the
  second factor on and ends the sessions, as the owner's other browser would, while the password is checked: on
  b7083fc the sign-in then made a session with the password alone. Now the session is made in a transaction that reads
  the account again with `FOR UPDATE` and refuses ("The account changed while you were signing in ... sign in again")
  when its password hash or its second factor differs from what the sign-in began with; a sign-in waiting for its code
  carries what it began with too. Turning the factor on and ending the other sessions are one transaction, whose update
  takes the same row lock, so one of the two always sees the other.
- *e. The demo's command line (true).* `cli.js` in the demo image ran migrations and could reset a password or remove
  a second factor on any database it was pointed at. Now, with `LIMINAL_DEMO=1` (built into the demo image), every
  command is refused before a configuration is read or a database opened.

**D-229 Item 66: four claims written down as known limitations, not fixed; all four were true.** docs/known-limitations.md
(English, linked from both READMEs and SECURITY.md, mirrored in Swedish in docs/competition/process.md) says for each
what can happen, when, how likely it is in a home, what the owner sees and what to do. No behaviour changed except the
one change item 66a allowed.
- *a. A remote action and a lost lease (true).* Shown by a test (`safety-window.test.ts`, "66a, written down"): a runner
  that dies right after sending a reboot, before its notes say so, is followed by a runner that reboots again; the
  machine is rebooted twice. More generally a lease that runs out cannot take back what was already sent. The one
  change, judged safe because it only stops a runner earlier and never makes one go on: a memo or plan write that finds
  another runner holding the job throws `LostJob`, and the runner stops driving it (made in item 63's edit of the engine,
  test in `transitions.test.ts`, which failed on b7083fc). Left: an operation id before each remote action and a check
  of the machine on takeover.
- *b. The self-update's ways back (true, by reading).* `self-rollback.ts` runs the previous version's code, which reads
  the Proxmox node's row and its credential through its own schema: a migration that renames or removes what it reads
  makes it fail, and the rollback is not asked for. And `jobs/self-update.ts` ends a job whose own health check fails
  after the updater's check passed as failed, with no request for a rollback. Written down with the commands for a
  rollback by hand (`qm rollback <vmid> liminal_self_<id>`, `qm start <vmid>`, or the Proxmox web interface); the
  self-update is marked experimental in the interface (a badge and a note on Settings, This app), both READMEs' table and
  docs/self-update.md; the failed job's message now names its snapshot and where the commands are (a message, not
  behaviour).
- *c. The Windows helper's install (true, by reading).* It writes the helper and its scheduled task with no snapshot,
  backup or rollback step, and its plan said nothing about a safety net. Written down as an exception; the job's plan
  now says *Safety net: None ...* before the install step, and the install dialog says so before it is started.
- *d. The two deliberate exceptions (true).* An approved script or install on a machine with no safety net runs with no
  net (a test in `safety-window.test.ts` keeps it so), and a patch on a domain controller with other domain controllers
  stops after a failed check without a rollback. Neither changed. The texts that promised a safety net without exception
  now say what is true: README.md and README.sv.md (the opening paragraph: "Patching never changes a machine without a
  verified safety net", the two exceptions, a link to the limitations), the patch dialog ("Every patch job takes a safety
  net first ...; a domain controller with other domain controllers is stopped and left for you instead"), the software
  module's permission text, and the entry draft (item 67). The website is not in this repository and was not changed:
  the final report lists its sentences to change.

**D-230 Item 67: what the separate review of the session found, the gate, and the close.** A separate Claude Opus 5.5
read everything on `next` since b7083fc against the six promises, without the reasoning behind it, ran single test
files and proved its findings with throwaway tests (deleted afterwards) and a shell snippet. It found three defects and
one smaller point; each defect is fixed with a test that fails without the fix.
- *A hand rollback of the self-update would install the failed version again* (promises 1 and 3). docs/known-limitations.md
  (item 2) tells the owner to roll the VM back to the job's snapshot by hand. The VM then comes back with the job in its
  safety-net step and no mark from the updater; the old version resumed it, found its snapshot, and, since item 63 made
  that path record the net, went on to hand the same version over to the updater again (on b7083fc it handed it over
  too, with no guard at all). Now a job that finds its snapshot without having recorded finishing it stops there
  ("... or the VM was rolled back to it by hand. Nothing more was done and the update was not handed over"), its
  snapshot kept for a week; a restart in the middle of taking the snapshot also ends so, which is the cautious end.
  Test: `self-update.test.ts`, "item 67 (the review)".
- *A credential moved or replaced under an active job* (promise 1). Moving a credential to another zone emptied the
  credential of every machine that used it, with no look at their jobs; a patch waiting for its reboot then failed its
  reboot and its rollback ("This target has no credential"). Replacing the key or token, or its user name, did the same
  in a quieter way. Now both are refused while a machine using the credential has an active job, with the row locks of
  `lockWithoutActiveJob`; a new name is still allowed. Test: `safety-window.test.ts`, "item 67 (the review)".
- *A failed query still read as "no jobs" in the restore's last look* (promises 3 and 5). `busy_jobs` asked first whether
  the database exists, and `exists` is false when the query fails, so a passing failure of the database container right
  after the stop read as "none running". Now that question is a counted query whose failure stops the restore. Test:
  restore case 14 (a job claimed just before the stop, then the next query fails once).
- *The smaller point, written down instead* (docs/known-limitations.md, item 6): a restore that goes back drops the
  restored copy even if the app, in the minutes it ran on it, had started a job there. It needs a failed restore inside an
  open window with a due machine; it was so before; a fix would add more to the restore at the last moment.
- *Checked and found sound by the reviewer*: every job type that changes a machine marks its step, and `needsSafetyNet`
  agrees with the `when` of the safety-net and change steps; the guard and the window check run on every attempt and
  resume, after the dry-run and `when` skips; `held` and `finish(..., { first })` never write a failure without its
  consequence and undo everything when the job is held by another; `LostJob` passes the step's catch;
  `lockWithoutActiveJob` closes the gap with the foreign key's lock and has no lock-order cycle with making, claiming or
  linking; the container window branch; the sign-in re-read against `confirmSetup`'s lock; `safeAddress` everywhere a
  check is shown; the CLI and the setup token; the restore's phases, one-transaction renames on Postgres 18 and its lock;
  update.sh's acceptance; the updater's states with their job.
- *The gate and two more real runs (28 November, 03:45 to 04:08 Swedish time)*: the gate `c10-close` passed on c03da7b, its
  deploy accepted by update.sh's new check; a patch whose snapshot Proxmox refused (lab-linux locked by root) ended at
  its safety-net step with nothing changed, checked from outside; a job approved for a window that closed before its first
  change ended cancelled with nothing changed (the app's container frozen with `docker pause` the moment it claimed the
  job, thawed after the window: `scripts/lab-c10.mjs`); restore case 14 failed with the restore.sh before the review's
  fix and all sixteen cases passed with the fixed one, on lab-app's database under a snapshot that lab-app was rolled
  back to. The demo from a fresh clone of `next` rolled its failing job back in 26 seconds, and its command line refused
  every administrative command. The first window run stopped on a closed keep-alive connection after a minute's wait;
  the script now sends such a request once more (`again`).
- *The close*: `next` merged into main with a merge commit (f2fd8ea) after the gate; the pinned gitleaks over all branches:
  59 findings, the 58 known harmless ones (public host-key fingerprints in the lab's transcripts, made-up test values, the
  test TLS fixtures and a private-key stub) and one new of the same class, the gate's preflight transcript with lab-linux's
  host-key fingerprint; a search of every commit and the tree for each secret value of `.dev/lab/` (passwords, the token
  secret, the private keys, the app's key) found none. The lab left in its normal state (docs/lab.md, section 4). Tokens of
  this session, measured at 04.15:47: 199 980 402 by the script and by ccusage alike, 55,76 USD list price. Left for the
  owner, since the permission system refused their removal: the Docker volumes `liminal-install-test-c10old` and
  `-c10new` and the folder `.dev/fresh-c10` (the final report has the commands).
