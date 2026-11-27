# Skärmbilder från det första riktiga testet

**Det här är riktiga körningar.** Bilderna togs 25 och 26 november 2026 på labbvärden som
ägaren lånade ut för testet: en bärbar ThinkPad P1 Gen 3 med Proxmox VE 9.2.26
(`pve-p1`), med tre virtuella maskiner som byggdes för testet (`docs/lab.md`). Appen körde i
en egen virtuell maskin på samma värd (`lab-app`, installerad med `deploy/install.sh` från
grenen `item-16`) och använde bara det guiden ger den: en Proxmox-token med rollen
LiminalPatch, användaren `liminal` med en egen nyckel på Linux, Administrator med en egen
nyckel på Windows. Varje klick gjordes i en riktig webbläsare (headless Edge) av Claude, så
som ägaren skulle göra det, efter `docs/first-real-test.md`. Ingenting här är demodata;
den enda fejkade delen är e-posten, som gick till en e-postfångare inne i labbet i stället
för till en riktig brevlåda.

Bredvid varje bild av ett jobb ligger jobbets logg som text (`.txt`, samma text som
"Copy log as text" ger, med hemligheter borttagna). Filer som slutar på `-checked-...txt`
eller `-vm-after.txt` är kontroller utifrån: kommandon som Claude körde som root på värden
eller som labbadministratör i maskinen.

Bilderna visar användarnamnet `owner`, labbets adresser på ägarens nätverk (192.168.1.12,
.189, .219, .220) och fingeravtryck av certifikat och värdnycklar. Inga lösenord, tokens eller
privata nycklar syns.

## Uppsättningen

| Fil | Vad den visar |
| --- | --- |
| `00-first-sign-in-overview.png` | Översikten direkt efter första inloggningen på den nyinstallerade appen. |
| `proxmox-0-add-target.png` | Formuläret för Proxmox-noden med token som inloggning. |
| `proxmox-1-confirm-identity.png` | Appen visar nodens TLS-fingeravtryck; det jämfördes med nodens `pve-ssl.pem` innan det godkändes. |
| `proxmox-2-connected.png`, `.txt` | Det första riktiga anropet till Proxmox: ansluten, tokenens rättigheter räcker. |
| `proxmox-3-test-after-fix.png`, `.txt` | Samma test efter rättningarna D-153 och D-154: gästerna hittas direkt, varningen säger rätt sak. |
| `01-overview-node-and-guests.png` | Översikten med noden och gästerna, och `lab-linux` under sin maskin. |
| `lab-linux-1-install-the-key.png` | Dialogen med den publika nyckel som appen gjorde för `lab-linux`. |
| `lab-linux-2-connected.png`, `.txt` | Anslutningstestet mot Debian-maskinen: SSH, apt, sudo, systemd. |

## Scenario A: en Linux-maskin patchas

| Fil | Vad den visar |
| --- | --- |
| `A-4-preflight.png`, `.txt` | Förkontrollen: redo för ett patchjobb (efter rättningen D-156). |
| `A-5-dry-run-plan.png`, `.txt` | Torrkörningens plan med 126 uppdateringar (efter rättningen D-158). |
| `A-6-patch-running.png`, `.txt` | Jobbsidan medan uppdateringarna installeras. |
| `A-6-proxmox-snapshots.png` | Proxmox egen vy: appens ögonblicksbild `liminal_…` bredvid `before-test`, och uppgiften i listan gjord av `liminal@pve`. |
| `A-6-patch-finished.png`, `.txt` | Det färdiga jobbet: "Installed 126 updates, rebooted; healthy". |
| `A-6-vm-after.txt` | I maskinen efteråt: inget att uppgradera, den nya kärnan kör. |

## Scenario B: hälsokontrollen fallerar med flit och appen rullar tillbaka

| Fil | Vad den visar |
| --- | --- |
| `B-0-collect-now.png`, `.txt` | Efter återställningen för hand: "Collect now" från översikten visar uppdateringarna igen (efter rättningen D-159). |
| `B-1-check-added.png` | Guidens kontroll som bara läser och slutar fungera så fort ett paket installerats. |
| `B-2-preflight.png`, `B-2-dry-run-plan.png` | Förkontroll och plan, nu med "command check". |
| `B-3-rollback-finished.png`, `.txt` | Det färdiga jobbet: vad som gick fel, vad appen gjorde, kontrollen efteråt. |
| `B-frames/frame-0001.jpg` till `frame-0119.jpg` | Den levande jobbsidan var 2:a sekund under hela B-jobbet (cirka 4 minuter), för ett kort filmklipp. |
| `B-4-checked-from-outside.txt` | Kontrollen utifrån: Proxmox uppgifter av `liminal@pve`, den gamla kärnan och libc tillbaka i maskinen. |
| `B-5-rollback-mail.png`, `.txt` | Mejlet om återställningen, i labbets e-postfångare. |
| `B-6-proxmox-tasks.png` | Proxmox uppgiftslista för maskinen med återställningen och starten gjorda av `liminal@pve`. |
| `B-7-overview-held-back.png`, `.txt` | Uppdateringarna väntar igen och är spärrade ("held back"). |
| `B-8-dry-run-after-rollback.png`, `.txt` | En torrkörning efteråt: de spärrade versionerna installeras inte. |

