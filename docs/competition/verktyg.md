# Verktyg, modeller, bibliotek och tjänster

Allt som använts för att bygga och köra Liminal Homelab, och vad det användes till.
Versionerna för biblioteken är de som låsfilen (`package-lock.json`) installerar;
intervallen står i `package.json`, `server/package.json` och `web/package.json`.

## AI

| Verktyg | Vad det användes till |
| --- | --- |
| Claude Code (Anthropic) | Agentverktyget som läste uppdragen, skrev all kod, alla tester och all dokumentation, körde kommandon, tester och webbläsarkontroller och gjorde varje commit. I session 2 och 3 kördes det som tillägg i VS Code. |
| Claude Opus 5.5 (Anthropic) | Modellen bakom Claude Code i alla sessionerna. Varje commit bär raden `Co-Authored-By: Claude Opus 5.5`. |
| `scripts/token-usage.ps1` | Räknar tokenförbrukningen per session och dag ur Claude Codes egna loggar och skriver `token-usage.md` och `token-usage.csv` (commit 56d3a1f). |
| ccusage | Räknade tokenförbrukningen för sessionerna ur Claude Codes egna loggar (se `tokens.md`). |
| Ollama på ägarens nätverk, med modellerna qwen2.5:14b och qwen3-vl:8b | Provkörning av loggmodulen: appen skickar ett sammandrag av loggar och får fynd tillbaka. I session 5 också rapporterna (punkt 33), i utvecklingsmiljön och i labbet. Bara modeller som redan fanns på servern användes; inget laddades ner eller ändrades. qwen2.5:14b användes i alla sessionerna som provade en modell, qwen3-vl:8b i session 1 (`plan.md`, punkt 13). |

Appens språkmodell, som sedan session 5 ställs in på ett ställe och används av både loggmodulen
och rapporterna, kan också vara Anthropics Messages API (standardmodell `claude-opus-5-5`) eller
en tjänst med OpenAI-kompatibelt API. De har bara provats mot en låtsasserver i testerna; ingen
nyckel har använts.

## Utvecklingsmiljö

| Verktyg | Vad det användes till |
| --- | --- |
| Windows 11 | Ägarens arbetsstation, där allt byggdes. |
| Visual Studio Code | Redigeraren som Claude Code kördes i (session 2). |
| Node.js 22 (22.14.0 på arbetsstationen) och npm med workspaces | Kör server, tester och byggen; `server` och `web` är två workspaces. |
| PowerShell 7 och Git Bash | Kommandon på arbetsstationen. |
| Windows PowerShell 5.1 och PowerShell 7, med PowerShells egen parser | Session 3: Windows-hjälparens skript kontrolleras med parsern i båda versionerna, och hjälparens funktioner för kontrollsumma, uppackning och att hitta winget körs i en tillfällig mapp utan administratörsrättigheter (`deploy/dev/helper-check.ps1`). Inget installerades och inget kördes som SYSTEM. |
| Git och GitHub | Versionshantering; en commit och push efter varje färdig punkt. |
| Docker Desktop (Docker 29.9.2) | Utvecklingsdatabasen och testmaskinerna i `docker-compose.dev.yml`. |
| Microsoft Edge, huvudlöst, via Chrome DevTools Protocol | Kontroll av gränssnittet i en riktig webbläsare och alla skärmbilder (`scripts/lib/cdp.mjs`, `scripts/shoot.mjs`), utan något extra bibliotek. |

## Bibliotek i appen

Servern:

| Bibliotek | Version | Vad det används till |
| --- | --- | --- |
| fastify | 5.12.8 | Webbservern och API:t. |
| @fastify/cookie | 11.1.5 | Sessionskakan. |
| @fastify/static | 10.1.12 | Levererar det byggda gränssnittet. |
| drizzle-orm | 0.45.4 | Databasfrågor och schema. |
| pg | 8.23.1 | Anslutningen till Postgres. |
| ssh2 | 1.17.0 | SSH till Linux, Windows, Docker och Proxmox, utan agent på maskinerna. |
| nodemailer | 10.3.1 | E-post via ägarens SMTP-server. |

