# Stillbilder för bidraget (E-)

Nattema, 1360 bildpunkter breda. Varje bild har en textfil med samma namn som säger vad den visar, när den togs, från
vilken incheckning, och om den kommer från det riktiga labbet eller från demon. De tas med
`node scripts/stills-e.mjs lab <jobbets id>` (labbet) och `node scripts/stills-e.mjs demo <adress>` (en demo som
redan körs). En bild som tas igen ersätter den med samma namn; mappen är skriptets egen.

| Bild | Visar | Varifrån |
| --- | --- | --- |
| `E-01-overview.png` | Översikten: omdömet först, de senaste 14 dagarna, appens eget läge, inventariet | labbet |
| `E-02-rollback.png` | En avslutad återställning: scenario B, samma scenario som i filmerna (docs/competition/video), i släppgrindens körning vid avslutet | labbet |
| `E-03-status.png` | Statussidan med skälen | labbet |
| `E-04-wall.png` | Väggvyn | labbet |
| `E-05-updates-cves.png` | De väntande uppdateringarna för lab-linux och de CVE:er de rättar, med källa och hämtningstid | labbet |
| `E-06-installed.png` | Programinventariet för ett paket på alla maskiner | labbet |
| `E-07-certificates.png` | Certifikaten appen bevakar | labbet |
| `E-08-plan.png` | Planen för de kommande 14 dagarna (punkt 54), strax före ett riktigt underhållsfönster | labbet |
| `E-09-demo-label.png` | Demons märkning ovanför menyn | demon |

Bilderna togs första gången den 27 november 2026 kl 07:55 svensk tid, direkt efter inspelningen av scenario B.
Punkterna 53 och 54 ändrade utseendet, så E-01 till E-07 och E-09 togs igen vid avslutet (punkt 58), den 27 november
kl 10:57 till 10:59 svensk tid, med koden från incheckningen `de397a5`; E-02 visar då återställningen i släppgrindens
körning av scenario B samma morgon. E-08 är kvar från punkt 54 (kl 08:49): planen visar ett riktigt underhållsfönster
bara när en maskin har ett i sin ring, och labbet lämnas utan ringar med medlemmar. Textfilerna säger när varje bild
togs.