## Scenario D: ett schemalagt skript med en hemlig parameter

| Fil | Vad den visar |
| --- | --- |
| `D-1-new-script.png` | Skriptet i biblioteket med parametrarna, den hemliga markerad. |
| `D-2-schedule-form.png` | Schemat med maskinlistan och nästa körning; hemligheten syns som punkter. |
| `D-2-dry-run-plan.png`, `.txt` | Torrkörningens plan: `API_TOKEN = (secret, hidden)`. |
| `D-3-v1-job.png`, `.txt` | Den schemalagda körningen på minuten: "token: [secret]". |
| `D-3-checked-on-the-vm.txt` | I maskinen: hemligheten finns inte i journalen eller i någon fil (efter rättningen D-163). |
| `D-4-v2-dry-run.png`, `.txt` | Den nya versionens torrkörning. |
| `D-4-v2-rollback.png`, `.txt` | Version 2 avslutar med kod 3 och rullas tillbaka med en riktig ögonblicksbild. |
| `D-4-rollback-mail.png`, `.txt` | Mejlet om återställningen. |
| `D-4-checked-on-the-vm.txt` | I maskinen: filen som version 2 skrev finns inte kvar, hemligheten finns ingenstans. |

## Scenario C: Windows Server 2025

| Fil | Vad den visar |
| --- | --- |
| `C-0-windows-setup.png` | Skärmen på `lab-win` efter den obevakade installationen (tagen utifrån). |
| `C-1-openssh.txt` | Guidens steg 1 i maskinen och brandväggsregeln efter rättningen D-161. |
| `C-2-lab-win-install-the-key.png` | Dialogen med nyckeln för Windows-målet. |
| `C-2-lab-win-changed-identity.png` | Efter en återställning till en bild från före steg 1: appen stoppar på en ändrad värdnyckel och visar både den förväntade och den nya (D-168). |
| `C-2-lab-win-connected.png`, `.txt` | Den första riktiga anslutningen till Windows: PowerShell 5.1, Administrator, Windows Update. |
| `C-3-helper-job.png`, `.txt` | Hjälparen installerad och kontrollerad (efter rättningen D-166). |
| `C-3-helper-update-1.1.3.txt` | Uppdateringen av hjälparen som misslyckades: filerna hade tomma behörighetslistor (D-176). |
| `C-3-helper-update-repro.png`, `.txt` | Samma uppdatering efter rättningen: hjälparen 1.1.3 installerad. |
| `C-4-preflight.png`, `.txt` | Förkontrollen på Windows: hjälparen, dess uppgift, Windows Update, winget. |
| `C-4-dry-run-plan.png`, `.txt` | Planen i andra körningen: fem KB-nummer, KB890830 spärrad efter den första. |
| `C-5-apply-running.png`, `.txt` | Andra körningen: jobbsidan medan hjälparen installerar. |
| `C-5-patch-finished.png`, `.txt` | Andra körningen: "Installed 5 updates, rebooted; healthy", tillbaka efter 212 sekunder. |
| `C-5-windows-update-after.txt` | I maskinen efteråt: byggnummer 26100.33822 och Windows Updates historik med de fem uppdateringarna. |
| `C-5-run1-apply-running.png`, `.txt` | Första körningen: jobbsidan medan hjälparen installerar (efter rättningen D-169). |
| `C-5-run1-patch-finished.png`, `.txt` | Första körningen: Windows eget verktyg mot skadlig kod hängde sig och stoppades för hand (D-172), uppdateringen misslyckades och appen rullade tillbaka hela Windows-maskinen. Den första riktiga återställningen av Windows. Kontrollen efteråt larmade felaktigt om fem fördröjda tjänster (rättat i D-173). |
| `C-5-run1-checked-from-outside.txt` | Kontrollen utifrån efter återställningen: Proxmox uppgifter av `liminal@pve`, samma byggnummer och den äldre Defender-versionen tillbaka, de fem tjänsterna igång tre minuter senare. |