Gränssnittet:

| Bibliotek | Version | Vad det används till |
| --- | --- | --- |
| react | 18.3.1 | Gränssnittet. |
| react-dom | 18.3.1 | Gränssnittet i webbläsaren. |

Inget gränssnittsbibliotek, ingen CSS-ram och inga typsnitt från nätet: en egen liten
router och handskriven CSS med ljust och mörkt tema.

För utveckling och bygge:

| Bibliotek | Version | Vad det används till |
| --- | --- | --- |
| typescript | 7.0.2 | Typkontroll av server och gränssnitt. |
| tsx | 4.23.15 | Kör TypeScript direkt i utveckling och tester. |
| esbuild | 0.28.2 | Paketerar servern till en fil. |
| drizzle-kit | 0.31.11 | Skapar databasmigreringar ur schemat. |
| vite | 8.3.8 | Utvecklingsserver och bygge av gränssnittet. |
| @vitejs/plugin-react | 6.3.0 | React i Vite. |
| @types/node, @types/pg, @types/ssh2, @types/nodemailer, @types/react, @types/react-dom | 22.20.5, 8.23.1, 1.15.6, 8.0.2, 18.3.31, 18.3.7 | Typer för TypeScript. |

Testerna använder Nodes inbyggda testkörare (`node:test`), inget extra ramverk.

Punkt 16 (session 3) lade inte till något bibliotek. Tidszoner och sommartid räknas
med Nodes inbyggda `Intl`, cron-uttrycken tolkas av en egen liten funktion, uppladdade
zip-filer tas emot som en ström och kontrolleras med `node:crypto`, och testerna bygger
sina zip-filer med `node:zlib`.

## Containeravbilder och program

| Avbild eller program | Vad det används till |
| --- | --- |
| node:22-trixie-slim | Basen för appens egen avbild. |
| debian:trixie-slim | Steget i bygget som hämtar och kontrollerar Trivy. |
| Trivy 0.76.2 | Sårbarhetsskanning av containeravbilder; versionen och kontrollsummorna är låsta. |
| postgres:18-alpine | Databasen, i produktion och utveckling. |
| docker:29-dind | Testvärd för Docker (Docker i Docker med SSH), bara i utveckling. |
| debian:trixie-slim och debian:trixie-20261005-slim | Testmaskin för Linux med SSH, bara i utveckling; den daterade avbilden ger riktiga paket att uppgradera. |
| axllent/mailpit v1.33.0 | En riktig SMTP-server att skicka testmejl till, bara i utveckling. |
| debian:trixie | Installationstestet av `deploy/install.sh` på en ny Debian. |
| koalaman/shellcheck v0.10.0 | Granskning av skalskripten. |
| nginx:1.27-alpine, nginx:mainline-alpine, busybox:1.36, busybox:1.37, traefik/whoami:v1.10 | Demoavbilder i testvärden för lyckade och avsiktligt trasiga containeruppdateringar. |

## Det appen arbetar mot

