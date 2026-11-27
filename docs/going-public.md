# Going public

What a reader of the public repository would find about the owner, the owner's network and
any secret, found by scanning the whole git history and the working tree before the repository
is made public (item 30, 26 November 2026). Nothing in the history was rewritten: that, and
changing the repository's visibility, are the owner's to do. Every command below is for the
owner to run, from the repository folder in Git Bash on the workstation unless it says
otherwise.

**In short:** no real secret, key, token or password is anywhere in the history or the tree.
Nothing is rated high. What a reader learns is low-sensitivity: the owner's first name (as an
old development login), the private addresses of the lab and of the owner's model server, the
lab's host names and hardware, and a description of the home setup in the verbatim briefs.
The low items in the current tree were fixed in item 30; the same items stay in the history
unless the owner rewrites it (optional, section 4).

## 1. How it was scanned

| What | How |
| --- | --- |
| Scanner | gitleaks 8.24.3 through Docker, pinned by digest: `ghcr.io/gitleaks/gitleaks:v8.24.3@sha256:e1b35e12a8c6fa8901f060459cfb6b2fc4c484d3afbe3b029733a3bbfab07055` (built 2025-04-11); the repository mounted read-only |
| Whole history, every branch | `MSYS_NO_PATHCONV=1 docker run --rm -v "C:/Dev/Liminal-homelab:/repo:ro" -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' ghcr.io/gitleaks/gitleaks:v8.24.3@sha256:e1b35e12a8c6fa8901f060459cfb6b2fc4c484d3afbe3b029733a3bbfab07055 git /repo --log-opts="--all" --redact=100` |
| Working tree | the same image with `dir /repo`, leaving out `.dev/`, `node_modules/`, `Claude outputs/`, `outputs/` and the build folders |
| By hand | `git grep` over every version of every file (`$(git rev-list --all)`) and over commit messages for: the owner's user name and the workstation's name, e-mail addresses, the owner's domain, private IPv4 addresses, host names, private-key headers, token-shaped values, passwords; every file ever added (`git log --all --name-only --diff-filter=A`); every committed image for embedded text |
| Refs | `main`, `item-16`, `next` (all commits up to the end of item 30); no tags, no stash |

Run the scanner again just before going public (the line above), and compare the result with
section 2: only the classes listed there should appear.

Run again on 26 November at 10:52 UTC, after items 29 to 33 and the review (74 commits, `next` at
351808f): 23 findings, the 18 of section 2 and 5 new ones of the same two harmless classes (a
made-up NVD key in `server/src/modules/vuln-watch/module.test.ts`; public SSH host-key fingerprints
in three lab texts in `docs/competition/screens/real/`). The searches by hand found nothing of a new
kind: the dev login only in this file (it names the string for the optional rewrite in section 4),
e-mail addresses only from reserved test domains and the public NVD and CISA fixtures, private
addresses only the lab's and the ones section 2 lists.

Run again on 27 November at 05:31 UTC, at the close of brief continuation 7 (items 44 to 51), over
every branch: `main` (7a23a32), `next`, `item-16` and the local `item-49` and `item-50`, 121 commits
scanned: 49 findings, all of the classes in section 2: public SSH host-key fingerprints in the lab's
texts (34, new ones from the guests of items 46 and 48), the made-up secrets of scenarios D and W
(`scripts/lab.mjs`, `scripts/lab-c7.mjs`, `decisions.md`, the verification log), test values
(`tok-SECRET-1234`, the made-up NVD key, `pbs-secret-0f1e2d3c` in `server/src/services/backups.test.ts`),
the stub OpenSSH key header and the three test TLS keys. The check of the lab's secret files in
`.dev/lab/` (the passwords, the Proxmox token secret, the app's secret key on lab-app, the lab admin's
private key) found none of their values in any version of any file or in any commit message; what
matched were names that are not secret (the app's address, the token id, two user names). The backup
server tokens of items 39 and 48 were deleted with their server and could not be checked that way:
the lab's setup script wrote them only into `.dev/lab/` and handed the storage's one to the host on
standard input, never on a command line, and the app shows only that a secret is set.

Run again on 27 November at 10:01 UTC, at the close of brief continuation 8 (items 52 to 58), over every
branch after the merge into `main` (ba358ff), 141 commits scanned: 56 findings, all of the classes in
section 2. The seven new ones: two from continuation 7's closing commit after its scan (its gate's
host-key fingerprint, and this file naming a test value), and five from this session: the host-key
fingerprint in the gate's text of item 58, RFC 6455's sample WebSocket key (`dGhlIHNhbXBsZSBub25jZQ==`) in
`server/src/demo/edge.test.ts` and `scripts/public-demo-check.mjs`, and RFC 6238's test secret (the
base32 of `12345678901234567890`) in `server/src/lib/qr.test.ts`: published test values. The check of
the lab's secret files in `.dev/lab/` (16 values: the passwords, the Proxmox token secret, the app's
secret key on lab-app, the lab admin's private key lines) against the whole patch history of every
branch found none of the secret ones; what matched were names that are not secret (the app's
address, the token id, two user names). The second factor's key of the lab runs (items 55 and 58)
lived only in `.dev/lab/totp.json` while the runs lasted and was deleted after each; it is hidden in
every screenshot. The two test versions of item 56 were tagged only in the lab's own repository on
lab-app and went with its rollback to `before-56`.