Skärmen under omstarten fångades utifrån var sjätte sekund, men bara under de första 72
sekunderna, då skärmen var svart. De bilderna är borttagna; omstarten syns i jobbets logg
("Back after 212 s").

## Scenario E: programinstallation på Windows med zip och winget

| Fil | Vad den visar |
| --- | --- |
| `E-0-software-page.png` | Sidan Software efter att modulen slagits på. |
| `E-2-add-zip-package.png` | Formuläret för ett zip-paket med den uppladdade filens SHA-256, samma som arbetsstationen räknade fram. |
| `E-2-zip-schedule.png`, `E-2-zip-dry-run.png`, `.txt` | Schemat och torrkörningens plan: filen, storleken, kontrollsumman, kommandot, "does not exist". |
| `E-3-zip-install.png`, `.txt` | Installationen som SYSTEM genom hjälparen: kopierad med SFTP, kontrollsumman kontrollerad, uppackad, körd. |
| `E-3-zip-checked-on-the-vm.txt` | I maskinen: filen som installationen skrev, och hjälparens mappar tomma. |
| `E-3-zip-again.png`, `.txt` | Andra körningen: redan installerat, inget att göra, ingen ögonblicksbild. |
| `E-3-zip-remove-schedule.png`, `E-3-zip-remove-dry-run.png`, `.txt`, `E-3-zip-removed.png`, `.txt` | Borttagningen, först som torrkörning, sedan på riktigt. |
| `E-3-zip-removed-checked-on-the-vm.txt` | I maskinen: mappen borta. |
| `E-4-add-winget-package.png`, `E-4-winget-schedule.png`, `E-4-winget-dry-run.png`, `.txt` | Ett winget-paket (7-Zip) och planen med det exakta kommandot. |
| `E-4-run1-winget-rolled-back.png`, `.txt` | Första försöket: winget kunde inte starta som SYSTEM (D-175), och installationen rullades tillbaka med en riktig ögonblicksbild. |
| `E-4-winget-install.png`, `.txt` | Efter rättningen: winget installerar 7-Zip som SYSTEM. |
| `E-4-winget-checked-on-the-vm.txt` | I maskinen: `7z.exe` finns och 7-Zip 26.06 står bland de installerade programmen. |
| `E-4-winget-again.png`, `.txt` | Andra körningen: inget att göra. |
| `E-4-winget-remove-schedule.png`, `E-4-winget-remove-dry-run.png`, `.txt`, `E-4-winget-removed.png`, `.txt`, `E-4-winget-removed-checked-on-the-vm.txt` | Borttagningen och kontrollen i maskinen. |

## Till sist: scenario A en gång till, med den färdiga koden (punkt 28)

Efter alla rättningar kördes scenario A en sista gång på `lab-linux`, från samma
ögonblicksbild `before-test` som första gången, med den kod som grenen slutade på. Innan dess
hade de 126 versionerna som scenario B höll tillbaka släppts med knappen "Offer all 126
again". För just den här körningen sattes tiden som appen behåller sin ögonblicksbild till en
timme, så att appens egen borttagning av den hann köras på riktigt innan sessionen tog slut
(D-177).

| Fil | Vad den visar |
| --- | --- |
| `final-a-preflight.png`, `.txt` | Förkontrollen: allt grönt, kontrollerad 26 november 02.30. |
| `final-a-dry.png`, `.txt` | Torrkörningen: planen med 126 uppdateringar. |
| `final-a-patch.png`, `.txt` | Patchjobbet: "Installed 126 updates, rebooted; healthy", tillbaka efter 33 sekunder, "7 enabled services that ran before still run" (baslinjen efter D-165), ögonblicksbilden "kept for 1 hours" (nu "1 hour"). |
| `final-a-checked-from-outside.txt` | Kontrollen i maskinen efteråt: kärna 6.12.118, Debian 13.8, inga paket kvar att uppgradera, inga trasiga tjänster. |
| (ingen bild) | Klockan 03.32 tog appen själv bort ögonblicksbilden från körningen, genom sin egen token, när timmen hade gått. Proxmox uppgift `qmdelsnapshot` av `liminal@pve!patch` slutade OK; det står i `docs/verification-log.md`. |
| `final-c-reset-test.png`, `.txt` | `lab-win` återställd till sin `before-test` och testad med den färdiga koden: ansluten, samma värdnyckel, hjälparen ännu inte installerad, som guiden förväntar sig inför steg 3. |

## Fortsättning 5: släppgrinden och löftena från webbplatsen (26 november och framåt)

Innan något slås ihop med `main` körs scenario B på nytt från `before-test` med den gren som ska in, och resultatet kontrolleras utifrån (släppgrinden i `docs/brief-continuation-5.md`). Bilderna togs av `node scripts/lab.mjs gate <namn>`.