| System | Hur |
| --- | --- |
| Proxmox VE | REST-API med API-token och fastlåst TLS-certifikat: inventering, ögonblicksbilder, backup, återställning, start av gäster. |
| Proxmox Backup Server | Som lagring för backup när en gäst inte kan ta ögonblicksbilder; från session 6 också läsande, för säkerhetskopiornas status per gäst. |
| Linux (Debian, Ubuntu; Fedora och RHEL-familjen) | SSH med nyckel; apt eller dnf. |
| Windows Server | Den inbyggda OpenSSH-servern och PowerShell; Windows Update Agent via en liten hjälpare som körs som SYSTEM. Från punkt 16 kör hjälparen också schemalagda skript och programinstallationer; zip-paket kopieras dit med SFTP. Windows Update, zip-paket och winget har körts på riktigt i labbet (session 4); PowerShell-skript genom hjälparen bara mot låtsasvärlden. |
| winget (Windows Package Manager) | Programinstallation på Windows (punkt 16.4); winget.exe hämtas ur App Installer-paketets mapp, eftersom det inte finns i sökvägen för SYSTEM. Installerat, hoppat över och borttaget på riktigt i labbet (session 4, D-175). |
| apt och dnf, för programinstallation | Punkt 16.3: installation och borttagning av paket efter namn, och en kontroll i paketdatabasen av om det redan är installerat. Provat på riktigt med apt i testcontainern. |
| Docker Engine | Dockers API över SSH, och `docker compose` för compose-projekt. |
| Containerregister (till exempel Docker Hub) | Via Docker-värden, för att se om en nyare avbild finns. |
| SMTP | Ägarens egen e-postserver. |
| Trivys sårbarhetsdatabas | Hämtas av Trivy vid skanning. |
| En språkmodell (Ollama, OpenAI-kompatibel eller Anthropic) | Loggmodulen och rapportmodulen, bara om ägaren slår på dem, och bara mot den adress ägaren anger i Settings, Language model. Hemligheter som appen känner igen tas bort innan något skickas. |
| NVD (`services.nvd.nist.gov`) och CISA (`www.cisa.gov`) | Bara sårbarhetsbevakningen, bara om ägaren slår på den och bekräftar varje adress; långsamt, med cache (session 5). |

## Session 5: typsnitt, datakällor och nya verktyg

Session 5 lade inte till något bibliotek. Diagrammet i sårbarhetsbevakningen är handskriven SVG,
rapporternas kontroll av siffror, maskiner och CVE-nummer är en egen funktion, och språkmodellen
anropas med Nodes inbyggda `fetch`.

| Typsnitt (filer, inte beroenden) | Var det kommer från | Vad det används till |
| --- | --- | --- |
| Syne 700 och 800 | Webbplatsens repo (`lundstream/postliminalsystems.com`, grenen `liminal-homelab`), SIL Open Font License 1.1 | Rubriker och domen överst på översikten. |
| IBM Plex Sans 400 och 600 | Samma, SIL Open Font License 1.1 | Brödtext. |
| IBM Plex Mono 400 | Samma, SIL Open Font License 1.1 | Loggar, tider och kod. |

Typsnitten ligger som filer i `web/public/fonts/` tillsammans med licensen (`OFL.txt`) och
levereras av appen själv: ingenting hämtas från nätet när sidan visas. Märket och favikonen
kommer från samma repo och läses in genom `brand.json`.

| Datakälla | Hur | Vad den används till |
| --- | --- | --- |
| NVD, National Vulnerability Database (`services.nvd.nist.gov`, CVE API 2.0) | Bara om ägaren slår på sårbarhetsbevakningen och bekräftar adressen. Högst 36 anrop var 30:e minut, 6,5 sekunder isär (0,7 med en egen gratis nyckel, som förseglas). | Antal nya CVE per vecka och allvarlighet, och allvarlighet, datum och en mening om varje CVE som appen redan hittat på maskinerna. |
| CISA:s katalog över sårbarheter som utnyttjas (`www.cisa.gov`, Known Exploited Vulnerabilities) | En JSON-fil på ungefär 1,5 megabyte, en gång om dagen, med samma bekräftelse. | Vilka CVE som är kända för att utnyttjas, per vecka och på maskinerna. |
| Ollama på ägarens nätverk med qwen2.5:14b | Läsande körning med en modell som redan fanns; inget laddades ner eller ändrades. I labbet nåddes den genom en SSH-tunnel som arbetsstationen själv öppnade. | Rapporterna som en språkmodell skriver (punkt 33) och loggmodulen, som nu använder appens enda språkmodell. |

