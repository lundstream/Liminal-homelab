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