| Fil | Vad den visar |
| --- | --- |
| `gate-item-16-0-check.png` | Grinden för `item-16`: hälsokontrollen från scenario B tillagd på `lab-linux`. |
| `gate-item-16-1-preflight.png`, `.txt` | Förkontrollen: redo. |
| `gate-item-16-2-dry-run.png`, `.txt` | Torrkörningen med 126 uppdateringar. |
| `gate-item-16-3-rolled-back.png`, `.txt` | Jobbet: "Rolled back after a failed health check; healthy again". |
| `gate-item-16.txt` | Kontrollen utifrån: Proxmox uppgifter `qmsnapshot`, `qmrollback` och `qmstart` av `liminal@pve` med OK, den gamla kärnan 6.12.41 och libc6 2.41-12 tillbaka, 125 paket att uppgradera, markörkontrollen godkänd, 126 versioner hållna i appen. Grinden godkändes och `item-16` slogs ihop med `main` (d13a733). |

### Punkt 29: löftena från webbplatsen på riktiga maskiner

Planeraren, en kontrollerad backup som skyddsnät, Docker, en LXC-container och två frågor som
förra rapporten lämnade öppna. Tre nya gäster i labbet för detta: `lab-nosnap` (en disk som inte
kan ta ögonblicksbilder), `lab-docker` (en Docker-värd) och `lab-lxc` (en container).