| Verktyg | Vad det användes till |
| --- | --- |
| gitleaks 8.24.3 (Docker, låst med digest) | Genomsökning av hela historiken och arbetsträdet efter hemligheter innan repot görs publikt (`docs/going-public.md`). |
| `scripts/contrast.mjs` | Räknar kontrasten för 66 färgpar i båda temana enligt WCAG och skriver tabellen i `docs/design.md`. |
| `scripts/lab-promises.mjs` | Driver punkt 29 till 33 i labbet: ringar, godkännanden, nya gäster, backup och återställning, Docker, modulerna, språkmodellen, rapporterna och kontrollen av varje sida i båda temana. |
| socat (Debian) på `lab-app` | Vidarebefordrar från appens containernät till SSH-tunneln mot ägarens Ollama, bara under punkt 33. |
| Proxmox mall `debian-13-standard_13.6-1` | LXC-containern `lab-lxc` i labbet. |
| Docker CE 29.10.1 från Dockers paketförråd | Docker-värden `lab-docker` i labbet. |

## Session 6: tokens, säkerhetskopior, tjänster utanför och kanaler

Session 6 lade inte till något bibliotek. Klienten till Proxmox Backup Server är samma kod som
talar med Proxmox VE, statusflödena och kanalerna använder Nodes inbyggda `fetch`, och väggvyn och
portalerna är vanliga React-sidor.

| Det appen arbetar mot | Hur |
| --- | --- |
| Proxmox Backup Server (läsande) | API med en token som bara har rollen DatastoreAudit och ett fastlåst certifikat: senaste säkerhetskopian per gäst, dess ålder och om den verifierats. Appen skickar bara läsande anrop; förkontrollen fallerar om token får mer. Provat på riktigt mot en server byggd i labbet. |
| GitHub (`www.githubstatus.com`) och Cloudflare (`www.cloudflarestatus.com`) | Deras egna statussidor (Atlassian Statuspage, dokumenterade, utan konto eller nyckel), bara om ägaren slår på modulen och bekräftar varje adress; var tionde minut. |
| ntfy och Discord | Händelserna som mejlas direkt går också dit, med samma ord. Adressen är en hemlighet och förseglas. ntfy provat på riktigt mot en server i labbet; Discord bara mot låtsade svar. |

| Verktyg eller program | Vad det användes till |
| --- | --- |
| ccusage (`npx --yes ccusage@latest session`) | Tokenantal och listpris per Claude Code-session, för att kontrollera `scripts/token-usage.ps1` (samma tal på token när). |
| Ollamas egen serverlogg på arbetsstationen | Tokenantalen för de lokala anrop som gjordes innan appen själv räknade (punkt 35). |
| Trivy 0.76.2 (den som följer med appen) | Skannar nu också appens egen avbild, utan att hämta något själv (punkt 38). |
| Proxmox Backup Server 4.2.14 från Proxmox paketförråd (pbs-no-subscription) | Servern `lab-pbs` i labbet, bara för punkt 39; borttagen efteråt. |
| binwiederhier/ntfy v2.11.0 | En ntfy-server inne i `lab-app`, bara under provet i punkt 42; borttagen efteråt. |
| `scripts/lab-c6.mjs` | Driver punkt 35 till 42 i labbet genom appens gränssnitt i headless Edge: skärmbilderna, statussidan, skanningen, backupservern, modulen, portalerna och kanalerna. |
| Portainers API (stack 64) | Webbplatsens nya bilder rullades ut som förra gången: "Pull and redeploy" på den enda stacken, inget annat på den värden. |

## Session 7: demon, README, sårbarheter i väntande uppdateringar, inventering och certifikat

Session 7 lade inte till något bibliotek. Demon är samma app med en miljövariabel, en spärr för
nätet och en påhittad hemmamiljö; den stora JSON-filen från Debian läses med en egen strömmande
läsare (`server/src/lib/json-select.ts`), Debians versionsjämförelse är skriven i modulen, och
certifikaten läses med Nodes inbyggda `tls` och `X509Certificate`. Två av punkterna (49 och 50)
byggdes av en andra Claude Opus 5.5 som underagent i samma session, var och en på en egen gren i en
egen arbetskatalog med egna databaser och portar, och slogs sedan ihop med `next`.