## 2. Findings

### Secrets: none real

| Finding (gitleaks rule) | Where | Since | Matters? |
| --- | --- | --- | --- |
| SSH host-key fingerprints (`SHA256:...`), "generic-api-key" | `docs/competition/screens/real/*.txt`, the lab's connection-test transcripts | 2fc7329 (25 Nov) and later | no: a host key's fingerprint is shown to every SSH client and grants nothing |
| `scenario-d-secret-4711` | `scripts/lab.mjs`, `decisions.md`, `docs/verification-log.md` | 3451f5d (25 Nov) | no: the made-up secret of scenario D, which the test proved never leaks |
| `tok-SECRET-1234` | `server/src/services/schedules.test.ts` | 38166e8 (25 Nov) | no: a test value |
| `scenario-w-secret-8123` | `scripts/lab-c7.mjs` | d78e217 (27 Nov) | no: the made-up secret of item 48's PowerShell scenario, which the run proved never stays on the VM |
| `pbs-secret-0f1e2d3c` | `server/src/services/backups.test.ts` | 1b95769 (26 Nov) | no: a test value for the backup server's token |
| An OpenSSH private-key header | `server/src/jobs/diagnostics.test.ts` | a51cb4e (20 Nov) | no: a three-line stub without key material, testing the redaction |
| Three private keys of test certificates (`long.key`, `expiring.key`, `expired.key`) | `server/src/test/tls/` | item 50 (27 Nov) | no: test material made by `make-fixtures.sh` for the certificate watch's tests against local TLS servers; they protect nothing and sign nothing outside the tests |
| RFC 6455's sample `Sec-WebSocket-Key` | `server/src/demo/edge.test.ts`, `scripts/public-demo-check.mjs` | ce2bfb5 (27 Nov) | no: the standard's own example value, sent to check that the public demo's edge refuses an upgrade |
| RFC 6238's test secret in base32 (`GEZDGNBV...`) | `server/src/lib/qr.test.ts` | 1e17bf9 (27 Nov) | no: the standard's published test key, encoded into QR codes in the tests |

No `.pem`, `.key`, `.env`, `id_*` or `.dev/` file was ever committed, and no file was ever
deleted from the history. Every Proxmox token secret in the repository is synthetic
(`7f0c5e8a-0000-4000-8000-000000000000` and the like); every password is a test or local
development value (`correct horse battery`, `dev-smtp-password`, ...). The lab's real secrets live
only in `.dev/lab/` on the workstation, which git ignores. To make sure no value from there ever
reached git, run this once (Git Bash); it takes only the secret values (the passwords, the
Proxmox token secret, the app's secret key and the lab admin's private key: ten on 27 November),
prints only file paths, never a value, and should print nothing and `0`. Taking every word of every
file there, as an earlier version did, also matched names that are not secret and words from the
run logs:

```sh
cd /c/Dev/Liminal-homelab
{ grep -ohE '"(password|value)"[[:space:]]*:[[:space:]]*"[^"]+"' .dev/lab/*.json | sed -E 's/.*:[[:space:]]*"([^"]+)"$/\1/'; grep -hv -- '-----' .dev/lab/*.key .dev/lab/lab_admin_ed25519; } | sort -u > "$TEMP/lab-values.txt"
git grep -F -l -f "$TEMP/lab-values.txt" $(git rev-list --all) -- . | sort -u
git log --all --format=%B | grep -F -c -f "$TEMP/lab-values.txt"
rm "$TEMP/lab-values.txt"
```

### Identities and e-mail: nothing personal

All commits are by `lundstream <lundstream@users.noreply.github.com>` (GitHub's no-reply
address); commit messages name no person, address or path. Every e-mail address in the files is
on a reserved test domain (`mail.test`, `lab.invalid`, `example.com`); the owner's own domain
appears nowhere.

### The owner's name and machines

