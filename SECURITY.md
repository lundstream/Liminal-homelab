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

## In scope

- The app itself: the API, sign-in, sessions and the setup token, rate limits, the web UI.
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
- Denial of service by flooding the app from your own network.
- Findings from automated scanners without a way to exploit them.

## Supported versions

Only the latest commit of `main` is supported. Update with `./deploy/update.sh` (README).