| Datakälla | Hur | Vad den används till |
| --- | --- | --- |
| Debians säkerhetstracker (`security-tracker.debian.org`, all information som JSON) | Bara om ägaren slår på sårbarhetsbevakningen och bekräftar adressen. Ett dokument på ungefär 90 megabyte, högst en gång om dagen och bara när det ändrats; det läses medan det kommer och bara källpaketen som väntar på maskinerna sparas. | Vilka CVE varje väntande uppdatering på Debian rättar. |
| Ubuntus säkerhetsmeddelanden (`ubuntu.com`, Ubuntu Security API) | Samma bekräftelse; 20 meddelanden per anrop, en gång om dagen, bara de nya. | Samma sak för Ubuntu. Bara provat mot inspelade svar: ingen Ubuntugäst fanns i labbet när modulen kördes. |
| Microsofts Security Update Guide (`api.msrc.microsoft.com`, CVRF API, utan nyckel) | Samma bekräftelse; listan över månadsdokument och de fyra senaste, ungefär 20 megabyte vardera, bara när Microsoft ändrar dem. | Vilka CVE varje KB-uppdatering för Windows rättar. |

| Verktyg eller program | Vad det användes till |
| --- | --- |
| postgres:18-alpine på tmpfs | Demons databas i `docker-compose.demo.yml`: allt försvinner när demon stängs. |
| Pillow 12.3.0 (Python, på arbetsstationen) | `scripts/frames-to-gif.py` gör den rörliga bilden i README av jobbsidan, fångad varannan sekund under en riktig återställning. Inget beroende för appen. |
| `scripts/demo-check.mjs` och `scripts/check-links.mjs` | Varje sida i demon i båda temana vid 1360 och 390 pixlar, och varje länk i README-filerna och guiderna. |
| `scripts/lab-c7.mjs` | Driver punkt 48 i labbet genom appens gränssnitt: PowerShellskriptet med hemligheten, paketen, scenario B på de nya gästerna och kontrollen av att hemligheten inte finns kvar på Windowsmaskinen. |
| Ubuntu 24.04, molnavbilden från 14 augusti 2026 (`cloud-images.ubuntu.com`) | Gästen `lab-ubuntu` i labbet, kontrollerad mot kontrollsumman bredvid; senare också Docker från Ubuntus paket `docker.io` (29.1.3). Borttagen efteråt. |
| AlmaLinux 9.8, GenericCloud från 10 augusti 2026 (`vault.almalinux.org`) | Gästen `lab-dnf` i labbet, kontrollerad på samma sätt. Borttagen efteråt. |
| Proxmox Backup Server från Proxmox paketförråd (pbs-no-subscription) | Servern `lab-pbs` i labbet igen, nu också som lagring för skyddsnätet och för en riktig återställning. Borttagen efteråt. |
| OpenSSL `s_server` inne i `lab-app` | Ett certifikat som gick ut om tio dagar, för provet av certifikatbevakningen. Borttaget efteråt. |
| Debian 13 i en ny gäst `lab-fresh` | Installationsguiden provad som en främling, två gånger. Borttagen efteråt. |
| `debian:bookworm` och `debian:trixie` (Docker, på arbetsstationen) | Installationstestet (`deploy/dev/install-test/run.sh`) på Debian 12 för första gången och på Debian 13 igen: installation, en tredje körning, säkerhetskopia, återläsning och uppdatering. |
| gitleaks 8.24.3 (samma avbild, låst med digest) | Genomsökning av historiken på alla grenar vid avslutet, och en kontroll av att inget värde ur labbets hemliga filer finns i någon version av någon fil. |
| En separat Claude Opus 5.5 som underagent | Granskningen i punkt 51, utan att se resonemanget bakom koden. |

