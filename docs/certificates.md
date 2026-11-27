# Certificates that are about to expire

**Settings, Certificates** watches the TLS certificates of the endpoints the app already talks to,
and of the addresses you add there by hand. It shows how many days each one has left, who issued
it and which names it is valid for, and it warns on the overview, on the Status page and through
your notifications when fewer days remain than the number you choose (21 by default).

## What is checked

| Source | Address | How |
| --- | --- | --- |
| Each Proxmox node under Machines | its address and API port (8006 unless you set another) | a TLS handshake |
| The backup server of Settings, Backups | its address and port (8007 by default) | a TLS handshake |
| This app | the certificate file it serves (`LIMINAL_TLS_CERT`, `/etc/liminal/tls/cert.pem` on a standard install) | read from the file, no connection; nothing when the app serves plain http |
| Addresses you add | one host name or IP address and one port, with a name if you like (at most 50) | a TLS handshake |

An address the app knows from two places is read once and listed under the first of them.

## What is never done

- **No scanning, no discovery.** Nothing is looked for on the network. The address field takes one
  host name or one IP address; the port has its own field. A URL (`https://`), a path, a user name,
  a wildcard (`*`), a range (`192.168.1.1-20`) or a subnet (`192.168.1.0/24`) is refused with a
  message, never expanded.
- **Nothing is sent but the TLS handshake.** The client hello carries the host name as SNI (no name
  for an IP address). When the handshake completes the certificate is taken and the connection is
  closed at once with TLS's own close alert: no HTTP request, no application data, no credential, no
  token. Any certificate is accepted, because it is only read: self-signed certificates are normal in
  a homelab. A test runs a real TLS server on 127.0.0.1 and checks that it receives no application
  data at all.
- **No retries in a loop.** Each address is read every 6 hours and when you press **Check now** (and
  once when you add it), four at a time, with a limit of 10 seconds for the connection and the
  handshake together. A server that offers only TLS older than 1.2 is not read, and the error says
  so; one that does not speak TLS on that port is said to be one.
- **Nothing pretend.** Addresses that start with `fake:` (the development fakes and the demo) are
  never connected to. The demo reads no certificate at all: its background check is left out and
  its routes for adding, checking and the number of days are switched off.

## What is shown

For each certificate, first: the days left (a badge), when it expires, the names it is valid for (its
subject alternative names) and the issuer ("itself" when it is self-signed: the issuer is its own
subject and its own key verifies the signature), when it was last checked, and the last error. Under
*Technical details* (since item 60): the address it was read from, the issuer's full name, whether it
is self-signed, when it became valid, the SHA-256 fingerprint (as Proxmox shows it) and when it was
read. A check that fails keeps the certificate read
before, with its date, and says since when it fails; the days left keep counting down from it, so a
certificate can still be warned about while its server does not answer.

## The warning

**Warn when fewer days than this remain** (Settings, Certificates): a whole number from 1 to 365,
21 by default.

- **The overview** says *N certificates expire in fewer than 21 days* (needs a look) and *N
  certificates have expired* (critical), each naming the certificates, linked to Settings,
  Certificates. A certificate that could not be read for more than a day is a line too, except a
  Proxmox node's: whether its API answers is said by its discovery already.
- **The Status page**: a Proxmox node's certificate is a reason on the node's row (*Certificate
  expires*, needs a look; *Certificate expired*, problem; quietly *valid for N days more* otherwise).
  The others (the backup server, this app, your addresses) are a section **Certificates** below the
  machines, on the page and on the wall view. Nothing is probed for the page: it shows what the last
  check read.

## Notifications

Two events, mailed at once and sent to ntfy and Discord like the other events that go out at once
(Settings, Mail and notifications):

| Event | When | Severity |
| --- | --- | --- |
| *certificate expires in N days* | the first check that finds a certificate with fewer days left than your number | warning |
| *certificate expired* | the first check that finds a certificate past its end | critical |

Each certificate and stage is told once: the event's key holds the certificate's fingerprint, so a
renewed certificate is a new one and is told again only when it comes close itself. A certificate
that is already expired when first read is told as expired only. Changing the number of days later
does not tell a certificate that was already told; one that the new number brings inside is told at
the next check (within 6 hours, or at once with **Check now**). A check that fails still judges the
certificate read before, so an unreachable server's certificate is told when it comes close too.

## Renewing

- **A Proxmox node**: renew or upload it on the node (System, Certificates in its web interface).
  The app pins each node's certificate, so confirm the new fingerprint with the node's **Test** afterwards (Machines, the node).
- **The backup server**: renew it there (Configuration, Certificates), then confirm the new
  fingerprint in Settings, Backups.
- **This app**: put a new `cert.pem` and `key.pem` in `/etc/liminal/tls/` (owned by uid 1000, the
  key mode 400, as `deploy/install.sh` sets them) and run `docker compose restart app` in the
  install folder. The app reads its certificate when it starts, and the watch reads the file: after
  replacing it, the watch shows the new one at once, the browser after the restart.
