# Contributing

Thank you for wanting to help. Liminal Homelab patches machines while their owner sleeps, so
the bar for a change is that it never makes a machine less safe: every change to a target
happens inside a job with a safety net, a health check and a rollback.

## Reporting a bug

Open an issue on GitHub with:

- what you did, what you expected, and what happened;
- the version (`git log --oneline -1` in the app's folder, or the footer of the Settings page);
- the job's log if a job was involved: the job page, **Copy log as text**. The app replaces
  secrets it knows about in that text, but read it before you paste it: host names, addresses
  and user names stay in;
- your platform: Proxmox VE version, the guest's operating system, Docker version.

A security problem is not a bug report: see [SECURITY.md](SECURITY.md) and report it privately.

## Proposing a change

For anything larger than a small fix, open an issue first and describe the problem and the
change you have in mind, so we can agree on the approach before you spend time on it. Then:

1. Fork the repository and make a branch from `main`.
2. Keep the change focused. Follow the conventions in [CLAUDE.md](CLAUDE.md) (layout,
   commands, how jobs, providers and modules are built) and record a non-obvious design choice
   in [decisions.md](decisions.md) with its reason.
3. Optional features are modules ([docs/modules.md](docs/modules.md)): off by default, and
   importing only the module API.
4. Add or change tests so that the change is covered, and say in the pull request what you
   checked against real machines and what only against the fakes.
5. Open a pull request against `main` and describe what it changes and why.

No new dependency without a reason: say in the pull request why it is needed and what you
considered instead. Dependencies are pinned to exact versions.

## Running the tests

You need Node.js 22 and Docker.

```sh
npm install
npm run db:up        # the development Postgres on port 5435
npm run typecheck
npm test
npm run build
```

All three must pass before a pull request is merged. The tests run against fake machines
(`server/src/providers/fake/`) and a real Postgres. Tests against real services are opt-in;
CLAUDE.md lists them (for example `LIMINAL_IT_SSH=1 npm test` with the development SSH
target).

## Contributor agreement

Code contributions are accepted only under a contributor agreement that lets the project's
owner license the project as a whole, including your contribution. The owner will provide the
agreement; until it is published, please open an issue rather than a pull request with code.
Reports, ideas and reviews are welcome without it.

## Conduct

Be kind and specific. Assume good intent, and keep discussions about the work.
