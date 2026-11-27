# The public demo

The [demo](demo.md) is made for one person on their own computer. People who vote in a competition
may not want to install anything, so this is a variant the owner could choose to put on a server of
his own, for strangers to open in a browser. **It is prepared, not deployed**: the project runs it
nowhere, and by default it answers on the computer that starts it only.

```sh
docker compose -f docker-compose.public-demo.yml up --build -d
```

Then <http://localhost:8081/>, user **demo**, password **demo**. `docker compose -f
docker-compose.public-demo.yml down` removes the containers and networks (there are no volumes). From
Git Bash on Windows, run it from PowerShell or `cd "C:/path/to/Liminal-homelab"` first (docs/demo.md).

## What a visitor can do, and what not

Every visitor signs in to the same account, and between resets they all see what the others did. So
the public demo keeps only what replays the pretend home, and refuses everything that would keep text
one visitor typed for the next one to see.

| Allowed | Refused in the public demo (still allowed in the demo on your own computer) |
| --- | --- |
| Looking at every page | Rings: adding, editing, removing, membership; exclusions (a reason is typed) |
| Dry run and Patch now on every pretend machine | Scripts, script versions, schedules (also the preview) |
| A container update of a container the pretend Docker host has | Portals (a link typed by one visitor, opened by the next) |
| Approving the job that waits for approval | Health checks: adding (a command or address is typed) and removing |
| Offering a held version again | Acknowledging findings or inventory items, removing an inventory item |
| Preflight, Test, Collect now, discovery, the pretend image scan | Stopping a job (one visitor would stop another's); a job ends by itself |
| Installing the pretend Windows helper (a job) | The software module's packages and uploads |

Refused everywhere in the demo, public or not, as before (D-206): targets, credentials, trusted
identities, mail, ntfy and Discord, a language model, the backup server, certificates, module switches
and addresses, restart, and a new password for the demo account. The audit log is not shown in the
public demo: it holds every visitor's address and what a failed sign-in typed as the user name.

A refused button answers *Switched off in the public demo: everyone who visits shares it, so it keeps
nothing a visitor types or sets up for the next one.* The list is `demo/policy.ts` (`PUBLIC_ALLOWED`, a
subset of the demo's list); `demo/public.test.ts` has one row with the reason for each entry of the
demo's list, and it fails when a read route is added that nobody has decided about (shown, or hidden
like the audit log). A free text that still reaches the app: the container name in a container update,
which is checked against the pretend host's containers, so a visitor's text never becomes a job's name.

## Limits

| What | Limit | Where |
| --- | --- | --- |
| Sign-ins | 10 per address in 10 minutes, counted whether they succeed or not (each costs a 128 MiB password hash); 5 failures per address in 15 minutes as everywhere. No limit per user name: the account is shared and its password is public, so one would only let a visitor lock everyone out | the app |
| Job starts (Dry run, Patch now, a container update, an approval, the helper) | 10 per address in 10 minutes | the app |
| Jobs queued or running at once | 4, for all visitors together (the story's waiting approval not counted) | the app |
| Every other change (preflight, collect, offer again, a job start...) | 120 per address in 10 minutes | the app |
| Requests | 120 at once, then 10 a second, per address | the edge |
| Connections | 24 per address, 512 in all | the edge |
| Request body | 64 KiB | the edge |
| Request head | 16 KiB, sent within 10 seconds; the whole request within 30 seconds | the edge |
| The app's answer | 30 seconds | the edge |

An IPv6 address counts by its /64, since one home usually has a whole /64. The limits are in memory: a
reset clears them along with everything else. Past a limit the answer is 429 with `Retry-After` and a
sentence that says which limit and when to try again. Measured: one address at all its limits for 10
minutes (120 changes, 10 of them Dry runs) made the in-memory database grow by 0.13 MiB; the database's
tmpfs had 190 MiB free after the story, so filling it within one 2-hour reset would take on the order of
a hundred addresses all at their limits the whole time.

**Every visitor behind one address shares its limits.** Without further setting the edge sees each
connection's own address. On this workstation (Docker Desktop) every connection from the host to the
published port arrived from `10.231.58.1`, the gateway of the network `outside`: a TLS proxy on the
same host would then be one address for all visitors, and one busy visitor would slow the others (seen
here: a browser check of the pages started right after 160 requests in a row from this host failed, and
passed when run again two minutes later; most likely that one address's bucket was empty). Set
`LIMINAL_PUBLIC_DEMO_PROXY` to the address the proxy is seen from (below).

## The reset

At every start the demo empties its database and plays the story again (D-206). The public demo also
exits on a timer, `LIMINAL_PUBLIC_DEMO_RESET_MINUTES` (120 by default, from 0.1 to 1440), cleanly (exit
code 0), and Docker starts it again (`restart: always`). Its database lives in memory (`tmpfs`), so a
restart of the database container gives an empty one; the app notices within half a minute that its
story is gone (its marker row) and exits too, so it starts again rather than run on an empty database.
After a reset every session is gone, so a visitor is back at the sign-in page, and nothing anyone did
is left: no job, no hold offered again, no approval. The banner on every page says when the next reset
is, in the visitor's own time, and that what a visitor does is seen by other visitors until then.

## How it is built

```
   visitor ── 127.0.0.1:8081 ──► edge ──(front, internal)──► app ──(back, internal)──► db
                                  │
                        outside (a normal network: the only one with a way out)