| Fil | Vad den visar |
| --- | --- |
| `P1-1-ring-automatic.png` | Formuläret för en ny ring, "Lab nightly": automatisk, ingen fördröjning, fönster varje dag 07.53 i en timme. |
| `P1-2-membership.png` | `lab-linux` läggs i ringen: status "due", nästa fönster om sex minuter. |
| `P1-3-overview-due.png`, `.txt` | Översikten före fönstret: "1 due, next window 07:53". Den visar också `pve-p1` som onåbar, ett fel som rättades (D-179). |
| `P1-4-planner-job.png`, `.txt` | Jobbet som planeraren själv skapade 07.53 (utlösare `policy`): "Installed 126 updates, rebooted; healthy". |
| `P1-5-overview-after.png`, `.txt` | Översikten efteråt: senaste patchjobbet lyckades. |
| `P1-6-ring-approve.png` | Samma ring i godkännandeläge. |
| `P1-7-overview-approval.png`, `.txt` | Översikten: "1 job waiting for your approval: lab-linux". |
| `P1-8-approval-job-before.png` | Jobbet som väntar på godkännande, med knapparna. |
| `P1-9-approved-job.png`, `.txt` | Efter godkännandet: "Installed 126 updates, rebooted; healthy". |
| `P1-10-ring-short-window.png` | Ringen "Lab windows" med ett fönster på en kvart för `lab-win`. |
| `P1-11-windows-past-window.png`, `.txt` | Windowsjobbet som planeraren startade inom fönstret och som blev klart 21 minuter efter att fönstret stängts (D-190). |
| `P1-12-ring-deadline.png` | Inför provet med en deadline som passerat: ringen "Lab nightly" automatisk, ingen fördröjning, deadline en dag, fönster varje dag 22.20 i en timme. `lab-linux` tillbaka vid `before-test`; dess 126 uppdateringar sågs första gången 25 november 22.10, så deadline passerar 26 november 22.10, före fönstret. |
| `P1-13-overview-before-deadline.png`, `.txt` | Översikten före deadline: "1 due, next window Nov 26, 2026, 10:20 PM". |
| `P1-14-overview-after-removal.png`, `.txt` | Översikten efter att de extra gästerna tagits bort. Här syntes "state failed" bredvid `pve-p1`, ett gammalt fel som satt kvar efter rättningen D-179; rättat. |
| `P1-15-overrun-helper.png`, `.txt` | Fönstret som stänger innan jobbet är klart, en gång till efter rättningen D-190: `lab-win` tillbaka vid `before-test`, hjälparen installerad igen på några sekunder. |
| `P1-16-overrun-ring.png` | Ringen "Lab windows": automatisk, ett fönster på femton minuter som öppnar om fem minuter. |
| `P1-18-overrun-finished.png`, `.txt` | Planerarens jobb startade 10.59 i fönstret 10.58 till 11.13 och blev klart 11.32: "Installed 5 updates, rebooted; healthy; finished 20 min after its maintenance window closed". Loggen säger att fönstret stängde och att jobbet kördes klart i stället för att avbrytas mitt i (D-190). |
| `P1-19-bootstrap-after-review.png`, `.txt` | Efter granskningens rättning av hur PowerShell tar emot sitt skript (D-194): hjälparen installerad igen på `lab-win` med den nya koden. |
| `P1-20-inventory-only.png` | Efter rättningen: `pve-p1` står som "inventory only" i stället för "state failed", och de borttagna gästerna 9004 till 9006 som "Vanished". |
| `P1-21-overview-past-deadline.png`, `.txt` | Översikten 21 sekunder efter deadline, 22.10.36: "1 target or container past the patch deadline", `lab-linux`. |
| `P1-22-deadline-mail.png`, `.txt` | Mejlet 22.10.47: "lab-linux: patch deadline missed", med de 126 uppdateringarna, ringen och när nästa fönster öppnar. |
| `P1-23-deadline-planner-job.png`, `.txt` | Fönstret 22.20: planeraren gjorde jobbet själv 22.20.17, och 22.22.15 stod det "Installed 126 updates, rebooted; healthy". |
| `P1-24-overview-after-deadline-job.png`, `.txt` | Översikten efteråt: "1 up to date", och raden om deadline är borta. |
| `P1-deadline-before.txt`, `P1-deadline-after.txt` | `lab-linux` kontrollerad utifrån före och efter: kärna 6.12.41 och Debian 13.0 med 125 paket att uppgradera, sedan kärna 6.12.118 och Debian 13.8 med inga. Tiden vid "booted" är maskinens lokala tid. |
| `P2-0-backup-storage-setting.png` | Inställningen för backuplagring, `lab-backup`. |
| `lab-nosnap-1-install-the-key.png`, `lab-nosnap-2-connected.png`, `.txt` | `lab-nosnap` läggs till som mål. |
| `P2-1-preflight.png`, `.txt` | Förkontrollen: ögonblicksbild går inte, en kontrollerad backup blir skyddsnätet. |
| `P2-before.txt`, `P2-0-check.png`, `P2-2-dry-run.png`, `.txt` | Förberedelsen inför första körningen: identitetsfil, markör, kontroll och torrkörning. |
| `P2-3-job.png`, `.txt` | Första körningen: backupen togs och hittades, men Proxmox vägrade återställningen ("403 Permission check failed ... SDN.Use") och maskinen blev stående avstängd (D-180, D-181). |
| `P2-4-node-test-without-sdn-use.png`, `.txt` | Efter rättningen, med den gamla rollen: anslutningstestet säger att SDN.Use saknas. |
| `P2-5-preflight-without-sdn-use.png`, `.txt` | Förkontrollen säger samma sak och visar raden som rättar det. |
| `P2-6-job-stops-without-sdn-use.png`, `.txt` | Ett patchjobb stannar i förkontrollen innan något ändras. |
| `P2-7-node-test-with-sdn-use.png` | Efter guidens rad på värden: ansluten igen. |
| `P2b-*.png`, `.txt` | Samma prov igen från ett rent läge: "Rolled back after a failed health check; healthy again"; `P2b-checked-from-outside.txt` visar Proxmox uppgifter `vzdump`, `qmstop`, `qmrestore`, `qmstart` av `liminal@pve` och att den återställda maskinen är den gamla. |
| `lab-docker-0-add-target.png`, `lab-docker-1-connected.png`, `.txt` | Docker-värden läggs till. |
| `P3-web-before.txt`, `P3-1-web-dry-run.png`, `P3-2-web-update.png`, `.txt`, `P3-web-after.txt` | En bra uppdatering av containern `web`: nginx 1.27.5 till 1.31.10 med samma inställningar, svarar 200. |
| `P3-shop-before.txt`, `P3-3-shop-dry-run.png`, `P3-4-shop-broken-update.png`, `.txt`, `P3-shop-after.txt` | En trasig uppdatering av compose-tjänsten `shop-app-1`: den förra avbilden och inställningarna tillbaka, versionen hållen. |
| `lab-lxc-1-install-the-key.png`, `lab-lxc-2-connected.png`, `.txt` | LXC-containern läggs till. |
| `P4-*.png`, `.txt` | LXC: en riktig ögonblicksbild och återställning (`vzsnapshot`, `vzrollback`, `vzstart` av `liminal@pve`), och `P4-2-lxc-patched` en lyckad patch av containern. |
| `P4-5-deletion-failed-overview.png`, `.txt`, `P4-6-deletion-failed-job.png`, `.txt` | En ögonblicksbild som appen inte kan ta bort: root låste containern (`pct set 9006 --lock backup`, samma lås som en pågående backup har) efter ett lyckat jobb, och när tiden gick ut vägrade Proxmox. Domen på översikten säger "1 safety-net snapshot could not be deleted" med en länk till jobbet, och jobbsidan säger varför och hur man tar bort den för hand (D-183). Raden slutade med "Task log (last lines):." och rättades. |
| `P4-7-deletion-failed-overview-fixed.png`, `.txt` | Samma rad efter rättningen: en hel mening. |
| `P4-8-deletion-done-overview.png`, `.txt` | Efter att root tagit bort låset: nästa städning tog bort ögonblicksbilden och raden försvann från domen. |
| `P5-helper-*.png`, `.txt` | Hjälparinstallationen på Windows: först felet som återkom (två av tre installationer tog 120 sekunder och avbröts), sedan spårningen och till sist fem lyckade installationer i rad efter rättningen (D-184). |

