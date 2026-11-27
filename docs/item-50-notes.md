# Item 50: certificates that are about to expire (notes for the merge)

Built on the branch `item-50` from `next` (ed3ef76), beside the session that works on the other items.
This file holds what that session folds into decisions.md, plan.md, CLAUDE.md and
docs/verification-log.md (which this branch does not touch); it can be removed once they are merged.

## The decision (for decisions.md, next free D number)

**D-??? Item 50: a watch on certificates, only of what the app already knows, by a handshake that sends nothing else.**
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
- *Real run*: not done on this branch (no lab, no network for this session). The brief asks for one on the
  lab with a certificate made inside lab-app that expires within the warning period; that is left for the
  session that merges (see "Still to do").

## What plan.md should say

- **50. Certificates about to expire: done (against local TLS servers; the lab run is still to do).**
  Settings, Certificates watches each Proxmox node's API, the backup server, the app's own certificate
  file and the host:port addresses the owner adds (never a range, a subnet or a URL; nothing discovered);
  a TLS handshake that reads the certificate and sends nothing else, every 6 hours and on *Check now*;
  days left, expiry, issuer, names, self-signed, fingerprint, last check and error; a failed read keeps
  the last good certificate. Fewer days left than the owner's number (21 by default) is a line on the
  overview, a reason on a node's Status row or a row in the Status page's new Certificates section, and
  one notification per certificate and stage by mail, ntfy and Discord. The demo reads nothing. Docs:
  docs/certificates.md (D-???).

## A line for CLAUDE.md's conventions

- Item 50: the certificate watch (`services/certificates.ts`, Settings, Certificates) reads only endpoints the
  app knows and host:port addresses the owner typed, never a range or anything found; the reader
  (`transport/tls-cert.ts`, registered in `index.ts`) completes a TLS handshake, takes the certificate and
  closes (`end()`, never a write); the app's own certificate is read from its file. Addresses that start with
  `fake:` are skipped everywhere and the demo reads nothing. A core feature that is not a machine reaches the
  Status page and the wall through `addStatusSection` (D-???). Test fixtures: `server/src/test/tls/`
  (`make-fixtures.sh`; the keys are test material and show up in gitleaks as private keys).

## What was verified, and how