```

| | db | app | edge |
| --- | --- | --- | --- |
| Image | `postgres:18-alpine` (as the demo) | the demo stage of the Dockerfile | the same image, `node server/dist/edge.js` |
| User | 70 (the image's postgres) | 1000 (node) | 1000 (node) |
| File system | read-only | read-only | read-only |
| What it may write (tmpfs) | `/var/lib/postgresql` (256 MiB, the data) and `/var/run/postgresql` (1 MiB, socket and lock) | nothing: `/data` is an empty read-only tmpfs, so Docker makes no writable anonymous volume for the image's `VOLUME` | nothing: the same empty `/data` |
| Capabilities | none (`cap_drop: [ALL]`) | none | none |
| `no-new-privileges` | yes | yes | yes |
| Memory (no swap beyond it) | 512 MiB (its data is in memory too) | 640 MiB | 128 MiB |
| CPU | 1 | 1 | 0.5 |
| Processes | 64 | 64 | 32 |
| Networks | `back` | `back`, `front` | `front`, `outside` |
| Published port | none | none | `127.0.0.1:8081` |

`front` and `back` are `internal: true`: Docker gives them no route anywhere, so the app and the
database have no way out at all, and the app's own guard (D-206) refuses every connection but the
database's besides. A container only on internal networks cannot publish a port, so the edge stands
between `front` and the normal network `outside`. It is not on `back`: it cannot reach the database.
No container mounts the Docker socket or anything from the host. Container logs are kept by Docker on
the host's disk, at most 3 files of 10 MB per container.

**The edge** (`server/src/demo/edge.ts`, run by `server/src/edge.ts`) is a small reverse proxy written
for this with Node's own `http` module; it needs no new image. It passes plain HTTP/1.1 to one upstream,
`app:8443`, and nothing else: no WebSocket or other upgrade, no CONNECT, no absolute URL (`GET
http://elsewhere/`, an open proxy's request), no path with an escape it never needs (`/%61pi/...` is
another spelling of `/api/...`), only GET, HEAD, POST, PUT, PATCH and DELETE. It drops the
hop-by-hop headers and anything a client says about itself (`X-Forwarded-*`, `Forwarded`, `X-Real-IP`,
`Via`) and names the visitor in `X-Forwarded-For` with the address it saw. The app trusts that header
from the edge's fixed address on `front` alone (`LIMINAL_PUBLIC_DEMO_EDGE`, `10.231.57.10`), so its
limits count the visitor, not the edge. The edge's own process runs under the same guard as the demo's:
it may connect to the app and nowhere else. It logs a refusal (which limit, which address) at most once a
minute per address and reason.

## What was tried against it

On 27 November 2026, on the owner's workstation (Windows 11, Docker Desktop), on the image built from
this branch, behind `127.0.0.1` only. `node scripts/public-demo-check.mjs <command>` repeats each group
against a running public demo (`LIMINAL_PUBLIC_DEMO_PROJECT` names the compose project); the tests are
`server/src/demo/public.test.ts`, `edge.test.ts` and `http/hardening.test.ts`.

