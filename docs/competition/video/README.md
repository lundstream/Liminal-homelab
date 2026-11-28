# Filmerna av scenario B

Två filmer från en och samma riktiga körning av scenario B (docs/first-real-test.md) i labbet, fredagen den 27
november 2026 klockan 07:40:16 till 07:46:31 svensk tid. Scenariot är byggt för att fallera: uppdateringen själv går
igenom (apt installerar alla 126), men hälsokontrollen som läggs till först fallerar så snart ett paket har
installerats, så att appen måste rulla tillbaka (docs/first-real-test.md, scenario B). I övrigt är inget arrangerat,
redigerat för att se bättre ut eller hämtat från en annan körning. Bilderna är vad webbläsaren visade; texten står i ett
band under bilden, så att inget i bilden täcks eller ändras.

Sedan filmerna spelades in har väggvyn och texterna på statussidan kortats (punkt 60, 28 november): filmerna visar dem som de såg ut den 27 november.

| Fil | Längd | Storlek | Vad |
| --- | --- | --- | --- |
| `scenario-b-kort.mp4` | 86,6 s | 3,1 MB | Hela körningen utan klipp, men med väntan uppsnabbad (från verklig hastighet upp till 16 gånger), en svensk bildtext per steg med klockslaget, och en klocka som visar när varje bild togs |
| `scenario-b-hela.mp4` | 188 s | 4,1 MB | Hela körningen bild för bild i dubbel hastighet, med samma bildtexter och klocka |

Båda: H.264 (High, yuv420p, `faststart`), 1360 × 984 bildpunkter, inget ljud. Prövat den 27 november: båda spelas i
Microsoft Edge, från början och till slutet utan fel (`node scripts/video/check-play.mjs <fil>`). I Windows Mediaspelare
och på en telefon är de inte prövade. Från arkivets mapp i PowerShell: `start docs\competition\video\scenario-b-kort.mp4`.

Filmerna visar appen som den såg ut vid incheckningen `14defaf`, före punkt 53: menyn hade då en rad med alla sidor,
och maskinerna låg under *Targets*, där de nu ligger under *Machines*; punkt 53 ändrade också ordval på flera sidor.
Stillbilderna i `docs/competition/screens/entry/` visar appen som den lämnas.

Bildtexterna rättades den 27 november efter granskningen i punkt 58 (D-219), och filmerna gjordes om från samma bilder:
den första sa "en uppdatering som går fel", men uppdateringen gick igenom och det var hälsokontrollen, byggd för att
fallera, som fallerade.

## Hur de gjordes

- **Körningen.** `node scripts/record-b.mjs .dev/recording/b8` på arbetsdatorn, grenen `next` vid incheckningen
  `14defaf` (appens kod är densamma som main `7fb5d11`; incheckningen lade bara till uppdraget, planen och skriptet).
  Skriptet förbereder labbet som släppgrinden gör (koden till lab-app med README:ns uppdatering, lab-linux tillbaka
  till sin ögonblicksbild `before-test`, uppdateringarna insamlade, inget tillbakahållet, markören i maskinen klockan
  07:40:13), och spelar sedan in **en enda** sida i headless Edge i nattema, 1360 × 900, en bild var 500:e
  millisekund oavsett vad som händer, medan det gör det ägaren skulle göra i samma sida. 737 bilder, ingen missad.
  Varje bild har sin tidpunkt i `index.json` bredvid bilderna. Förberedelsen syns inte i filmerna; den står i
  körningens logg och i `b-run-outside.txt`.
- **Kontrollerat utifrån** som grinden gör: `b-run-outside.txt` (uppgifterna i Proxmox, kärnan, libc och
  markörkontrollen inne i maskinen, de tillbakahållna versionerna i appen, brevet i labbets brevlåda). Resultat:
  **godkänt**. Jobbets hela logg: `b-run-job-log.txt`.
- **Bilderna** (115 MB JPEG) ligger kvar utanför git i `.dev/recording/b8/` på arbetsdatorn.
- **Filmerna** gjordes av `scripts/video/make-video.py` (Pillow 12.3.0 på arbetsdatorn) med planen
  `scripts/video/b8-plan.json`, och kodades av ffmpeg 7.1.5 från Debian 13, i en lokal avbild byggd på
  `debian:trixie` med Debians eget ffmpeg paket (`FROM debian:trixie`, `apt-get install ffmpeg`). Verktyg på
  arbetsdatorn, inte beroenden i appen. Skriptet väljer för varje ögonblick den senaste bild som togs vid eller före
  det, i ordning; det vägrar en plan med ett glapp, och planens delar följer varandra utan glapp, så hela
  inspelningen är med i båda filmerna (den korta använder 461 av de 737 bilderna eftersom den snabbar upp, den långa
  alla 737).
- Den korta filmen: `python scripts/video/make-video.py .dev/recording/b8 scripts/video/b8-plan.json scenario-b-kort.mp4`;
  den långa: samma med `--speed 2 --fps 8`.
