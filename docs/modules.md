# Modules

Optional features are modules. Each can be switched on and off per installation
(Settings, Modules), and everything else works with every module switched off. A
module that is off adds nothing: no routes, jobs, menu entries, pages or
background work.

## What a module is

A folder under `server/src/modules/<id>/` with:

- `manifest.json`: what the module is and what it may do;
- `index.ts`: exports the module definition, whose `register(api)` declares
  everything the module adds;
- its own files, if any.

It is listed in `server/src/modules/builtin.ts` so the server bundle includes it.
Its UI pages are React components listed in `web/src/modules/index.ts` under the
module id. Listing a module does not switch it on.

### The manifest

```json
{
  "id": "log-analysis",
  "name": "Log analysis",
  "version": "1.0.0",
  "type": "analysis",
  "description": "Collects warnings and errors once a day and asks a language model what they mean.",
  "apiVersion": 1,
  "permissions": ["targets.read", "targets.collectLogs", "targets.state", "findings.write", "events.emit", "mail.weekly", "net.endpoints", "ui.overview"],
  "license": ""
}
```

| Field | Meaning |
| --- | --- |
| `id` | 2 to 31 lower-case letters, digits or dashes. Also the prefix of its routes, job types, events and storage. |
| `name`, `description` | Shown in Settings, Modules. |
| `version` | The module's own semantic version. |
| `type` | `analysis`, `automation` or `integration`. |
| `apiVersion` | The module API version it was written for. A module for another version is not loaded, and Settings says why. |
| `permissions` | What it may do; every use is checked against this list (below). |
| `license` | Empty. Nothing reads it to decide anything. |
| `network` | Optional (item 32): the addresses on the internet the module needs, each with the endpoint name it uses, the address, what is fetched (`purpose`) and what an optional key changes (`key`). Settings, Modules shows them before the module is switched on; nothing is fetched until the owner confirms each address as an endpoint on the module's page. Needs `net.endpoints`; https only. |

### Permissions

| Permission | Allows |
| --- | --- |
| `targets.read` | Listing targets: name, kind, address, zone, ring, status. Never credentials. |
| `targets.collectLogs` | Collecting logs from a target through the zone's executor (the same connection, credential and zone rules as patching). |
| `targets.state` | Reading what the core collected: system, kernel, uptime, pending updates, roles. |
| `findings.write` | Reporting findings into the core's findings, shown on the Findings page with the same acknowledge mechanism. |
| `jobs.run` | Registering job types and creating jobs, run by the core's job engine and shown in the job history. |
| `events.emit` | Raising events (shown in the app; mailed at once only when the event asks for it). |
| `mail.weekly` | Adding a section to the weekly mail. |
| `net.endpoints` | HTTP requests to endpoints the owner configured for this module, and nowhere else. |
| `ui.overview` | One card on the overview while the module is on (`api.overviewCard`): plain data the core draws, so the web app loads no module code for it. |
| `ui.status` | A section on the Status page and its wall view (`api.statusSection`, item 40): a title and rows of name, state, text, time and an optional link. Plain data the core checks (lengths, states; a link only if it is http or https without a user name or password, opened in a new tab without a referrer) and draws. |
| `targets.act` | Items the core can schedule and run on targets (`api.actionSource`, item 16.3): the module says what (a package, a library script, a stored zip, a winget id); the core runs it as root or SYSTEM, only through its schedules, a dry run first, and its job chain (safety net, health check, rollback). The module never runs anything on a target itself. |
| `findings.read` | Reading the core's open findings (item 32): image vulnerabilities and security updates, with the machine, package, versions, severity, whether a fix exists and the pending update for it (`api.findings.known()`). Read only; never another module's findings. |
| `updates.read` | The open pending updates of Linux and Windows targets (item 47): name, versions, security, held, the OS release and, for apt, the source package and its versions (`api.updates.pending()`). Read only. |
| `updates.annotate` | Saying which CVEs a pending update fixes, which of them are in CISA's catalogue of known exploited vulnerabilities, the source and when it was fetched (`api.updates.annotate()`, item 47, D-209). CVE ids only; an empty list takes the statement back. The core shows it with the source and the time and never says a machine is free of vulnerabilities. |
| `findings.rate` | Attaching a public rating to a CVE the core knows (D-191): `api.findings.rate([{ vulnId, severity, score, source, summary }])`. `known()` then gives it as `rating` beside the scanner's own `severity`, which is never changed. Only CVE ids, a score from 0 to 10, a short source ("NVD"). The vulnerability watch uses it so that the reports say what its page says. |
| `llm.use` | Using the app's one language model (item 33), set in Settings, Language model: `api.llm.config()` (kind, model, address, whether it is on the owner's network) and `api.llm.chat()`. The core sends the request with the sealed key and removes recognised secrets from everything sent; the module never holds an endpoint or a key for a model. |
| `summary.read` | What happened in a period and what waits now, as data (item 33): `api.summary.period(from, to)`, the same facts the weekly mail tells, with links into the app. |
| `mail.send` | A mail to the recipients in Settings, Mail (item 33): `api.mail.send({ subject, text })`, redacted like every mail; `{{app:/path}}` in the text becomes a link with the app's address. |
| `files.store` | Uploaded files (item 16.4): an upload route `POST /api/v1/modules/<id>/files` (body `application/octet-stream`, file name in `X-File-Name`) and `api.files.info(id)`. The core stores the file with its SHA-256 and size, refuses anything over the size limit (Settings, General) before storing it, and checks the checksum whenever it reads it; the module sees the name, size and checksum, never the bytes. |