| Tried | Result |
| --- | --- |
| `inspect`: user, read-only, capabilities, `no-new-privileges`, privileged, limits, mounts, ports, networks of all three | as in the table above; no bind mount, volume or socket; only the edge publishes, on 127.0.0.1; `front` and `back` internal; the edge not on `back` |
| `no-way-out`: from a new Node process in the app (not under the app's guard): DNS of `example.com` and `host.docker.internal`, TCP to 1.1.1.1:443 and 8.8.8.8:53, HTTPS and HTTP; the same with busybox in the database | every one failed (`ENETUNREACH`, `EAI_AGAIN`); the app has no default route |
| `breakout`: writing to `/`, `/tmp`, `/var/tmp`, `/app`, `/app/server/dist`, `/data` in the app | read-only file system, every one |
| the app's capabilities and `su` to root | `CapEff` and `CapBnd` all zero, `NoNewPrivs: 1`, seccomp on; `su` fails; `mount` fails |
| 200 background processes in the app | stopped at the process limit (`Cannot fork`); the app kept answering |
| 1 GiB in the edge (its limit is 128 MiB) | the kernel killed that process; the edge itself kept running |
| the database from the edge | the name `db` does not resolve there and nothing connects |
| `edge`: an absolute URL, CONNECT, a WebSocket upgrade, TRACE, Content-Length with Transfer-Encoding (request smuggling), a 70 KB body | 400, 405, 400, 405, 400, 413 |
| a spoofed `X-Forwarded-For` and `X-Forwarded-Host` | the app recorded the address the edge saw, never the claimed one |
| 30 connections at once, 160 requests in a row from one address | 8 connections closed at once; 39 requests answered 429 |
| other spellings of `/api/v1/audit`: `/%61pi/v1/audit`, `/api/v1/%61udit`, `/api%2fv1%2faudit`, `//`, `./`, `../`, `;`, `%00`, upper case, and `../` towards `/etc/passwd` | **the first one answered the audit log without a session** (found here, see below); now the edge refuses the escaped ones and `%00` with 400, and the app itself answers 401 to `/%61pi/v1/audit`; the others answered 401 without a session, the sign-in page or 404, never data |
| every refused action, the password, a target, a credential, a channel, a restart, as a signed-in visitor; and through an escaped path | 403 with the public demo's or the demo's message (tests) |
| a container update naming a container that does not exist (a visitor's text as a job's name) | 400; the job list keeps nothing (test) |
| six sign-ins at once (run); eleven from one address, fifteen wrong passwords from three addresses (tests) | all six answered in 2 s; the eleventh refused; a fourth address still signs in |
| `reset` with `LIMINAL_PUBLIC_DEMO_RESET_MINUTES=2`: a visitor signs in, starts Patch now on docker01, waits | the app exited with code 0 and Docker started it again; the visitor's session answered 401, the job 404, the story was back (15 jobs) |
| `docker restart` of the database | the app noticed its empty database 22 s later, exited, and answered again after 26 s with a new story |
| the pages in headless Edge through the edge (`node scripts/demo-check.mjs pages` with `LIMINAL_DEMO_URL=http://127.0.0.1:8081 LIMINAL_DEMO_PUBLIC=1`) | every page, night and morning, 1360 and 390 px: the public label with its time, no console error, no sideways scroll; Patch now on web-lab followed live and rolled back in 26 s; the Audit log tab and Add ring say why they are off |

**Found and fixed: a percent-escaped path skipped every check, in any installation.** The app decided
whether a request was an API request by the raw URL, while its router decodes escapes, so
`GET /%61pi/v1/audit` ran the audit log route without a session, and the X-Liminal check and the demo's
policy were skipped the same way. This was not only the demo: a normal installation answered reads to
anyone who could reach it. The app now decides by the route it matched as well (`http/app.ts`), with a
test that fails on the old code, and the edge refuses such paths too.

## Measured

On the same workstation, base images already on it, the other services of the machine running as usual:

| What | Result |
| --- | --- |
| Building the image, no cache (`build --no-cache`) | 27.8 s and 20.8 s (two builds) |
| Building again after a change to the source, with the cache | 4 s |
| From `up -d` on nothing to the sign-in page through the edge | 7.2 s and 6.5 s (Postgres made, the story played) |
| A reset on the timer: from the app's stop to its answering again | 3.7 s |
| Memory at rest (a minute or more after the start) | on average db 97 and 99 MiB (highest 115), app 50 and 91 MiB (highest 91), edge 14 and 15 MiB (highest 17) |
| Memory during Patch now on web-lab (21 s, rolled back) | db at most 104 to 107 MiB, app 52 to 93 MiB, edge 15 to 17 MiB |
| Memory during six sign-ins at once | app at most 308 to 349 MiB (two 128 MiB password hashes at a time) |
| Processes | 12 to 18 per container, of 32 to 64 allowed |
| The database's tmpfs after the story | 66 MiB of 256 MiB (data and WAL) |

The two runs differ because they were two starts on a busy workstation; both are given.

## If the owner publishes it

Nothing here has been done; it is what the setup above expects.

1. A virtual machine or host of its own, with nothing else on it, on a network from which it reaches
   nothing of the home or the lab (its own VLAN, or a firewall that drops everything from it inwards).
2. Docker and a clone of the repository; `docker compose -f docker-compose.public-demo.yml up --build -d`.
3. A reverse proxy with TLS on the same machine (Caddy or nginx, for example), with its own limits per
   address, passing to `http://127.0.0.1:8081`. The edge then sees that proxy as the gateway of `outside`
   (`10.231.58.1` on this workstation; check `SELECT DISTINCT ip FROM sessions` in the database after a
   sign-in), so start it with `LIMINAL_PUBLIC_DEMO_PROXY=10.231.58.1`. Tried here by playing that proxy from
   the host: the app recorded each visitor's address, and one visitor's 429s did not touch another's.
   Trusting the gateway means trusting every process on the host that can reach 127.0.0.1:8081, so keep
   the published port on 127.0.0.1. No TLS proxy was tried in this project.
4. If `10.231.57.0/24` or `10.231.58.0/24` is in use on the machine, set `LIMINAL_PUBLIC_DEMO_NET` and
   `LIMINAL_PUBLIC_DEMO_OUTSIDE_NET` to two other /24 prefixes (three numbers, for example `10.77.1`).
5. While it is up: `docker compose -f docker-compose.public-demo.yml logs --since 1h`, `docker stats`, and
   the machine's own updates; after a security release of Node or Postgres, `up --build -d` again (it pulls
   nothing new by itself). After the vote: `docker compose -f docker-compose.public-demo.yml down`.