## Session 8: filmerna, inloggningen, självuppdateringen och den publika demon

Session 8 lade inte till något bibliotek i appen. Koderna för den andra faktorn räknas med Nodes
inbyggda `crypto` (HMAC enligt RFC 6238), QR koden ritas av en egen kodare (`server/src/lib/qr.ts`),
och kantproxyn framför den publika demon är skriven i Node utan något bibliotek
(`server/src/demo/edge.ts`). Punkterna 55 och 57 byggdes av två underagenter, var och en på en egen
gren i en egen arbetskatalog med egna databaser och portar.

| Verktyg eller program | Vad det användes till |
| --- | --- |
| `scripts/record-b.mjs` | Inspelningen av scenario B: grindens förberedelse, sedan en sida i headless Edge med en bild var 500:e millisekund och en tidslista, och kontrollen utifrån. |
| Pillow 12.3.0 (Python, på arbetsstationen) med appens egna typsnitt (IBM Plex, `web/public/fonts/`) | `scripts/video/make-video.py` lägger ett band med bildtext, klockslag och hastighet under varje bild, efter planen `scripts/video/b8-plan.json`, och vägrar en plan med ett glapp eller ett tankstreck. |
| ffmpeg 7.1.5 från Debian 13, i en lokal avbild (`FROM debian:trixie`, `apt-get install ffmpeg`) | Kodade filmerna till H.264 utan ljud. Byggd på arbetsstationen eftersom en färdig avbild från en tredje part inte fick hämtas; inget installerades i Windows. |
| `scripts/stills-e.mjs` | Stillbilderna E-01 till E-09 för bidraget, ur labbet och demon. |
| `scripts/check-ui.mjs` | Punkt 53: varje sida i båda temana vid 1360 och 390 pixlar, sökningen med bara tangentbordet, och laddtiderna, i utvecklingsappen, en ny installation, labbet och demon. |
| `scripts/lab-c8.mjs` och `scripts/lab-morning.mjs` | Driver punkt 54 till 56 i labbet genom appens API och gränssnitt: den andra faktorn, felaktiga lösenord från en annan maskin, morgonbrevet och självuppdateringen. |
| node-qrcode 1.5.4, en gång, ur ett annat projekts mapp på arbetsstationen | Femton hela QR koder att jämföra den egna kodaren med, bit för bit. Resultatet ligger som data i testerna; det är inget beroende. |
| Git bundle över SSH, och taggar i labbets eget förråd | De två provversionerna av appen (en bra, en som fallerar med flit) till `lab-app`. Inga taggar gjordes på arbetsstationen eller på GitHub. |
| systemd (en path unit) på appens virtuella maskin | Startar uppdateraren `deploy/self-update.sh` som root när appen lagt en begäran i sin inkorg. |
| `docker-compose.public-demo.yml` och `scripts/public-demo-check.mjs` | Den publika demon på arbetsstationen bakom 127.0.0.1, och försöken att bryta sig ut ur den och missbruka den. Inget publicerades. |
| `scripts/lib/replace-exact.mjs` | Ändringar i texter som byter exakt de rader som räknats upp, och vägrar om antalet träffar inte stämmer. |
| Två underagenter (Claude Opus 5.5) | Byggde punkt 55 och punkt 57 på egna grenar. |
| En separat Claude Opus 5.5 som granskare | Granskningen i punkt 58, utan att se resonemanget bakom koden, och en till som prövade påståendena i README och i filmernas bildtexter mot bevisen. |
| ccusage (senaste versionen via npx, på arbetsstationen) | Kunde köras i session 8 och gav samma antal token som `scripts/token-usage.ps1` för sessionerna 7 och 8, och deras listpris. |

## Session 9: två granskningar utifrån

Session 9 lade inte till något bibliotek och ingen ny funktion. Den prövade och rättade det som två
granskningar utifrån hittade.