Settings, Modules shows each permission in plain words before the owner switches a
module on.

## The registration interface

`register(api)` receives the module API (`server/src/modules/api.ts`), the only
part of the core a module may import:

| Call | Adds |
| --- | --- |
| `api.route({ method, path, schema, handler })` | An HTTP route at `/api/v1/modules/<id><path>`. It needs a signed-in owner like every other route; mutating requests are audited. A handler throws `ModuleRequestError(status, message)` to answer with an error. |
| `api.migrations([{ id, up }])` | Storage migrations, run once each, in order, at startup, recorded in `module_migrations`. `up` may add an index on a record field and change the module's records. |
| `api.jobType({ name, title, steps, finish })` | A job type `<id>.<name>` for the core's job engine: steps, dry run, resume after restart, job history, logs, copy as text. |
| `api.page({ path, title, nav })` | A UI page at `/m/<id>/<path>`; `nav` puts it in the main menu. |
| `api.background({ name, intervalMs, run })` | A periodic task in the core's scheduler. |
| `api.weeklySection(fn)` | A section in the weekly mail; one that needs attention makes the week not "all fine". |
| `api.overviewCard(fn)` | One card on the overview while the module is on (permission `ui.overview`): title, tone, headline, detail, suggested action, a link to one of its pages. Plain data the core draws; returning null shows nothing. |
| `api.statusSection(fn)` | A section on the Status page and the wall view (permission `ui.status`, item 40); returning null shows nothing. |
| `api.actionSource({ name, title, list, get })` | A kind of work for the core's scheduler and a job type `<id>.<name>` on the core's job chain (permission `targets.act`). `list()` returns items with their versions; `get(item, version)` returns one version: name, platform, operations, a one-line summary and the action (`package`, `library-script`, `zip`, `winget`). A version, once returned, must never change. |

And what it can use:

| | |
| --- | --- |
| `api.targets.list / collectLogs / facts` | Targets, logs through the executor, collected facts. |
| `api.findings.report / resolveOthers / list / known / rate` | Findings beside the core's; `report(..., { reopen: true })` clears an acknowledgement after a material change (audited). `known()` reads the core's open findings with any public rating (permission `findings.read`); `rate()` attaches one (permission `findings.rate`, D-191). |
| `api.updates.pending / annotate` | The pending updates of Linux and Windows targets, and what each fixes (permissions `updates.read`, `updates.annotate`; item 47). |
| `api.store.put / get / find / remove` | The module's own JSON records, in named collections. Every query is scoped to the module by the core. |
| `api.settings.get / set` | The module's own settings. |
| `api.files.info(id)` | A file uploaded for this module: name, size, SHA-256, whether it is a zip (permission `files.store`). |
| `api.http.endpoint / request / jsonValues` | Requests to an endpoint the owner set (Settings or the module's page); `jsonValues` reads a large JSON answer as it arrives and keeps only the paths asked for (item 47). The core adds the endpoint's key to a header the module names; the module never sees the key. Requests cannot leave the endpoint's scheme, host and port, do not follow redirects, and time out. |
| `api.llm`, `api.summary`, `api.mail` | The app's language model, what happened in a period, a mail to the owner (permissions `llm.use`, `summary.read`, `mail.send`; item 33). |
| `api.moduleActive(id)` | Whether another module is on (item 33: a report adds what is unpatched only when the vulnerability watch is on). |
| `api.emit`, `api.createJob`, `api.audit`, `api.log`, `api.now` | Events (`<id>.<type>`), jobs of its own types, audit entries (`module.<id>.<action>`), logging, the core's clock. |

## The rules

- **Only through the executor.** A module reaches targets through
  `api.targets`, which goes through the zone's executor: the same credentials,
  zone rule (a credential is never used outside its zone) and audit as patching.
- **No secret material.** A module never receives a credential, the secret key, a
  key it configured for an endpoint, or a database connection.
- **No network of its own.** Only `api.http`, only to endpoints the owner
  configured.
- **Enforced in the build.** `server/src/modules/boundary.test.ts` fails if a
  module file imports anything but its own files, the module API and a few
  harmless Node built-ins (`node:crypto`, `node:util`, `node:zlib`,
  `node:buffer`, `node:string_decoder`), or uses `fetch`, `process`, `require`,
  dynamic `import()`, `globalThis`, `eval` or `new Function`. Modules ship in
  this repository and are reviewed; this is a build-time boundary, not a runtime
  sandbox (decisions D-111).
- **Entitlement is one function.** `mayUse(id)` in
  `server/src/modules/entitlement.ts` answers whether this installation may use a
  module. Today it always answers yes. Only the module host calls it (a test
  checks), and no check, now or later, contacts anything outside the
  installation.
- **No phone-home of any kind** (decisions D-108).
- **Applies at start.** Switching a module on or off takes effect when the app
  starts again. In production, Settings, Modules has a restart button; jobs in
  progress continue after the restart.

## The modules shipped

| Module | What it does |
| --- | --- |
| `log-analysis` | Daily log collection and analysis by a language model (docs/log-analysis.md). Permissions: targets.read, targets.collectLogs, targets.state, findings.write, events.emit, mail.weekly, llm.use, ui.overview. The model is the app's (Settings, Language model; item 33). |
| `software` | Software installation (item 16.3 and 16.4): packages of the distribution's package manager, scripts from the library with a detection rule, zip packages and winget, each with versions that never change; installed and removed through the core's schedules and safety chain. Page "Software". Permissions: targets.act, files.store. zip installs with each detection rule (file, registry value, command), winget installs, Linux package installs and PowerShell scripts ran for real on the lab (items 27 and 48). |
| `vuln-watch` | Vulnerability watch (item 32): new CVEs per week by severity and those known to be exploited (the NVD and CISA's catalogue, fetched only from the addresses the owner confirms, slowly and from a cache), and the CVEs the app already knows on the owner's machines with severity, date, one line, the machines, what fixes them and how long they have been open. Page "Vulnerabilities", an overview card; it gives the NVD's rating of each CVE found here to the core (`findings.rate`). Since item 47 also which CVEs each pending update fixes (Debian's security tracker, Ubuntu's security notices, Microsoft's Security Update Guide, each only from a confirmed address) and which of them CISA lists as known exploited, given to the core (`updates.annotate`), which shows it on the machine, the overview, Findings and Status, and lets a ring fast-track it (D-209). Permissions: findings.read, findings.rate, targets.read, net.endpoints, ui.overview, updates.read, updates.annotate. |
| `outside-status` | Outside services (item 40): whether services outside the home are up, from their own Atlassian Statuspage feeds: GitHub and Cloudflare (both documented, public, no account or key), and any Statuspage page the owner adds. A section on the Status page and the wall view. Nothing is fetched before the owner confirms each address on its page ("Outside services", linked from the section); every ten minutes after that, through the core's endpoints. Microsoft 365, Steam and Battle.net have no documented status feed that works without an account or a key, so they are not offered. Permissions: net.endpoints, ui.status. |
| `reports` | Reports written with a language model (item 33): what was patched, what was rolled back and why, what waits for the owner, and with the vulnerability watch on what is unpatched. The facts come from the app; the model writes the prose; the app checks that it names no number, machine or CVE outside the facts and drops a report that does. On demand on the page "Reports", and daily or weekly by mail. Permissions: summary.read, llm.use, mail.send, findings.read, targets.read. |

The module API grew by `targets.act`, `files.store`, `api.actionSource` and `api.files` in
item 16 (decisions D-148). They are additions; nothing existing changed, so the module API
version is still 1. Item 32 added `findings.read` (`api.findings.known`) and the manifest's optional `network` list (D-188), item 33 `llm.use`, `summary.read`, `mail.send` and `api.moduleActive` (D-189), and `findings.rate` with `KnownFinding.rating` (D-191), item 40 `ui.status` and `api.statusSection` (D-201), item 47 `updates.read`, `updates.annotate`, `api.updates` and `api.http.jsonValues` (D-209); all additions.

## Removing a module

Switch it off and restart. Its records stay in `module_records` (and its findings
on the Findings page, resolved or acknowledged as they were) until removed by
hand: `DELETE FROM module_records WHERE module_id = '<id>';`.