| Finding | Where | Since | Matters? | Done or to do |
| --- | --- | --- | --- | --- |
| The development login `fredrik` as the default user of three dev scripts | `scripts/verify-dev.mjs`, `scripts/shoot.mjs`, `scripts/check-software-ui.mjs` | a9fc710, cc0ba8c (24 Nov), 7dcd9d7 (25 Nov) | low: a first name | **fixed in the tree** (item 30): the default is `owner`, set `LIMINAL_USER` for another; still in the history (section 4) |
| The same login shown top right in 16 screenshots from the development environment, and `http://192.168.1.100:11434` in two of them | `docs/competition/screens/*.png` | 1866ab1 (24 Nov) | low | **removed from the tree** (item 30), replaced by the lab's screenshots in `screens/real/`; still in the history (section 4) |
| The owner's model server `192.168.1.100` as the log module's address hint and a dev script's default | `web/src/modules/log-analysis/LogAnalysisPage.tsx`, `scripts/verify-dev.mjs` | 0ad0069 (21 Nov) | low: a private address, not reachable from the internet, but shown to every user of the module | **fixed in the tree**: the hint is `http://ollama.lan:11434`, the script reads `LIMINAL_OLLAMA`; the address stays in CLAUDE.md, `docs/verification-log.md`, `docs/lab.md` and two briefs, where it records what was used (and in the history) |
| The workstation's name | nowhere: it is the same word as the user name above | | | |
| The private repository name `lundstream/SecurityDashboard` | `docs/brief-continuation-5.md` | f5b8b14 (26 Nov) | low: says the repository exists, gives no access | kept: the brief is verbatim. To drop it, edit that line before going public |

### Network and lab

| Finding | Where | Matters? |
| --- | --- | --- |
| The lab's addresses on the owner's LAN: 192.168.1.12 (the lab host), .167, .172, .173, .189, .219, .220 (the lab's guests) | `docs/lab.md`, the lab transcripts in `screens/real/`, `CLAUDE.md`, `scripts/lab.mjs` | low: RFC 1918 addresses, reachable only inside the owner's network; they show its layout |
| Host names `pve-p1` and `pve-p1.home.arpa`, the lab's guest names, the API user `liminal@pve` | the same files | low: `home.arpa` resolves only inside a home network |
| The lab hardware (a ThinkPad P1 Gen 3), the Proxmox Backup Server on it with its USB disk model, the bridge `vmbr1` | `docs/lab.md` section 1 | low |
| The owner's home setup (one Proxmox node, the backup server as a guest of the node it backs up, a Windows domain controller with a CA, a GPU workstation running Ollama) and the main node's name `pve` | `docs/brief.md` (verbatim), `CLAUDE.md`, `docs/brief-continuation-4.md` | low: it shows where a single point of failure is, but every part is reachable only on the LAN. Kept because the briefs are verbatim; trim `docs/brief.md` lines 34 to 48 if you prefer |
| Invented examples (`homelab.lan`, `docker01.home.lan`, 192.168.1.5 to .140, 10.0.0.x) | tests, the fake homelab, placeholders | none |

## 3. Changed in the tree before going public (item 30)

- `LICENSE` (GNU AGPL v3, verbatim from gnu.org), `AGPL-3.0-only` in every `package.json`, the
  notice in the README, the source link in the app (Settings, sign-in and setup pages),
  `CONTRIBUTING.md`, `SECURITY.md`, `docs/licensing.md`.
- The three items marked "fixed" or "removed" above.

## 4. The history (optional, the owner decides)

No rewrite is needed: nothing in the history is secret. If you still want the low items out of
it, rewrite once, before the repository is public, on a fresh mirror. Every commit hash changes,
so anything that refers to a hash (these docs, decisions.md) points into the old history
afterwards. It needs `git filter-repo` (`pip install git-filter-repo`).

```sh
git clone --mirror https://github.com/lundstream/Liminal-homelab "$TEMP/liminal-rewrite.git"
cd "$TEMP/liminal-rewrite.git"
# the dev login and the model server's address, in every file version
printf '%s\n' "?? 'fredrik'==>?? 'owner'" "192.168.1.100==>192.168.1.200" > "$TEMP/liminal-replacements.txt"
git filter-repo --replace-text "$TEMP/liminal-replacements.txt" \
  --invert-paths --path-regex '^docs/competition/screens/[^/]+\.png$'
git push --force --mirror
```

The replacement keeps a private address on purpose (a test counts the address as local). Then
clone the repository again on the workstation (`.dev/` is not in git: copy it across).

## 5. Checklist for making the repository public

1. Merge `next` into `main` through the release gate (done at the end of the session; see the
   final report), and check `git log --oneline -3 main` on GitHub.
2. Run the scanner again (section 1) and the `.dev/lab` check (section 2). Both should show only
   what section 2 lists.
3. Decide on section 4 (history rewrite: optional) and on the briefs' details (section 2).
4. On GitHub, repository **Settings**:
   - **Security** (Code security): turn on **Private vulnerability reporting**, so SECURITY.md's
     "Report a vulnerability" button exists; turn on Dependabot alerts if you want them.
   - **General**: a description and topics; turn off Wiki and Projects if unused.
   - **Branches**: protect `main` (no force push, no deletion).
5. Publish the contributor agreement (CONTRIBUTING.md says it will come) before you accept a pull
   request with code.
6. Optional: delete the merged branch `item-16` on GitHub (`git push origin --delete item-16`).
7. Make it public: **Settings**, **General**, **Danger Zone**, **Change repository visibility**,
   **Public**; or `gh repo edit lundstream/Liminal-homelab --visibility public --accept-visibility-change-consequences`.
8. Afterwards: GitHub should show "AGPL-3.0 license" beside the repository; open the README and
   the screenshots once as a signed-out visitor.
