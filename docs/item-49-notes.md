# Item 49 notes (for merging into next)

Built on the branch `item-49` (from `next` at 074acc1) in the worktree `C:/Dev/Liminal-homelab-item49`.
This file holds what belongs in decisions.md, plan.md, CLAUDE.md and docs/verification-log.md, which
this session did not edit. The user documentation is docs/inventory.md.

## Decision (for decisions.md, next free D number)

**D-??? Item 49: what is installed where, read with the state collection, and the app's own changes told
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

## For plan.md

Item 49 (what is installed where): done on `item-49`, to merge into `next`. The installed packages and
programs per machine, read with the state collection (dpkg, rpm, the Windows registry's uninstall entries;
winget not asked, and said so), stored with history (migration 0019), the app's own changes told from changes
outside it, the Installed page (`/installed`) with search, versions that differ, changes outside the app, and
links to each package's pending update and the CVEs it fixes. docs/inventory.md. Real run on lab-linux and
lab-win: to do (steps below); until then the overview lists it under "Built, not yet tried on a real machine".

## For CLAUDE.md (Conventions)

- Item 49: the installed list is part of `TargetState` only on its way in (`state.installed`); `collectTargetState`
  splits it off and `syncInstalled` (`services/installed.ts`) stores it: never put it in `target_states`. A change
  is the app's only when `explainChange` says so; a new job type that changes software should record what it
  touches in its memo (`touches`, `jobs/action.ts`) and get a rule there with a test. The fakes report `installed`
  (plus each pending Linux update's current version) and a fake patch writes the new versions into it.

## Verified, and how

- Typecheck, `npm run build`, and the whole test suite against `liminal_test_c49`: 437 tests, 420 passed,
  17 skipped, 0 failed (before item 49: 411, 394, 17, 0). New tests: `providers/installed-parsers.test.ts`, `services/installed.test.ts`,
  `services/installed-software.test.ts`, one test added to `demo/demo.test.ts` and an assertion to its
  "Patch now" test.
- The Linux state script, as the app builds it (`linuxStateScript(false)`), ran in a throwaway `debian:trixie`
  container (`docker run --rm --network none`): its whole output, hostname replaced, is the fixture
  `server/src/providers/fixtures/debian-installed.txt` (78 packages, parsed with sources and architectures).
- The Windows registry block (`WINDOWS_INSTALLED_SCRIPT`) ran on this Windows 11 workstation through the app's
  own PowerShell bootstrap, in Windows PowerShell 5.1 and PowerShell 7, read only, in under a second each (a test
  that runs on Windows).
- rpm: only fixtures (written in the shape of Rocky Linux 9's `rpm -qa --qf`); no rpm image was available offline.
- The page, in headless Edge (scripts/lib/cdp.mjs), against this worktree's API in demo mode on 127.0.0.1:3460 with
  its own database: Search, a name's detail, Versions that differ, Changed outside the app (7 days, and with the
  app's own changes), Machines, one machine's list; night and morning, 1360 and 390 px: no console errors, no
  horizontal page scroll. The detail with CVEs was captured once with one made-up fixes row (CVE-0000 ids) added
  to that scratch database only. No colour was added (`node scripts/contrast.mjs`: all 66 pairs pass).
- Screenshots: `docs/competition/screens/c49/` in the worktree, not committed (demo data, one made-up CVE row).

## Shared files changed

- `server/src/providers/types.ts` (TargetState.installed, InstalledPackage, InstalledList, MAX_INSTALLED)
- `server/src/providers/linux-state.ts` (two script sections, parseDpkgInstalled, parseRpmInstalled)
- `server/src/providers/windows-state.ts` (WINDOWS_INSTALLED_SCRIPT inside WINDOWS_STATE_SCRIPT, parseWindowsInstalled)
- `server/src/services/state.ts` (split off the list, call syncInstalled)
- `server/src/jobs/action.ts` (memo `touches`, `touchesOf`)
- `server/src/db/schema.ts` and **migration `server/drizzle/0019_dizzy_misty_knight.sql`** with
  `meta/0019_snapshot.json` and `meta/_journal.json`. If `next` gained a migration 0019 meanwhile, drop these
  three, merge the schema, and run `npm run db:generate` again.
- `server/src/http/routes/index.ts` (installedRoutes), `web/src/components/Shell.tsx` (menu "Installed", route)
- `web/src/components/StatusSummary.tsx` (one "Built, not yet tried on a real machine" line for Installed)
- `server/src/providers/fake/world.ts`, `fake/provider.ts`, `fake/demo-home.ts`, `server/src/demo/seed.ts`,
  `server/src/demo/demo.test.ts`
- `docs/install.md` (documentation table), `docs/demo.md` (Things to try)
- New: `server/src/services/installed.ts`, `server/src/http/routes/installed.ts`, `web/src/pages/Installed.tsx`,
  `docs/inventory.md`, the tests and fixtures above, this file.

## The real run on the lab (for the other session)

With `item-49` merged into `next`:

1. Deploy: `node scripts/lab.mjs deploy`. Migration 0019 runs at start.
2. The baseline: `node scripts/lab.mjs collect lab-linux` and `node scripts/lab.mjs collect lab-win`. Then
   `node scripts/lab.mjs shot "/installed?view=machines" "starting point" I49-01-machines` (run with
   `MSYS_NO_PATHCONV=1` in Git Bash). Expect lab-linux "dpkg" and lab-win "Windows registry", no "last read
   failed". Check the counts from outside:
   - `ssh -F .dev/lab/ssh_config lab-linux "dpkg-query -W -f='\${db:Status-Abbrev}\n' | grep -vc '^.[nc]'"`
   - `node scripts/lab.mjs win-ps '@(Get-ChildItem "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall","HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall" | Get-ItemProperty | Where-Object { $_.DisplayName -and "$($_.SystemComponent)" -ne "1" -and -not $_.ParentKeyName }).Count'`
     (the page may show one or two fewer when two entries have the same name, view and version).
3. A pending update and its CVEs: `node scripts/lab.mjs shot "/installed?q=libssl3t64&name=libssl3t64" "Changes" I49-02-libssl-detail`:
   lab-linux's pending libssl3t64 update shows; if item 47's fixes are still stored (`/api/v1/update-fixes`), its
   CVEs show with "Source: Debian security tracker, fetched ...". If none are stored, the CVE part stays
   fakes-only unless the vulnerability watch is switched on and its addresses confirmed again as in item 47 (then
   off again, addresses unconfirmed).
4. A change outside the app on Linux: `ssh -F .dev/lab/ssh_config lab-linux 'sudo apt-get install -y -q tree'`,
   then `node scripts/lab.mjs collect lab-linux`; expect under *Changed outside the app* "tree added, outside the
   app". Remove it again with `sudo apt-get remove -y -q tree` and collect: "removed, outside the app".
5. A change outside the app on Windows (a test entry, no program):
   `node scripts/lab.mjs win-ps 'New-Item "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LabTestEntry" -Force | Out-Null; Set-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LabTestEntry" -Name DisplayName -Value "Lab test entry"; Set-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LabTestEntry" -Name DisplayVersion -Value "1.0"; Set-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LabTestEntry" -Name Publisher -Value "Lab"'`,
   `node scripts/lab.mjs collect lab-win`; expect "Lab test entry added, outside the app"; then
   `node scripts/lab.mjs win-ps 'Remove-Item "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LabTestEntry"'`
   and collect again: "removed".
6. The app's own change on Windows: a winget install through the Software module (Settings, Modules, Software on:
   `node scripts/lab.mjs software-on`), then install 7-Zip on lab-win through the Software page (or
   `node scripts/lab.mjs e-winget`, which writes the shots `E-4-*` that exist from item 27: restore them with
   `git checkout -- docs/competition/screens/real/` afterwards). After the job, `node scripts/lab.mjs collect lab-win`:
   expect "7-Zip ... added, the app: install of 7-Zip (job)". If 7-Zip was already installed, remove it through
   the Software page first and collect (expect "removal of 7-Zip").
7. The app's own change on Linux, and a rollback by hand outside it: `node scripts/lab.mjs patch lab-linux I49-03-patch`
   (with no failing check set: a good patch of all pending updates). Expect every change "the app: patch" with the
   job. Then put lab-linux back for the owner's scenario B: `node scripts/lab.mjs reset 9002 lab-linux` and
   `node scripts/lab.mjs collect lab-linux`: the versions going back count as outside the app (root rolled it
   back by hand, not the app), which is right.
8. Shots of the page, both themes: `MSYS_NO_PATHCONV=1 node scripts/lab-promises.mjs pages-shot I49 "/installed?q=openssl|Program or package|search" "/installed?view=outside&range=30&all=1|Also the app|changes" "/installed?view=machines|starting point|machines"`.
9. Afterwards: docs/verification-log.md (what ran for real; rpm stays fakes-only unless a dnf guest from item 48 is
   collected too), and remove the Installed line from "Built, not yet tried on a real machine" in
   `web/src/components/StatusSummary.tsx` and from docs/inventory.md's "Verified" section. Leave the Software
   module and the vulnerability watch as they were before step 3 and 6.