| Verktyg eller program | Vad det användes till |
| --- | --- |
| ChatGPT (OpenAI), som ägaren använde | Den 27 november: en granskning av gränssnittet utifrån skärmbilderna i repot, och en granskning av koden på `main` vid 4d22fac utan att köra den. Den rapporterade tre fel; alla tre stämde och rättades, vart och ett med ett test som fallerar på den gamla koden (D-220 till D-222). ChatGPT skrev ingen kod i repot. |
| Installationstestet (`deploy/dev/install-test/run.sh` i en privilegierad `debian:trixie` med Docker inuti) och `deploy/dev/install-test/restore-checks.sh` | Visade att den gamla återläsningen tog bort databasen innan kopian lästs in, och att den nya klarar en avklippt kopia, en kopia från en nyare version, en kopia appen inte kan starta på, ett avbrott och en bra kopia. Samma kontroller kördes sedan på labbets appmaskin. |
| `scripts/demo-check.mjs` (`pages` och nya `dialog`) | Varje sida i demon i båda temana vid 1360 och 390 pixlar, nu också planen, certifikaten och en maskinsida, och dialogen med väntande uppdateringar. |
| En separat Claude Opus 5.5 som granskare | Granskningen i punkt 62, utan att se resonemanget bakom koden: den körde enskilda testfiler mot en egen databas och bevisade sina fynd med provtester och en låtsad `docker`. Fem fynd, alla rättade (D-225). |
| `node scripts/lab.mjs gate c9-close` | Grinden: scenario B i labbet på `next`, kontrollerat utifrån, innan `next` fick gå in i `main`. |

## Session 10: den andra granskningen utifrån

Session 10 lade inte till något bibliotek och ingen ny funktion. Den prövade det som en andra granskning utifrån
hittade, rättade det som stämde och skrev ner resten som kända begränsningar.

| Verktyg eller program | Vad det användes till |
| --- | --- |
| ChatGPT (OpenAI), som ägaren använde | Den 28 november: en andra granskning av koden på `main` vid b7083fc, utan att köra den, mot sex löften som produkten ger. Den rapporterade sexton fel och fyra begränsningar; alla stämde. Felen rättades, vart och ett med ett test som fallerar på den gamla koden (D-226 till D-228), och begränsningarna skrevs ner i `docs/known-limitations.md` (D-229). ChatGPT skrev ingen kod i repot. |
| En låtsad `docker` i `restore-checks.sh` | Ett litet skript först i sökvägen som kör den riktiga `docker` och, i det ögonblick ett fall anger, gör det som händer där: motorn tar ett jobb precis innan appen stoppas, frågan om jobben misslyckas, en inläsning går långsamt, maskinen dör mitt i namnbytet, ett namnbyte tillbaka misslyckas. Visade att återläsningen i b7083fc föll i fyra av fallen. |
| `deploy/dev/update-check/run.sh` | `update.sh` i en `debian:trixie` med låtsade `docker`, `git` och `curl`: visade att den gamla rapporterade en uppdatering som lyckad fast appens egen kontroll fallerade. |
| `docker pause` på labbets appmaskin | Frös appens container i det ögonblick motorn tog ett jobb och tinade den när fönstret hade stängt, så att jobbets nästa steg kom efter fönstret, på riktigt. |
| `qm set --lock backup` på labbvärden | Låste labbets Linuxmaskin i Proxmox så att en ögonblicksbild av den vägras, på riktigt, för att visa att ett jobb då stannar utan att ändra något. |
| En separat Claude Opus 5.5 som granskare | Granskningen i punkt 67 av allt sessionen gjorde, mot de sex löftena, utan att se resonemanget bakom koden: den körde enskilda testfiler och bevisade sina fynd med provtester. Tre fynd, alla rättade med tester (D-230), och ett fjärde, mycket ovanligt, nedskrivet som begränsning. |
| `node scripts/lab.mjs gate c10-close` | Grinden: scenario B i labbet på `next`, kontrollerat utifrån, innan `next` fick gå in i `main`. |
