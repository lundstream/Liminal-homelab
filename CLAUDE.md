# Liminal Homelab: working notes for a new session

Liminal Homelab keeps a homelab patched without the owner watching it. The scope
is in **docs/brief.md** (the original build brief, verbatim) and
**docs/brief-amendment.md** (the current amendment, verbatim; it replaced an earlier
amendment and wins where it differs from the brief) and **docs/brief-continuation-1.md**
(item 18, the current order, and items 16 and 10 on hold until the owner has tested
the Windows helper and the Proxmox safety-net calls on real machines; do not build on
those two until then) and **docs/brief-continuation-2.md** (items 19 to 23: real
verification, preflight and the first real test, the live job view, history on the
overview, competition material in Swedish under docs/competition; the owner is away,
so unclear points take the safer reading and a decision) and
**docs/brief-continuation-3.md** (item 16 built as 16.1 to 16.5 on the branch
`item-16`, all done; never merge it into main yourself, never force-push; main is the demo
candidate; the owner merges after the first real test; item 10 stays on hold; everything
verified only against fakes is labelled so) and **docs/brief-continuation-4.md** (items 24
to 28: the first real test, scenarios A to E, run on a lab hypervisor the owner lent; the
exception to "no real infrastructure" and its limits are below; what the lab is: docs/lab.md;
still on the branch `item-16`, main unchanged) and **docs/brief-continuation-5.md** (items 29
to 34: the website's promises on real machines, the licence and going public, the product's
identity, the modules vulnerability watch and language-model reports, closing; `item-16` was
merged into main after the release gate; work is on the branch `next`, and reaches main only
through the gate: `node scripts/lab.mjs gate <label>`, then a merge commit, D-178; items 29 to
34 are done, and `next` was merged into main after the gate passed on it on 26 November, D-195) and **docs/brief-continuation-6.md** (items 35 to 43: tokens counted completely, screenshots for the website, a status page and a wall view, the app's own patch state, backup status from Proxmox Backup Server, outside services, portals, ntfy and Discord, close; again on `next`, fast-forwarded to main, reaching main only through the gate; the owner is away, so decide, record, carry on; items 35 to 43 are done, and `next` was merged into main (a00965e) after the gate passed on 27 November, D-205) and **docs/brief-continuation-7.md** (items 44 to 51: a demo anyone can start with one command, the README for a stranger in English and Swedish, the install guide tried as a stranger on a fresh lab guest, the CVEs that pending updates fix, fakes made real on the lab, a software inventory, certificate expiry, close; on `next` from main 076b2ba, reaching main only through the gate; the repository becomes public around 28 November, so what a stranger sees comes first and every claim must have been shown to work; items 44 to 51 are done, and `next` was merged into main (7a23a32) after the gate passed on 27 November, D-213) and **docs/brief-continuation-8.md** (items 52 to 58: the recording of scenario B and stills for the entry first, then the app understandable at first sight, the plan in time, a second factor and sessions, Liminal updating itself, a public demo variant prepared but deployed nowhere, close; on `next` from main 7fb5d11, reaching main only through the gate; the owner is at work, so decide, record, carry on; items 52 to 58 are done, and `next` was merged into main (ba358ff) after the gate c8-close passed on 27 November, D-219) and **docs/brief-continuation-9.md** (items 59 to 62, the last session before the entry on 30 November, no new features: three defects an outside review reported, each proven by a test before it was fixed, small interface changes, the texts made true, close; on `next` from main 4d22fac, reaching main only through the gate) and **docs/brief-continuation-10.md** (items 63 to 67, the last session that changes code: a second outside review against six promises; items 63 to 65 fix what tests show is true, item 66 writes the rest down in docs/known-limitations.md, item 67 closes; on `next` from main b7083fc, reaching main only through the gate; items 63 to 67 are done, and `next` was merged into main (f2fd8ea) after the gate c10-close passed on 28 November, D-230). What has been verified for
real and what only against fakes is in **docs/verification-log.md**; add to it
whenever something is checked against a real service. **docs/competition/** is the
owner's SweClockers entry material, in Swedish (no dashes as punctuation): keep it
true and traceable; tokens.md and bidrag-utkast.md have lines marked for the owner.
The numbered items, their execution order and status are in **plan.md**; every
design decision and its reason is in **decisions.md**. Read plan.md and
decisions.md before changing anything. Keep CLAUDE.md, plan.md and decisions.md
updated at the end of every numbered item.

Liminal Enterprise (agents, gateway, AD/Entra, CIS, RBAC) is a different product.
Nothing from it is in scope here; do not reuse its architecture.

## Layout

```
server/            Fastify + TypeScript API, job runner, scheduler, providers
  src/index.ts     entry point (migrations run at start)
  src/cli.ts       admin CLI (reset-password, setup-token)
  src/config.ts    environment -> Config
  src/db/          Drizzle schema (schema.ts) and connection
  drizzle/         generated SQL migrations (commit these)
  src/http/        Fastify app, routes/ (one file per area)
  src/auth/        password hashing, sessions, setup token
  src/providers/   provider contract (types.ts), linux/windows/docker/proxmox, fake/
  src/transport/   ssh, proxmox-api (pinned TLS), docker-api (over SSH), powershell
  src/executors/   executor interface, core executor, registry by zone (item 17)
  src/services/    core logic per area (credentials, targets, zones, inventory, ...)
  src/modules/     module interface (api.ts), host, entitlement, scoped storage; one folder per module (item 15)
  src/lib/         small shared helpers (secretbox, audit, log, semaphore, smtp, redact)
  src/test/        test helpers (DB reset, fake clock)
web/               React 18 + Vite UI (no router or UI library; see decisions)
  src/pages/       one file per page
  src/components/  Shell and shared components
deploy/            install.sh, update.sh, backup.sh, restore.sh, lib/brand.sh, windows/helper, dev/
docs/              setup guides, first real test, troubleshooting, backup and restore, trust model
Dockerfile         app image (UI + API + pinned Trivy)
docker-compose.yml production stack (app + Postgres)
docker-compose.dev.yml  dev Postgres only (port 5435)
```

## Commands (run from the repo root, Windows or Linux)

| What | Command |
| --- | --- |
| Install deps | `npm install` |
| Start dev Postgres (Docker) | `npm run db:up` (port 5435, databases `liminal` and `liminal_test`) |
| Run API + UI | `npm run dev` (API http://127.0.0.1:3400, UI http://localhost:5400) |
| Tests | `npm test` (needs `npm run db:up`; uses the `liminal_test` database, schema reset per file) |
| Typecheck | `npm run typecheck` |
| Build | `npm run build` (web/dist + server/dist) |
| New migration | edit `server/src/db/schema.ts`, then `npm run db:generate` |
| Production image | `docker build -t liminal-homelab:local .` |
| Real Linux test target | `docker build -t liminal-dev-linux-target deploy/dev/test-target` then `docker compose -f docker-compose.dev.yml --profile targets up -d` (sshd on 127.0.0.1:2222, user `liminal`). For real packages to upgrade, build with `--build-arg BASE=debian:trixie-20261005-slim` (an older dated Debian 13); `up -d --force-recreate linux-target` resets it (new host key: confirm it again) |
| Real paths through the API | with `npm run dev` running (`LIMINAL_USER`, `LIMINAL_PASSWORD` for the dev admin; `LIMINAL_OLLAMA=http://<server>:11434` for `logs`): `node scripts/verify-dev.mjs linux` (dev Debian: dry run, real patch job), `docker` and `compose` (a good and a broken container update), `stop` (no safety net), `mail` (every mail type), `scripts` (item 16.2: script schedules on the dev Debian: success with a secret, wrong exit code, timeout), `software-on` then restart, `software` (item 16.3: install tree, again, uninstall, a failing install), `software-off`, `logs-on` then restart, `logs <machine>` (log analysis with the LAN Ollama), `log <job id>` (a job as text). `node scripts/read-mailpit.mjs <ISO time>` prints the mails since then |
| Real Docker test host | `docker build -t liminal-dev-docker-target deploy/dev/docker-target`, same compose profile (Docker-in-Docker + sshd on 127.0.0.1:2223). Demo containers: `docker exec liminal-homelab-dev-docker-target-1 docker run -d --name web nginx:1.27-alpine`, and `deploy/dev/docker-target/demo-compose.yaml` copied to `/opt/demo/compose.yaml`, then `docker compose up -d` there (use `MSYS_NO_PATHCONV=1` in Git Bash) |
| The public demo (item 44) | `docker compose -f docker-compose.demo.yml up --build` (from PowerShell, or Git Bash after `cd "C:/Dev/Liminal-homelab"`: from a `/c/...` path Compose 5 refuses the build), http://localhost:8080, `demo` / `demo`; `down` removes it. `node scripts/demo-check.mjs pages <dir>` (every page, both themes, 1360 and 390 px, the demo label), `patch <target> <dir>` (Patch now in the browser), `shots <dir> [dark]`. Code: `server/src/demo/` (guard, allow-list, seed), `providers/fake/demo-home.ts`; docs/demo.md; D-206 |
| README pictures and links (item 45) | `node scripts/lab.mjs gate <label> --frames <dir> --scheme dark` (scenario B with the job page captured every 2 s), then `python scripts/frames-to-gif.py <dir> <out.gif>` (Pillow); `node scripts/check-links.mjs README.md README.sv.md docs/install.md` follows every link |
| Demo homelab in the UI | put `LIMINAL_DEV_FAKES=1` in a repo-root `.env`, restart `npm run dev`, add targets with addresses `fake:pve` (Proxmox), `fake:docker01`, `fake:dc01`, `fake:pbs`, `fake:web-lab` (its update breaks nginx: a patch job shows a whole rollback; D-133). After a restart, run discovery on `pve` (`node scripts/verify-dev.mjs discover pve`) so new fake guests link |
| SSH integration test | `LIMINAL_IT_SSH=1 npm test` (needs the test target) |
| Real Trivy test | `LIMINAL_IT_TRIVY=1 npm test` (needs the production image `liminal-homelab:local`; runs the pinned Trivy through `docker run`) |
| Real Trivy in dev | in `.env`: `LIMINAL_TRIVY_PATH=docker run --rm -u 0 -v liminal-dev-trivy-cache:/cache --entrypoint /usr/local/bin/trivy liminal-homelab:local` and `LIMINAL_TRIVY_CACHE=/cache` |
| Real SMTP server (dev) | `docker compose -f docker-compose.dev.yml --profile mail up -d` (mailpit: SMTP 127.0.0.1:1025 with STARTTLS on a self-signed certificate, login `homelab` / `dev-smtp-password`; inbox at http://127.0.0.1:8025). In Settings, Mail: host 127.0.0.1, port 1025, STARTTLS, certificate verification off |
| Real SMTP test | `LIMINAL_IT_SMTP=1 npm test` (needs mailpit) |
| Real model test (log analysis) | `LIMINAL_IT_OLLAMA=http://<server>:11434 LIMINAL_IT_OLLAMA_MODEL=<a model already on it> npm test` (one analysis of a synthetic digest; never pulls a model). The owner's LAN Ollama is at 192.168.1.100 |
| Log analysis in the dev UI | Settings, Modules, switch on, restart `npm run dev`; Logs, set the backend, switch a demo machine on, *Collect now*. Switch the module off again afterwards so a dev run does not call the backend on its own |
| Install test (fresh Debian 12 or 13) | `docker volume create liminal-install-test-docker` then `docker run --rm --privileged -v liminal-install-test-docker:/var/lib/docker -v <repo>:/src:ro debian:trixie bash /src/deploy/dev/install-test/run.sh` (`debian:bookworm` for Debian 12; installs Docker, the app, re-runs, backup, restore, update; ends with `ALL INSTALL CHECKS PASSED`; use a new volume each time and remove it afterwards: one left by a failed run restarts its containers) |
| The updater's inbox (item 58) | `docker run --rm -v <repo>:/src:ro debian:trixie bash /src/deploy/dev/self-update-test/run.sh` (from PowerShell): a link, a named pipe and a huge file as requests, each refused without being followed or read past 4 KiB, and (item 64d) a refusal that names its job; ends with `ALL SELF-UPDATE INBOX CHECKS PASSED` |
| The update's acceptance (item 64c) | `docker run --rm -v <repo>:/src:ro debian:trixie bash /src/deploy/dev/update-check/run.sh`: update.sh with stubs for docker, git and curl; a good update, a failing own check, the old commit still answering, "starting" then ok; ends with `ALL UPDATE CHECKS PASSED` |
| Windows helper functions on this workstation (read only, no elevation) | `powershell -NoProfile -ExecutionPolicy Bypass -File deploy\dev\helper-check.ps1` (and with `pwsh`): dot-sources runner.ps1 and runs its checksum, safe extraction and winget lookup in a temp folder; installs nothing, creates no task, runs nothing as SYSTEM |
| Shell lint | `docker run --rm -v <repo>:/mnt -w /mnt koalaman/shellcheck:v0.10.0 -x deploy/*.sh` |
| UI check in a real browser | `scripts/lib/cdp.mjs` (headless Edge driver: `launch()`, `goto`, `fill(label, value)`, `click(text)`, `screenshot`) |
| Screenshots of the dev UI | `node scripts/shoot.mjs <out dir> overview job:<id>[:<name>] findings rings targets logs preflight:<target name> schedules schedule:<id> scripts software schedule-new script-new package-new --theme both [--width 390]` (signs in as `LIMINAL_USER` / `LIMINAL_PASSWORD`, default user `owner`; waits for a landmark, captures the whole page, flags horizontal scroll, fails on console errors) |
| The lab (items 24 to 28) | `node scripts/lab.mjs <command>` drives the app on `lab-app` (https://192.168.1.220) in headless Edge: `deploy` (bundle, `git pull`, `update.sh`), `test`, `preflight`, `dry`, `patch [--frames dir]`, `check-add`, `check-remove`, `collect` (the Overview's *Collect now*), `updates-shot`, `job`, `mails`, `mailshot`, `pve` (Proxmox UI, read only), `console` (a VM's screen), `d-script`, `d-schedule`, `d-wait`, `d-v2` (scenario D), `windows`, `win-trust`, `helper`, `c-watch`, `win-ps` (scenario C; `win-ps` runs PowerShell in lab-win through the guest agent, as root on the host), `software-on`, `e-zip`, `e-winget`, `e-run`, `e-remove` (scenario E), `updates`, `release-all` (the dialog's *Offer all N again*), `delete-target`, `log <job id>`; secrets in `.dev/lab/`; screenshots to docs/competition/screens/real/ (the second argument names them: never reuse a name already there). SSH to the guests: `ssh -F .dev/lab/ssh_config lab-app` (or `lab-linux`); lab-win has no SSH for the lab admin |
| Recording and stills (item 52) | `node scripts/record-b.mjs <empty frames dir>` (the gate's preparation, then scenario B in one page, night, 1360 x 900, a frame every 500 ms with `index.json`, checked from outside into docs/competition/video/b-run-*.txt); `python scripts/video/make-video.py <frames dir> scripts/video/b8-plan.json <out.mp4> [--speed 2 --fps 8]` (needs the local image `liminal-video-tool:local`: `FROM debian:trixie` plus Debian's ffmpeg, docs/competition/video/README.md); `node scripts/stills-e.mjs lab <rollback job id>` and `demo <url>` (E- stills in docs/competition/screens/entry/) |
| The release gate (brief continuation 5) | `node scripts/lab.mjs gate <label>`: deploys the current branch to lab-app, rolls lab-linux back to `before-test`, runs scenario B and checks it from outside; throws unless it passed; shots `gate-<label>-*`. Afterwards it removes only B's marker and leaves the apt timers off (D-178, D-195). `node scripts/lab.mjs reset <vmid> <ssh alias>` rolls a lab VM back to `before-test` |
| Items 29 to 33 on the lab | `node scripts/lab-promises.mjs <command>`: `ring <name> <automatic\|approve> <delay> <deadline> <HH:MM> <hours>` (add or edit a ring), `member <target> <ring\|none>`, `policy-wait <target> <since ISO time> [minutes]` (until the planner made a job; the second argument is a time, not a name), `approve`, `overview <shot>`, `setting <label> <value>` (Settings, Patching), `add-guest` (address and host key of a new guest through the guest agent), `app-user`, `docker-target`, `collect-any <target>`, `container-update`, `backup-run` / `rollback-run` (scenario B's check on any guest, checked from inside), `helper-timing`, `follow <job id> <shot>`, `log`, `first-seen <target>`, `at <minutes>`, `forget-vanished [shot]` (the inventory's *Remove* on every vanished guest); the modules: `modules-on`, `module-off <name>`, `vuln-confirm`, `vuln-stop`, `llm-set`, `report-now`, `report-last <shot>`, `report-schedule <off\|daily\|weekly> <hour>`; the look: `identity-check <dir> <job ids>`, `identity-set <prefix> <job ids>`, `pages-shot <prefix> "<path>\|<landmark>\|<name>[\|<row text>]"...` (both themes; run with `MSYS_NO_PATHCONV=1` in Git Bash, and pick a landmark that is not uppercased by CSS) |
| Item 67's two real runs on the lab | `node scripts/lab-c10.mjs snapfail <shot>` (lab-linux locked with `qm set --lock backup`, Patch now: the snapshot fails and nothing changes; unlocked after) and `window <shot> [job id]` (a ring in approve mode, the planner's job, the window moved to end within two minutes, the app's container frozen with `docker pause` at the claim and thawed after the window: the job must end cancelled with nothing changed); each checked from outside into `<shot>-outside.txt` |
| Adding a package in the browser (item 16) | `node scripts/check-software-ui.mjs <out dir>` (software module on): a winget and a zip package (real upload) through the form, then the schedule form; prints how long each took |

First run in dev: the setup token is in `.dev/data/setup-token` (the API's log says where,
never the token itself, D-228); the UI asks for it to create the admin. Dev secrets live in `.dev/` (git-ignored):
`secret.key` is generated on first start.

`LIMINAL_DEV_FAKES=1` (dev only; refused in production) lets target addresses that
start with `fake:` use the fake providers, so the UI can be exercised without real
machines. Put it in a repo-root `.env` file or the environment.

## Conventions

- Imports without file extensions (`moduleResolution: Bundler`); the server is
  bundled by esbuild (`server/build.mjs`) and typechecked by `tsc --noEmit`.
- Drizzle uses `casing: 'snake_case'`: camelCase in TypeScript, snake_case in SQL.
- Never write the product name in user-facing text: use `BRAND.name` /
  `BRAND.shortName` from `server/src/brand.ts` or `web/src/brand.ts` (fed by
  `brand.json`); scripts source `deploy/lib/brand.sh`. `server/src/brand.test.ts`
  enforces it. Internal identifiers keep the codename (docs/rebrand.md).
- Every action or acknowledgement stores a user id (`null` = the system). Use
  `audit()` from `src/lib/audit.ts` for every state-changing route.
- Secrets are sealed with `ctx.box.seal(value, context)`; the context string binds
  the ciphertext to its row (for example `credential:<id>`).
- Every route is under `/api/v1` (module routes under `/api/v1/modules/<id>`). Mutating API
  calls need the `X-Liminal: 1` header (the web client sets it).
- Core logic never talks to a target directly: it calls the zone's executor
  (`ctx.executors.forZone(zoneId)`, or `executorFor(ctx, targetRow)` in
  `services/targets.ts`) with a `TargetRef`. Only `executors/core.ts` touches
  providers and decrypts credentials (`credentialForUse`, which enforces the zone
  rule). An import test fails if anything else imports providers or transports.
- Every target and credential has a zone; a credential is only used inside its
  zone (docs/trust-model.md). The UI hides zones while only one exists.
- Optional features are modules (docs/modules.md): a folder under
  `server/src/modules/<id>/` that imports only `../api` (the boundary test fails
  otherwise), listed in `modules/builtin.ts`, with UI pages in `web/src/modules`.
  Modules load at startup when switched on; never call `mayUse` outside the host.
- Correlated subqueries in `sql` templates must qualify columns by hand (D-045).
- Job log lines and step errors go through `redactSecrets` (`src/lib/redact.ts`)
  when written, and the text export (`/api/jobs/:id/log.txt`) again (D-092). Give
  every PowerShell call a `label`; failures then name what ran, the exit code and
  both output streams (D-090). Owner actions on a target that change it run as
  jobs, so their errors land in a job log (D-089).
- A rolled-back version is held (`pending_updates.held_at`); never reintroduce a
  "do not retry after rollback" check on the whole package (D-087).
- Found on the real lab (items 24 to 28): "is a package operation running" goes through
  `PACKAGE_PROCESSES` (`providers/linux-patch.ts`), which leaves out Debian's idle
  unattended-upgrades shutdown helper (D-156); every patch job collects the target's state
  before it plans (D-158); a Proxmox node or Docker host is discovered right after its first
  good test (D-153). The dev container has no systemd: check systemd behaviour on a VM.
  A detached run's output goes to the job folder, never to the journal (D-163). The Linux
  health baseline is the running *enabled* services (`ENABLED_RUNNING_SERVICES`, D-165); never
  compare against everything that happened to run.
- Found on the lab in item 29: a backup is a safety net only if the token can restore it
  (`HypervisorOps.restoreBlockers`: SDN.Use on the guest's bridges from Proxmox VE 8; the role
  has `SDN.Use`); the rollback checks that before it stops a guest (D-180). A failing step with
  the key `rollback` raises `rollback_failed`, mailed at once (D-181); a preflight that fails on
  its "Safety net" line raises `safety_net_failed`. Every PowerShell script goes on stdin behind
  its length (`powershellInput`): never make the bootstrap wait for the end of its input (D-184).
  A Proxmox node without an SSH key is inventory only: not state-collected, its reachability
  comes from discovery (D-179). A deadline counts from the day an update was first seen, and that
  date survives a rollback: a missed deadline is tested in real time, never by editing the
  database (D-185; ran on 26 November).
- Items 32 and 33: a module that needs the internet lists it in its manifest (`network`), Settings,
  Modules shows it before switching on, and nothing is fetched until the owner confirms each address
  as an endpoint (D-188). The app has one language model, set in Settings, Language model
  (`services/llm.ts`); modules use it through `api.llm` (permission `llm.use`) and never configure a
  model endpoint of their own (D-189). A report written by a model is checked in code
  (`modules/reports/check.ts`), sentence by sentence: every number, date or time, machine and CVE
  in a sentence must be in the facts that sentence cites, and no link, address or code; otherwise
  one retry, then dropped (D-194). A saved model key belongs to its kind and origin and is sent
  only over https or inside the owner's network (D-194). `api.summary.period` gives modules what
  the weekly mail tells; `collectPeriod` (notify.ts) is the one place it is gathered. A finding's
  `severity` is the scanner's; the NVD's rating reaches other modules only through `findings.rate`
  (table `vuln_ratings`, `KnownFinding.rating`), and anything that states a CVE's severity says whose
  it is (D-191).
- Item 35: every language-model call goes through `llmChat` (`services/llm.ts`), which records it in
  `llm_calls` with the provider's own token counts and never the text; give it a `purpose` (modules
  get theirs prefixed with the module id by the host). Ollama's `prompt_eval_count` is the whole
  prompt (D-196). `scripts/token-usage.ps1` counts the cloud tokens; it must agree with ccusage.
- Item 37: the Status page (`services/machine-status.ts`, `/api/v1/status/machines`) shows one state
  per machine and container and why, only from data the app already has (never a new probe); a
  feature that adds a reason registers it with `addStatusReasons` (keyed by target or inventory item
  id). The wall view is `/wall`, drawn by `App.tsx` outside the Shell, behind the sign-in (D-198).
- Item 38: the app's own state (`services/self-state.ts`, Settings, This app, the overview card). The
  self-scan is `trivy rootfs /` offline with the image scans' cache: it never downloads. The commit and
  build time are build arguments; the running containers come from `/etc/liminal/state/running.json`,
  written by `deploy/lib/record-running.sh` (install.sh, update.sh call it through `bash`). Files made on
  Windows lose the executable bit: set it with `git update-index --chmod=+x`. The runtime image has no
  npm and takes Debian's updates when built (D-199).
- Item 39: backup status (`services/backups.ts`, Settings, Backups) reads a Proxmox Backup Server through a
  client with only `get` (`transport/pbs-api.ts`, registered in `index.ts`: services never import
  transports). The token needs DatastoreAudit only, on its user too; the preflight fails anything more
  (D-200). Never point it at the backup server already on the lab host.
- Item 40: the module `outside-status` (off by default) reads Statuspage feeds through the core's endpoints
  only after the owner confirms each address; a module reaches the Status page and wall view through
  `ui.status` / `api.statusSection`, checked by the host (`statusSections`). Leave it off with nothing
  confirmed when the lab is left (D-201).
- Item 41: Portals (`services/portals.ts`) are links only: checked when saved (http or https, no
  credentials), rendered with `target="_blank" rel="noopener noreferrer"`, never fetched or probed by
  the server; suggestions only from what the app knows (D-202).
- Item 42: ntfy and Discord (`services/channels.ts`) get exactly the events `immediateLabel` sends by
  mail, with `composeEventMail(..., { footer: false })`; a channel's address is a secret (sealed, only
  its origin shown, cut out of every error); per-channel delivery is `events.channels`, always merged in
  SQL (D-203). Never send to a public ntfy server or Discord from a test session.
- A job started in its window runs to its end and says when it ran past the window (D-190).
- Item 48 (D-212): Ubuntu (apt), AlmaLinux (dnf), PowerShell scripts, detection by registry value or command and a
  restore from a Proxmox Backup Server ran for real; Fedora, RHEL itself, Windows Server 2019 and 2022 and clusters
  did not. A refused connection names the port that was asked and the product's default (`connectPinned`). On the
  lab, a failure is made for real (stop the service, damage a chunk, a real deadline), never in the database.
  `scripts/lab.mjs` will not overwrite a committed screenshot (it adds a suffix): pick a new name.
- Item 49 (D-211): the installed list is part of `TargetState` only on its way in (`state.installed`);
  `collectTargetState` splits it off and `syncInstalled` (`services/installed.ts`) stores it: never put it in
  `target_states`. A change is the app's only when `explainChange` says so; a new job type that changes software
  should record what it touches in its memo (`touches`, `jobs/action.ts`) and get a rule there with a test. The
  fakes report `installed` (plus each pending Linux update's current version) and a fake patch writes the new
  versions into it. Windows reads the uninstall entries in HKLM, never winget (it would reach the internet from
  the machine). Ran for real on the lab with dpkg, rpm and the registry.
- Item 50 (D-210): the certificate watch (`services/certificates.ts`, Settings, Certificates) reads only endpoints
  the app knows and host:port addresses the owner typed, never a range or anything found; the reader
  (`transport/tls-cert.ts`, registered in `index.ts`) completes a TLS handshake, takes the certificate and closes
  (`end()`, never a write); the app's own certificate is read from its file. `fake:` addresses are skipped and the
  demo reads nothing. A core feature that is not a machine reaches the Status page and the wall through
  `addStatusSection`. Test fixtures: `server/src/test/tls/` (`make-fixtures.sh`; their keys show up in gitleaks).
- Item 47 (D-209): what a pending update fixes comes from a module (`updates.annotate`, table `update_fixes`),
  never from the core fetching; `services/update-fixes.ts` reads it for the overview, Findings, Status and the
  planner. Say the source and fetch time with every CVE statement and never call a machine free of
  vulnerabilities. A module reads big JSON with `api.http.jsonValues` (only the paths it needs); compare Debian
  versions with `modules/vuln-watch/dpkg-version.ts`, not `lib/version.ts`. The Linux collection records each
  update's source package (`PendingUpdate.source`).
- Item 53 (D-215): the menu is `NAV_GROUPS` in `web/src/components/Shell.tsx` (Overview, Machines, Patching, Settings,
  each with a row of pages); a new page goes into the group a person would look for it in, and a module page names its
  group (`api.page({ group })`). "Machine" is the word in UI text for what the app manages; "target" stays in code and
  API paths. A machine's page is `/machines/<id>` (`services/machine-page.ts`, each part read on its own); every list that
  names a machine links there. The search is `services/search.ts` (server: data by name, at most six per group, ILIKE on
  a literal via `likeAny`) and `components/Search.tsx` (pages and settings tabs, `SETTINGS_TABS`). An empty page says
  what belongs there and what to do first. `node scripts/check-ui.mjs pages|search|time` checks it in a real browser (dev,
  `LIMINAL_UI_URL` for the demo or a fresh install, `LIMINAL_UI_LAB=1` for the lab).
- Item 54: what the planner decides is `decidePatchJobs` (`jobs/planner.ts`); `planPolicyJobs` makes jobs from it and the
  plan ahead (`services/plan-ahead.ts`, `/plan`) asks it for every window of the next 14 days with `evaluateAll(ctx, at)`.
  Never compute "what would be patched" a second way. Last night (`services/last-night.ts`) is sentences from the job
  history since 18:00 the evening before; the morning message is the event `morning_summary` (in `IMMEDIATE`), made only
  when `notify.morningSummary` is on and something happened.
- Item 55 (D-216): every route that adds or changes a connection, stores a secret, turns the second factor off or updates
  the app itself is in `STEP_UP_ROUTES` (`auth/step-up.ts`); a seal inside a request that is not on it is refused (the
  tripwire) and a test counts every `box.seal`. Moving a sealed value is `box.reseal`. Recovery from a lost device is
  `node server/dist/cli.js disable-2fa <user>` on the machine's console only.
- Item 58 (D-219, found by the review): a limit on tries counts the try before the awaited check, in the same tick as
  the check (`throttle.fail` / `takeTry` before `verify...`); never check, await, then count. A job type with
  `exclusive: true` (the self-update) runs alone: `createJob` refuses others while it is queued or running, and the
  runner's claim keeps the rest waiting. New code that runs on machines (scripts, script versions, software packages)
  is on `STEP_UP_ROUTES` without a condition. `setState(ctx, key, null)` removes the row. The public demo refuses
  `when: 'window'`. `node scripts/video/check-play.mjs <mp4>` plays a film in headless Edge.
- Item 59 (D-220 to D-222, found by an outside review): the ring a job is planned in is stored on it
  (`params.windowRingId`, `plannedRingId` in `jobs/planner.ts`); never look a ring up again from the target for a job
  (a container's target is its Docker host, which has no ring). Every write to a job's or step's state is conditional
  on the state it expects in the same statement (`holds`/`stepHolds` in the runner, `cancelJob`, `approveJob`); a
  write that finds nothing means another writer won: stop, never overwrite. `deploy/restore.sh` loads into
  `liminal_restore`, swaps names and drops the old database only after `selfCheck` says ok; its test is
  `deploy/dev/install-test/restore-checks.sh` (in the install test). `selfCheck` fails on a database newer than the code.
  Item 62 (D-225, the review): the restore refuses while a job runs or waits, stops in the restored copy every job the
  backup caught in progress, disconnects only the databases it renames or drops, and never lets a signal cut off its
  going back; the runner's claim leaves out the jobs this runner is still driving (`this.active`).
- Item 63 (D-226, the second outside review): a step that begins to change a machine is `changesMachine: true`, and a
  job type that promises a safety net has `needsSafetyNet`; the engine refuses that step unless the job's `safety_net`
  step succeeded and its memo holds the net, and checks the window (`notAfter`) once more before the safety net and the
  first change, on resume too (a job that changed nothing ends `cancelled`; one that has begun finishes). A failed step
  and its consequence are one transaction (`finish(..., { first })`, `held`): never write a step's end and the job's
  end, or a step's failure and its recorded error, in two statements. A memo or plan write that finds the job held by
  another runner throws `LostJob` and the runner stops. A machine's link, connection (address, port, credential, SSH key,
  API port), zone or existence never changes under an active job: `lockWithoutActiveJob(tx, id, what)` in the same
  transaction as the change (it locks the row, so no job is made in between); discovery leaves such a link alone. The
  rollback compares the net's guest (`ref.node`, `vmid`, `type`, `hypervisorTargetId`) with the live link
  (`netGuestMismatch`). A container takes no command check. "Approve for next window" needs `params.windowRingId`.
- Item 64 (D-227): `deploy/restore.sh` holds `/run/lock/liminal-homelab-restore.lock`, stops the app before its last
  look at the jobs (a failed query stops it too), renames in pairs inside one transaction (`sql_tx`, `psql -1`), keeps
  both copies when going back fails, and notes on every database it makes or renames what it is (`COMMENT ON
  DATABASE`), so a run after a crash says what it found. Its cases 9 to 13 use a stand-in `docker` on the PATH
  (`RESTORE_HOOK`); `RESTORE_SH_FROM` runs the install test with another restore.sh. `deploy/update.sh` accepts an update
  only with the built commit and `selfCheck` ok (`UPDATE_WAIT`), else exits 1 with the commands that go back; its test is
  `deploy/dev/update-check/run.sh` (stubs, `UPDATE_SH` for another script). Every state `self-update.sh` writes for an
  update names its job. `scripts/lab.mjs deploy` throws when update.sh does not accept the update.
- Item 65 (D-228): an address that may hold a user part or a signature is shown, logged, audited and exported only
  through `safeAddress` (lib/redact.ts); the stored value keeps it. The setup token never goes into a log. A health
  check is on `STEP_UP_ROUTES`. A session is made only in a transaction that re-reads the user `FOR UPDATE` and finds
  its password hash and second-factor state as the sign-in began (`Began`); turning the factor on ends the other
  sessions in the same transaction. `cli.js` refuses every command when `LIMINAL_DEMO=1`, before any config or database.
- Item 66 (D-229): what the app does not promise is in docs/known-limitations.md (linked from both READMEs and
  SECURITY.md); a text that promises a safety net says "patching never changes a machine without a verified safety
  net" and names the two deliberate exceptions, never "nothing changes without one". The self-update is experimental.
- Item 60 (D-223): a status reason with `about: 'last-job'` is what the last job did (a rollback that passed its check
  again, the versions it held back): told after the health now, never deciding the row. Anything that leaves a machine
  not healthy (a check failing after a rollback, a failed or stopped job) stays a reason of the health now. Give a
  reason that carries a raw message a `short` sentence (no command, no exit code, no job number); the wall shows only
  `short`. `node scripts/demo-check.mjs pages` now covers the plan, the certificates and a machine page; `dialog` opens
  the updates dialog.
- Item 56 (D-218, docs/self-update.md): the app updates itself only through `deploy/self-update.sh` (root on its VM, a
  systemd path unit) and the shared folder `/etc/liminal/self-update` (inbox: the app's requests; outbox: the updater's
  answers); every Proxmox action on "itself" is a `self.*` maintenance action of the node (`providers/self-guest.ts`),
  which checks the VM's SMBIOS UUID against this machine's before anything changes. `/api/v1/health` carries the commit
  and `selfCheck` (`services/health.ts`). While a `self_update` job runs, the planner and the schedules start nothing.
- Item 44, the demo (D-206): only `LIMINAL_DEMO=1` in the process environment turns it on (the demo image
  has it built in); never add a setting for it. In the demo the provider registry has no real provider, the
  targets service refuses non-`fake:` addresses, `demo/guard.ts` refuses every socket but the database's,
  DNS of other names and every other DNS query, UDP and child processes (installed by `demo/early.ts`, which
  must stay the first import of `index.ts`, so no library keeps an unguarded function), the demo decides on
  its database before any migration (`prepareDemoDatabase`: only an empty one or its own), and
  `demo/policy.ts` is an allow-list: a new mutating route is
  refused in the demo until it is listed there, so list it only if it stays inside the pretend home. The
  story is played by the real job engine on a clock set back (`demo/seed.ts`); never insert job rows by
  hand. A visitor's jobs keep a tenth of each wait (`RunnerOptions.waitScale`).
- Item 31, the look (docs/design.md, D-187): colours only as tokens in `web/src/styles.css` (night
  under `:root[data-theme='dark']` and the `prefers-color-scheme` block, morning under `:root`);
  after changing one, `node scripts/contrast.mjs --md` must pass (text 4.5:1) and its table goes
  into docs/design.md. Fonts are files in `web/public/fonts/` (OFL), never fetched from the net.
  The mark and favicon come through `brand.json` (`brand/`); never hard-code them. Words with no
  space (task ids, volume names) need `overflow-wrap: anywhere` where they can land, or a phone
  scrolls sideways; `node scripts/lab-promises.mjs identity-check <dir> <job ids>` checks every
  page in both themes at 1360 and 390 px.
- The owner's preflight (`POST /api/v1/targets/:id/preflight`, provider `readiness`)
  only reads: GET calls to Proxmox, scripts that list, test or print. Anything that
  would change a target belongs in a job instead (D-127, D-128). A check line that
  fails says what to change and where in `fix`; CheckList shows it.
- A step that finds a problem the chain handles itself (a failing health check)
  returns `{ kind: 'done', failed: '<what failed>' }`: it reads as failed and the job
  goes on to the rollback (D-122). Long output on a target is followed by byte offset
  (`runDetached`, D-121), never by a tail window.
- A module that wants to appear on the overview asks for `ui.overview` and returns
  plain data from `api.overviewCard`; the core draws it. Never import module code
  into the overview (D-136). The activity strip is computed from jobs, holds,
  findings and events (`services/activity.ts`, D-135); add a mark kind there, with a
  shape and a word, rather than a second timeline.
- The job page (`web/src/pages/JobDetail.tsx`) polls an active job with `afterLogId`
  and tells it from `jobOutcome` and `jobSafetyNet` (`server/src/jobs/story.ts`); a new
  job type that rolls back should set the same memo keys (`applyError`,
  `rebootError`, `unhealthy`, `rolledBack`, `health`, `recheck`) so its story reads
  the same (D-131, D-132).
- Things that should reach the owner become rows in `events` (`emitEvent`); the
  notifier decides what is mailed (`services/notify.ts`). Mail goes out only through
  `sendMail` (`services/mail.ts`), which redacts the body; `ctx.mailer` is a
  recorder in tests (D-095).
- Pin dependencies and dev images to exact versions published at least two weeks
  earlier (D-093).
- Anything the owner must act on belongs in the overview's verdict: add it to
  `computeStatus` (`services/status.ts`), with a link to where it is fixed (D-100).
  Features on hold are labelled "not in this version", never stubbed (D-101); what is
  built but has run only against fakes is labelled "Built, not yet tried on a real
  machine" (the overview, D-151). Schedules that need the owner come from
  `scheduleAttention`; their jobs are not repeated in the general lines.
- Schedules (item 16, `services/schedules.ts`): what a schedule runs is a registered kind
  of work (`jobs/work.ts`); add a kind there rather than teaching the scheduler about it.
  Times are wall-clock times in `cfg.timeZone` (`policy/timing.ts`, D-140); never compute
  a run time with `Date` local getters. Saving needs the exact machine list the preview
  showed (`confirmedTargetIds`, D-141). A run creates jobs with `trigger: 'schedule'`,
  `scheduleId` and `scheduleRunId`, a `pin`, and secrets resealed to the job
  (`job:<id>:secret:<name>`); the job API shows only their names (`publicParams`).
- Scripts and installs run one chain (`jobs/action.ts`, `registerActionJobType`): give it a
  `resolve` that returns a `TargetAction`; providers implement `inspectAction` (read
  only; a detection command never runs in a dry run) and `runAction`. Script versions are
  never edited: add a version (D-145). A step that opens secret values calls
  `useJobSecrets` (`jobs/secrets.ts`) so the job's text has them replaced; never put a
  secret on a command line (Linux: a root-only file through stdin; Windows: inside the job
  file) (D-146).
- Everything that talks to the Windows helper is in `providers/windows-helper.ts` and
  `deploy/windows/helper/runner.ps1` (D-147). If runner.ps1 changes, raise
  `deploy/windows/helper/VERSION` and `HELPER_SINCE` for new job types; check it with the
  PowerShell parser (5.1 and 7). On the lab (items 25 to 27) Windows Update through the helper,
  zip and winget installs ran for real, and in item 48 PowerShell scripts (scheduled, a secret, a failing
  version rolled back) and registry and command detection did too. Windows PowerShell 5.1 traps found
  there: lines from `Get-Content` carry provider objects into `ConvertTo-Json` (make them plain
  strings, D-169); the app's bootstrap runs scripts in a child scope (no `-Scope Script`, D-166);
  winget as SYSTEM needs its framework packages on PATH (`Add-WingetDependencies`, D-175); the
  health baseline leaves out delayed and trigger-started services (D-173). Tests that run the
  real PowerShell on this workstation, read only, live in `windows-poll.test.ts` and
  `transport/powershell.test.ts`.
- Software installation is the module `software` (D-148): it describes packages through
  `api.actionSource`; the host turns that into the kind of work and job type
  `software.package` on the core's chain, and resolves library scripts and stored files
  (`moduleActionToTarget` in `modules/host.ts`). Uploaded files go through the host's
  upload route and `services/files.ts` (size limit before storing, SHA-256 checked on
  every read). Never let module code touch a target, a file or the network.
- Tests use `node:test` + `tsx`; DB tests call `createTestContext()`.

## Rules from the brief

- Commit after each completed numbered item with a clear message, push to origin.
- Ask before adding a dependency that is not obviously needed; record it in decisions.md.
- Never run destructive commands against real infrastructure from the dev environment.
  The one exception is the lab host below.
- Stop only between numbered items, never inside one.

## The lab host exception (docs/brief-continuation-4.md)

The owner lent one dedicated lab hypervisor for the first real test. It is reached from the
workstation as root with `ssh liminal-lab` (Proxmox VE node `pve-p1`); that alias is the
only access allowed. What is on it and how to reset or remove the lab: **docs/lab.md**.
Everything else on the owner's network stays forbidden: his main Proxmox node `pve`, its
guests, his NAS, his router and anything found by scanning. Never scan the network.

On the lab host, and only there:
- Guests the lab creates get VMIDs 9000 to 9099, names starting with `lab-` and the tag
  `liminal-lab`. Never start, stop, change, snapshot, roll back or delete a guest outside
  that range, or one not created by a session of this kind.
- Never touch storage the lab did not create content on: no deleting, pruning or reading of
  existing backups, no changes to storage definitions, no formatting or wiping, no changes
  to USB disks. The Proxmox Backup Server on the host and its USB datastore are protected.
- Never change the host's network configuration, root password, SSH configuration,
  repositories or subscription settings; never reboot or shut down the host; never upgrade
  its packages. Small tools the lab needs may be installed with apt and are listed in
  docs/lab.md. Never join or create a cluster.
- The lab stays within 20 GB of RAM and 150 GB of disk in total; check free memory and
  space before creating anything.
- No credentials for anything outside the lab on a lab machine. No GitHub credentials on
  lab machines: code moves as a git bundle over SSH, and the app VM's `origin` is a local
  bare repository so `deploy/update.sh` keeps working.
- Secrets the lab generates (token secret, passwords, private keys) live only under
  `.dev/lab/` on the workstation (git-ignored): never in the repository, docs, commit
  messages, screenshots or reports.
- Root builds the lab, breaks things on purpose and verifies from outside. The app itself
  uses exactly what docs/first-real-test.md prescribes (the `liminal@pve` token with the
  LiminalPatch role, a `liminal` user with a key on Linux, a local administrator with a key
  on Windows). A scenario that passes only with more privileges is a defect: fix it.
- Scenarios are driven through the app's HTTP API and its UI in a real browser
  (`scripts/lib/cdp.mjs`), never through service calls.

## Windows workstation gotchas

- Git Bash rewrites `/path` arguments for docker/node; use `MSYS_NO_PATHCONV=1`.
- Long multi-line shell heredocs get truncated; write files with an editor tool.
- Stop the dev servers with `pwsh scripts/dev-stop.ps1`. Killing only the process on
  port 3400 leaves the `tsx watch` parent alive; it respawns the server on the next
  file change, and several of them race on migrations and the port.
- A new migration is only applied when the server restarts after `db:generate`;
  touch a server file (or restart) after generating one.