## Till ägaren: den risk som finns kvar

Det här är en webbapplikation som byggdes på en vecka och som ingen utomstående har granskat, och allt
ovan gör den svårare att missbruka utan att göra den säker. Den som når den kan hitta fel som ingen av
oss känner till, i appen, i Node, i Postgres, i Linux eller i Docker, och ett fel i kärnan eller i Docker
kan låta någon ta sig ut ur en container även när allt är avstängt som här: containrarna delar kärna med
maskinen de körs på, och en container är ingen virtuell maskin. Felet med den kodade sökvägen ovan, som
hittades först när jag själv försökte bryta mig in, visar hur sådant ser ut. Kör den därför inte på en
maskin där något annat av värde finns. Lägg den i en egen virtuell maskin eller på en egen värd, utan
andra tjänster, utan nycklar eller lagring som hör till något annat, och på ett nätverk där den inte når
resten av ditt hem eller labb. Framför den behövs en omvänd proxy med TLS och egna gränser för anrop och
anslutningar per adress, eftersom appen själv bara talar http. Gränserna i appen räcker mot en enskild
besökare men inte mot många adresser samtidigt: en överbelastning kan göra demon långsam eller oåtkomlig
fram till nästa återställning, och det är priset för att den är öppen. Kantproxyn är den enda container
som har en väg ut på nätet; den kör bara en liten proxy, men om någon knäcker den når den internet, så en
regel i värdens brandvägg som stoppar nya utgående anslutningar från nätverket outside vore ett bra extra
lager (det är inte prövat här). Håll maskinen och Docker uppdaterade, bygg om när Node eller Postgres får
säkerhetsrättningar, titta på loggarna och minnet några gånger om dagen under omröstningen, och ta ner
den med `docker compose -f docker-compose.public-demo.yml down` när omröstningen är slut. Inget av detta
har körts mot internet i projektet: allt prövades på arbetsstationen, bakom 127.0.0.1.

## Not tried

- On a Linux host, behind a real TLS proxy, or reachable from anywhere but this workstation.
- IPv6 visitors live (the /64 grouping is tested in code only).
- A firewall rule on the host for the edge's way out.
- Many addresses at once (a distributed flood); only one and a handful of addresses were tried.
- The slow-reader limit of the edge (a client that reads its answer very slowly) is in the code; the test
  covers an answer that stops, not a reader that is slow.
