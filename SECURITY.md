# Security

## This tool holds keys to your machines

Liminal Homelab is trusted with a lot: an API token for your Proxmox node that can snapshot,
roll back, back up, restore and start your guests, SSH keys that log in to your Linux guests
with sudo, to your Windows servers as an administrator and to your Docker hosts with access to
the Docker socket (which is the same as root there), and the password of your mail server. It
runs commands as root and as SYSTEM on those machines. A flaw in it can be a flaw in every
machine it manages. Please treat what you find accordingly, and report it privately.

## Reporting a vulnerability

Do not open a public issue, pull request or discussion for a vulnerability.

Use GitHub's private reporting: the repository's **Security** tab, **Report a vulnerability**.
If that is not available to you, open an issue that says only that you have a security matter
to report and asks for a private channel, without any details.

Please include what is affected (version or commit), how to reproduce it, and what an attacker
could do with it. You will get an answer within a week. Once a fix is released, the report is
credited in the release notes unless you prefer not to be named.

## Signing in

Turn on the second factor (Settings, Account and segmentation): time-based one-time codes from any
authenticator app (setting it up asks for the password), ten recovery codes shown once, and a code
asked again before anything that adds or changes a connection, stores a secret, adds code to run on
your machines, updates the app or turns the second factor off. The app also keeps a list of
signed-in sessions you can end, a sign-in log of every attempt (90 days), and slows down guessing
with device cookies, so that failures from elsewhere can delay strangers but never lock out a
browser, or an address, you have signed in from before; a new browser on a new address can be held
off while someone keeps guessing. A lost phone: a recovery code signs you in. If the phone and the recovery codes are both lost, only the
machine's own console turns the second factor off (`node server/dist/cli.js disable-2fa <user>`,
docs/troubleshooting.md). How each part works and what it does not cover: docs/trust-model.md,
Signing in.

## In scope

- The app itself: the API, sign-in, sessions and the setup token, rate limits, the web UI.
- The second factor and its recovery codes, the step-up before dangerous actions (a route that
  changes a connection or stores a secret without asking for a code is a vulnerability), device
  cookies and the sign-in delays, the sign-in log, and `disable-2fa` on the console.
- How secrets are kept: credentials and keys sealed at rest, never returned to the browser,
  replaced in logs, job text, mail and exports.
- The zone rule: a credential used outside its zone, or a module reaching a target, a file,
  the network or a secret it was not given.
- Everything the app runs on a target: the Linux job scripts, the Windows helper
  (`deploy/windows/helper/`), the Docker and Proxmox calls; anything that lets someone run a
  command they should not, or makes a safety net or rollback fail silently.
- The pinned trust in host keys and the Proxmox TLS certificate.
- `deploy/install.sh`, `update.sh`, `backup.sh`, `restore.sh` and the container image.
- The optional modules shipped in this repository.

## Out of scope

- Your machines' own security: the operating systems, Proxmox, Docker and the services on them.
- Attacks that need someone already signed in to the app as its owner, or root on the app's VM.
  Getting past the second factor's step-up from a signed-in session is in scope.
- Denial of service by flooding the app from your own network.
- Findings from automated scanners without a way to exploit them.
- What [docs/known-limitations.md](docs/known-limitations.md) already describes (a remote action that a lost lease
  cannot take back, the self-update's two ways back that need you, the Windows helper's install without a safety net,
  and the two deliberate exceptions to the safety net), unless you find a way through it that the page does not name.

## Supported versions

Only the latest commit of `main` is supported. Update with `./deploy/update.sh` (README).