### Punkt 30: licensen

| Fil | Vad den visar |
| --- | --- |
| `I30-signin-light.png`, `I30-signin-dark.png` | Inloggningssidan i morgon- och nattemat med licensraden: copyright PostLiminal Systems, GNU Affero General Public License version 3 och en länk till källkoden (AGPL avsnitt 13). |

### Punkt 31: produktens utseende

Från punkt 31 tas varje bild i båda temana: morgon (`-light`) och natt (`-dark`). Allt är
labbets riktiga data från grenen `next`.

| Fil | Vad den visar |
| --- | --- |
| `I31-overview-light.png`, `I31-overview-dark.png` | Översikten med labbets riktiga maskiner: domen överst med det som behöver ägaren, aktivitetsremsan fylld av två dygns jobb, sårbarhetsbevakningens kort och inventeringen av `pve-p1` med alla gäster. |
| `I31-job-succeeded-*.png` | Ett lyckat jobb: planerarens första egna jobb på `lab-linux`, 126 uppdateringar och omstart, friskt. |
| `I31-job-rolled-back-*.png` | Ett återställt jobb: `lab-nosnap`, hälsokontrollen fallerade med flit och maskinen återställdes från backupen. |
| `I31-job-rolled-back-container-*.png` | Den trasiga uppdateringen av compose-tjänsten `shop-app-1`: förra avbilden och inställningarna tillbaka. |
| `I31-schedules-*.png` | Schemasidan med scenarierna D och E från förra sessionen. |
| `I31-findings-*.png` | Fyndsidan: sårbarheter som skannern hittade i avbilden för `web` på `lab-docker`, och säkerhetsuppdateringar som väntar på `lab-win` och `lab-nosnap`. |

### Punkt 32: sårbarhetsbevakningen

| Fil | Vad den visar |
| --- | --- |
| `P32-0-modules-before-switching-on.png` | Settings, Modules innan modulen slås på: kortet visar de två adresserna på internet (NVD och CISA) och vad som hämtas från var och en. |
| `P32-1-sources-not-confirmed.png` | Modulens sida innan ägaren har bekräftat adresserna: ingenting hämtas, sidan säger varför. |
| `P32-2-vulnerabilities-light.png`, `P32-2-vulnerabilities-dark.png` | Sidan med alla tolv veckor hämtade från NVD: nya CVE per vecka efter allvarlighet (staplarna läses nerifrån och upp i förklaringens ordning, och samma siffror finns som tabell), de som CISA lagt till i sin katalog över utnyttjade sårbarheter, och de fyra CVE:erna på labbets maskiner med NVD:s bedömning, datum, en mening om vad det är, var de finns och vad som rättar dem. Sidan säger vad den täcker och inte täcker. |
| `P32-3-modules-light.png`, `P32-3-modules-dark.png` | Settings, Modules med modulen avslagen igen i slutet av sessionen: kortet visar adresserna på internet och vad som hämtas innan den slås på. |
| `P32-4-sources-not-confirmed-light.png`, `-dark.png` | Modulens sida efter *Stop using it* på båda adresserna: inget hämtas, sidan visar det som redan hämtats. |

### Punkt 33: rapporter skrivna av en språkmodell