- Webbläsarens konsol hade ett enda fel under inspelningen, från Proxmox eget gränssnitt (ExtJS: "Permissions policy
  violation: unload is not allowed"), inte från appen.

## Vad varje bildtext påstår, och beviset

Tiderna är svensk tid (CET). "Loggen" är `b-run-job-log.txt`, "utifrån" är `b-run-outside.txt`.

| Från | Bildtext | Beviset |
| --- | --- | --- |
| 07:40:16 | Scenario B på riktigt i labbet: en hälsokontroll som fallerar efter uppdateringen. *27 november 2026, Proxmox VE 9.2 och Debian 13 med 126 väntande uppdateringar. En enda inspelning, bara uppsnabbad.* | Proxmox UI visar "Virtual Environment 9.2.26"; förkontrollen visar Debian 13 (trixie); torrkörningens plan "126 update(s)"; en sida, en bild var 500:e ms, planen utan glapp (`make-video.py` vägrar annars) |
| 07:40:19 | En hälsokontroll läggs till som fallerar så snart ett paket har installerats. *Den läser bara: är paketdatabasen äldre än en markör som skapades i maskinen strax före?* | Dialogen i bild: kontrollen `test /var/lib/dpkg/status -ot /var/tmp/before-patch`, väntad slutkod 0. Markören skapades 07:40:13 (`markerMadeAt` i `index.json`, körningens logg: "its check prints 0") |
| 07:40:28 | Förkontrollen läser bara och ändrar ingenting: redo att patcha | Dialogen i bild: "Reads only: nothing is installed, started, snapshotted or changed", "Ready for a patch job" |
| 07:40:33 | Torrkörningen gör jobbets egna kontroller och visar planen. *Planen: 126 uppdateringar, ögonblicksbild först, hälsokontroll efteråt.* | Jobbsidan i bild: "Dry run finished: nothing was changed", planen "126 update(s)", "Safety net: Proxmox snapshot", "Health check: ... command check" |
| 07:40:45 | Patcha nu: först tar appen en ögonblicksbild i Proxmox | Loggen: steg 2 Safety net klart 07:40:56, "Proxmox snapshot liminal_89393596393b of VM 9002 on pve-p1, taken 07:40:56"; utifrån: `qmsnapshot by liminal@pve: OK` |
| 07:40:57 | De 126 uppdateringarna installeras med apt | Loggen: "125 upgraded, 1 newly installed", apt-get dist-upgrade; steg 3 klart 07:42:19 (1 min 22 s) |
| 07:42:19 | Uppdateringarna kräver omstart: maskinen startas om | Loggen: "The updates require a reboot", "Back after 33 s" |
| 07:42:52 | Hälsokontrollen misslyckas: appen väntar en minut och försöker igen. *Tre försök i allt, eftersom tjänster kan behöva en stund efter en uppdatering.* | Loggen: "FAILED: Command test ...: exit 1, expected 0" 07:42:52, 07:43:57 och 07:45:02, "checking again in a minute"; steg 5 "failed, attempt 3" |
| 07:45:02 | Appen rullar tillbaka till ögonblicksbilden och kontrollerar igen. *Proxmox återställer och startar maskinen; kontrollen efteråt går igenom.* | Loggen: "Rolling back qemu 9002 to snapshot liminal_89393596393b", "Starting the guest", "ok: Command ...: exit 0, expected 0" 07:45:14; utifrån: `qmrollback` och `qmstart by liminal@pve: OK` |
| 07:45:20 | Klart: tillbaka i sitt tidigare läge och frisk igen. *Versionerna som provades hålls tillbaka och provas inte igen av sig själva.* | Jobbsidan: "Rolled back: lab-linux is back in its earlier state and healthy", "The versions it tried are held back"; utifrån: kärnan 6.12.41, libc6 2.41-12, 125 uppgraderingsbara, markörkontrollen 0, "126 pending, 126 held back" |
| 07:45:25 | Statussidan säger varför, med en länk till jobbet | Statussidan i bild: "Rolled back by Patch: lab-linux after the health check failed ... healthy again", "Open the job" |
| 07:45:32 | Väggvyn visar samma sak i stor stil | Väggvyn i bild med samma rad för lab-linux |
| 07:46:03 | Brevet om återställningen har kommit till labbets brevlåda | Labbets brevlåda (mailpit på lab-app) i bild: "[Liminal] lab-linux: update rolled back", 07:46; utifrån: brevet med tiden 06:46:02 UTC |
| 07:46:17 | Proxmox: ögonblicksbild, återställning och start av appens liminal@pve. *Uppgiftslistan för lab-linux, sedd av labbets läsbehörighet.* | Proxmox uppgiftslista i bild, inloggad som `lab-viewer@pve` (rollen PVEAuditor): Snapshot 07:40:54, Rollback 07:45:02 och Start 07:45:04 av liminal@pve, alla OK |

Efter inspelningen gjordes scenariots "Afterwards" som grinden gör det: kontrollen och markören togs bort och de
tillbakahållna versionerna erbjöds igen; sedan rullades lab-linux tillbaka till `before-test` och samlades in igen
(126 väntande, inga tillbakahållna).