- **Tests** (node:test, against real TLS servers on 127.0.0.1 with the committed fixtures, the fake clock
  for the dates): `transport/tls-cert.test.ts` (5: a self-signed and a CA-issued certificate read over a
  real handshake and equal to the file; the server completes its handshake and receives zero bytes of
  application data; no SNI for an IP and SNI for `localhost`; a refused port, a server that speaks no TLS,
  one that offers only TLS 1.1, and one that never answers, each in words) and
  `services/certificates.test.ts` (9: only the endpoints the app knows, a `fake:` node never read; manual
  addresses refused as URLs, paths, ranges, subnets, wildcards, users, `host:port`, `fake:`, bad IPs and
  bad ports, duplicates refused, an added address read alone at once; days left, issuer, names,
  self-signed; the number of days (0 and 366 refused) moving a certificate inside; the overview line and
  its link; the node's Status reason before and after its certificate changes, the Certificates section;
  one `certificate_expiring` per certificate, not again on later checks, mailed (grouped "3 certificates
  about to expire") and posted to an ntfy channel (fetch replaced), then one `certificate_expired` each
  and the critical overview line; a failed read keeping the last good certificate and its time, the
  unread line after a day, the stale certificate still told; the own certificate read from its file with
  no connection, a missing file said; removing an address drops its result; the demo and a stored `fake:`
  entry read nothing). `demo/demo.test.ts` gained: the three certificate routes answer "Switched off in
  the demo", and the seeded demo has no endpoint at all. The boundary test (`executors.test.ts`) passes:
  only `index.ts` imports the transport. The whole suite on this branch: 411 tests, 394 passed, 17
  skipped, 0 failed; `npm run typecheck` and `npm run build` green.
- **In a real browser** (headless Edge through `scripts/lib/cdp.mjs`), against this branch's own server
  (API on 127.0.0.1:3450 serving the built UI over https with the fixture certificate, database
  `liminal_c50`) and three local TLS servers on 127.0.0.1:3461 to 3463 (expiring, long-valid, expired
  fixtures; a fourth address, 3464, with nothing listening): Settings, Certificates, the Status page, the
  overview and the wall view in both themes (morning and night) at 1360 and 390 px: no console errors, no
  horizontal scroll. Once in the browser: `192.168.1.0/24` refused with its message, the node's own
  address refused as already watched, the number of days set to 10 (only the expired one inside) and
  back to 21, *Check now*, the overview's *Open* landing on `/settings#certificates`, and an address
  removed with its *Remove* button and added again through the form (read alone, its error shown in
  about a quarter of a second, no other server contacted). A second node
  put on the NAS's address showed the node's row *Certificate expires* and the NAS merged into it. The
  local servers logged every connection the app made: 15 handshakes, all completed (no handshake error),
  0 bytes of application data received on each. `node scripts/contrast.mjs`: all 66 pairs pass (no colour was added; the new CSS is
  layout only).
- **Screenshots**: `docs/competition/screens/c50/` (not committed; local fixture data, useful only as a
  record of this check): `settings-certificates-*`, `status-*`, `overview-*`, `wall-*` in morning and
  night at 1360 and 390, `form-range-refused-morning-1360`, `status-node-*` and `settings-node-*`.

## Shared files this branch changes (for the merge)

- `server/src/services/settings.ts`: one key in DEFAULTS, `certificates.warnDays: 21`.
- `server/src/services/notify.ts`: two entries in `IMMEDIATE` (`certificate_expiring`, `certificate_expired`).
- `server/src/services/status.ts`: an import and one loop after the backups' lines (`certificateAttention`).
- `server/src/services/machine-status.ts`: `addStatusSection`, `CoreStatusSection` and
  `coreStatusSections` after `addStatusReasons` (and an `errorMessage` import); `machineStatus` unchanged.
- `server/src/http/routes/state.ts`: `/api/v1/status/machines` puts the core's sections before the modules'.
- `server/src/http/routes/index.ts`: `certificateRoutes` at the end of `apiRoutes`.
- `server/src/background.ts`: the task `certificates` (after `backups`) and `'certificates'` in `DEMO_SKIPS`.
- `server/src/index.ts`: `setCertificateReader` after `setBackupClientFactory`.
- `server/src/demo/demo.test.ts`: three refused routes and one assertion added to the refusal test.
- `web/src/pages/Settings.tsx`: a tab `certificates` after `backups`.
- `web/src/pages/Status.tsx`: a section may carry `link`, `linkText`, and per row `label` and `when`
  (modules' sections render as before); row keys no longer collide on equal names; the intro names the
  certificate watch; the wall's machine cards show the reason's word and the date when it is not today
  (a certificate's expiry is weeks away; before, only a time was shown).
- `web/src/styles.css`: five layout rules at the end (`.cert-list`, `.cert-head`), no colour.
- `docs/status.md` (two table cells and a paragraph), `docs/demo.md` (one sentence).

## Still to do (for the merging session)

- The lab run the brief asks for: on lab-app, make a certificate that expires within the warning period
  (for example `openssl req -x509 -days 10` served by a throwaway `openssl s_server` or nginx on a lab-only
  port), add it in Settings, Certificates, see the overview line, the Status section and the
  notification, and check the lab node pve-p1's API certificate and lab-app's own; then remove the
  address and the throwaway server. Record it in docs/verification-log.md.
- docs/going-public.md's gitleaks table: three new findings of the private-key class, the fixture keys
  `server/src/test/tls/{long,expiring,expired}.key` (test material made by `make-fixtures.sh`; they
  protect nothing).