| Fil | Vad den visar |
| --- | --- |
| `P33-1-language-model.png` | Settings, Language model: appens enda språkmodell, `qwen2.5:14b` på ägarens egen Ollama, provad med *Test the model* (svar på 6,2 sekunder). Adressen 172.18.0.1 är labbappens väg till en SSH-tunnel som arbetsstationen själv öppnade, eftersom arbetsstationens brandvägg inte släpper in labbet. |
| `P33-2-report.png`, `.txt` | Den första rapporten som den riktiga modellen skrev i labbet: **kastad** av kontrollen i koden efter ett nytt försök, eftersom en mening nämnde maskiner utan att hänvisa till ett faktum. Regeln höll. |
| `P33-3-report.png`, `.txt` | Rapporten efter rättningarna: behållen vid första försöket. Varje stycke hänvisar till fakta från appen ([F1] och så vidare, länkar till jobben), och sidan säger att texten är skriven av en språkmodell och vilken. |
| `P33-4-scheduled-report.txt`, `P33-5-scheduled-report-mail.png`, `.txt` | Den första schemalagda rapporten: skriven 10.08 efter klockslaget 10.00, behållen efter en rättning och mejlad genom appens vanliga e-postväg till labbets e-postfångare. Här hittades ett fel: rapporten sa att ingen av de fyra öppna CVE:erna var allvarlig, medan sårbarhetsbevakningen kallade en av dem kritisk enligt NVD. Rapporten använde skannerns egen bedömning; det rättades (D-191). |
| `P33-6-report-after-fix.txt` | En rapport skriven efter rättningen (D-191): "CVE-2026-4738, a critical vulnerability in OSGeo gdal, is unpatched on web on lab-docker [F26]", samma bedömning som på sårbarhetssidan, behållen vid första försöket. |
| `P33-7-language-model-light.png`, `-dark.png` | Settings, Language model i båda temana. |
| `P33-8-report-kept-light.png`, `-dark.png` | Samma rapport på sidan, med sammanfattningen utan listor av hänvisningar och varje stycke med sina fakta under sig. |
| `P33-9-report-dropped-light.png`, `-dark.png` | Den första rapporten i labbet, kastad: sidan säger varför och visar bara appens egna fakta, ingen text från modellen. |

### Punkt 34: avslutningen

| Fil | Vad den visar |
| --- | --- |
| `P34-1-inventory-after-remove.png` | `lab-linux` och `lab-win` utan ring, och de tre gästerna som togs bort i punkt 29 borttagna ur inventeringen med knappen *Remove*. |
| `gate-next-0-check.png` | Grinden för `next` innan den slogs ihop med `main`: hälsokontrollen från scenario B tillagd på `lab-linux`. |
| `gate-next-1-preflight.png`, `.txt` | Förkontrollen: redo. |
| `gate-next-2-dry-run.png`, `.txt` | Torrkörningen med 126 uppdateringar: "preflight passed; the plan is ready". |
| `gate-next-3-rolled-back.png`, `.txt` | Jobbet 22.38 till 22.43: "Rolled back after a failed health check; healthy again". |
| `gate-next.txt` | Kontrollen utifrån: Proxmox uppgifter `qmsnapshot`, `qmrollback` och `qmstart` av `liminal@pve` med OK, den gamla kärnan 6.12.41 och libc6 2.41-12 tillbaka, 125 paket att uppgradera, markörens kontroll 0, och i appen alla 126 versioner hållna. "GATE PASSED". |

## Fortsättning 6: tokens, webbplatsens bilder, statussidan och resten (26 och 27 november)

### Punkt 35: tokenräkningen

| Fil | Vad den visar |
| --- | --- |
| `T35-1-test-the-model.png` | Settings, Language model: *Test the model* mot ägarens Ollama genom labbets relä. |
| `T35-2-report.png`, `.txt` | En rapport på riktigt, två försök, kastad av regeln i koden; anropen räknades ändå. |
| `T35-3-tokens-used-dark.png`, `-light.png` | *Tokens used*: tre anrop med de tal Ollama själv rapporterade, på eget nätverk. |

### Punkt 36: bilderna som webbplatsen och bidraget saknade

Alla i nattemat i ett 1360 pixlar brett fönster, med riktiga data från labbet. Varje bild har en textfil med samma namn som säger vad den visar och när.

| Fil | Vad den visar |
| --- | --- |
| `W-1-identity-first-connection.png` | Identitetsdialogen när en maskin ansluts första gången (`lab-app`, appens egen VM): värdnyckelns fingeravtryck att jämföra; jämfört inifrån maskinen, inte betrodd, målet borttaget igen. Nu `identity.png` på webbplatsen. |
| `W-2-preflight-all-passed.png` | Förkontrollen av `lab-linux` med varje rad godkänd. Nu `preflight.png` på webbplatsen. |
| `W-3-overview-calm.png` | Översikten i lugnt läge: "Everything is on plan." efter en riktig patchning av `lab-linux`. |
| `W-4-job-finished-rollback.png` | Jobbsidan för en färdig återställning: grindens scenario B den 26 november. |
| `W-5-planner-ring-window.png` | Planeraren på sidan Rings: två ringar med medlemmar och underhållsfönster. |
| `T36-patch-lab-linux.png`, `.txt` | Patchningen av `lab-linux` som gav det lugna läget: 126 uppdateringar, omstart, frisk. |

### Punkt 37: statussidan och väggvyn

Nattema, 1360 pixlar, riktiga händelser på labbet natten mot 27 november. Textfilerna säger vad som hände.

