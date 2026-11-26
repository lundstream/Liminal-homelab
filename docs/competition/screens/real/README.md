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