| Fil | Vad den visar |
| --- | --- |
| `S37-0-status-calm.png`, `S37-0-wall-calm.png` | Statussidan och väggvyn när allt är friskt. |
| `S37-2-being-patched-status.png`, `-wall.png` | `lab-linux` medan ett riktigt patchjobb kör. |
| `S37-3-stopped-and-patching-status.png`, `-wall.png` | `lab-win` avstängd i Proxmox och `lab-linux` som patchas, samtidigt. |
| `S37-4-rollback-job.png`, `.txt` | Jobbet med en kontroll som aldrig kunde bli godkänd: återställt, men fortfarande inte friskt. |
| `S37-5-check-failing-and-stopped-status.png`, `-wall.png` | Statussidan säger att maskinen svarar men att en namngiven hälsokontroll fortfarande fallerar efter återställningen. |
| `S37-6-marker-check.png` | Scenario B:s kontroll, nu rätt. |
| `S37-7-rollback-healthy-job.png`, `.txt` | Scenario B: återställt efter den misslyckade kontrollen, friskt igen. |
| `S37-8-rolled-back-healthy-status.png`, `-wall.png` | Statussidan och väggvyn: kontrollen och jobbet namngivna, versionerna spärrade. |

### Punkt 38: appens eget tillstånd

| Fil | Vad den visar |
| --- | --- |
| `S38-1-this-app-scanned.png`, `.txt` | Settings, This app efter den första riktiga skanningen av appens egen avbild: 63 höga, 11 med en rättning. |
| `S38-2-this-app-after-fix.png`, `.txt` | Samma sida efter att avbilden byggts om (D-199): 52 höga, ingen med en rättning. |
| `S38-3-this-app-final.png`, `.txt` | Den slutliga ordalydelsen: inget att installera. |
| `S38-4-overview-card.png`, `.txt` | Kortet This app på översikten. |

### Punkt 39: säkerhetskopiornas status från Proxmox Backup Server

Mot `lab-pbs`, en liten Proxmox Backup Server som byggdes som labbgäst bara för detta (värdens egen backupserver rördes inte).

| Fil | Vad den visar |
| --- | --- |
| `S39-1-new-certificate.png` | Servern visar sitt certifikat, som jämförs med serverns eget innan det godkänns. |
| `S39-2-preflight.png`, `.txt` | Förkontrollen: token godtagen, bara Datastore.Audit, datalagret syns. |
| `S39-3-what-it-holds.png`, `.txt` | Vad servern har: lab-linux säkerhetskopierad och verifierad, de andra utan. |
| `S39-4-too-many-rights.png`, `.txt` | Med en roll för mycket med flit: raden Token rights fallerar och säger vilka rättigheter som är för många. |
| `S39-5-rights-again.png`, `.txt` | Rollen borttagen: bara Datastore.Audit igen. |
| `S39-6-what-it-holds-all.png`, `.txt` | Samma lista efter en ny inventering, med lab-pbs själv. |
| `S39-7-overview-backups.png`, `.txt` | Översikten: raden om gäster utan säkerhetskopia nyare än 7 dagar, och varje gästs senaste kopia. |
| `S39-8-backup-reasons-status.png`, `-wall.png` | Statussidan och väggvyn med säkerhetskopiorna som skäl. |

### Punkt 40: tjänster utanför hemmet

| Fil | Vad den visar |
| --- | --- |
| `S40-1-module-before-on.png` | Settings, Modules innan modulen slogs på: adresserna den behöver syns innan. |
| `S40-2-outside-services.png`, `.txt` | Modulens sida efter att ägaren bekräftat GitHubs och Cloudflares adresser: GitHub uppe, Cloudflare med en pågående störning. |
| `S40-3-outside-section-status.png`, `-wall.png` | Statussidan och väggvyn med avsnittet Outside services. |

### Punkt 41: portaler

| Fil | Vad den visar |
| --- | --- |
| `S41-1-portals.png`, `.txt` | Sidan Portals med de tre förslagen tillagda: Proxmox-noden, backupservern och appen själv; länkarna öppnas i en ny flik utan referens. |
| `S41-2-wall-with-portals.png`, `.txt` | Väggvyn med portalerna, eftersom ägaren slagit på det. |

### Punkt 42: ntfy och Discord

| Fil | Vad den visar |
| --- | --- |
| `S42-1-channel-added.png`, `.txt` | Settings med en ntfy-kanal tillagd och ett testmeddelande skickat; adressen visas bara som sin server. |
| `S42-2-ntfy-and-mail.txt` | En riktig händelse (scenario D v2 återställd) som ntfy tog emot och som mejlet i labbets e-postfångare: samma rubrik och samma text. |
