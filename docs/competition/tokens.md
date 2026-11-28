# Tokenförbrukning

Allt i de två första avsnitten är uppmätt, inget är uppskattat. Molnet är Claude Code
(Claude Opus 5.5), som skrev koden. Lokalt är språkmodellen på ägarens eget nätverk
(qwen2.5:14b i Ollama), som appen själv använder för logganalys och rapporter. Det som
inte går att mäta står för sig i det sista avsnittet, tydligt märkt.

## Molnet: Claude Code, per session

Källa: Claude Codes egna sessionsloggar på arbetsstationen, lästa av
`scripts/token-usage.ps1` (resultatet i `token-usage.md` och `token-usage.csv`) och av
ccusage (`npx --yes ccusage@latest session --since 20261120`). En session räknas med
sina underagenter (subagents), alltså andra instanser av Claude som sessionen startade för
en avgränsad uppgift, till exempel en granskning. Varje svar från modellen räknas en gång.

| Session | Omgång | Tid (svensk tid) | Underagenter | Indata | Utdata | Skrivning till cache | Läsning ur cache | Totalt | Listpris enligt ccusage |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `40c176fb` | Grundbygget (uppdraget, tillägget och fortsättning 1) | 20 nov 19.48 till 24 nov 20.58 | 0 | 1 482 | 1 222 391 | 1 826 849 | 349 526 209 | 352 576 931 | 108,97 USD |
| `3998e776` | Fortsättning 2 och 3 | 24 nov 21.03 till 25 nov 11.30 | 0 | 1 218 | 821 167 | 1 592 032 | 320 302 891 | 322 717 308 | 93,23 USD |
| `8cf83d04` | Fortsättning 4: det första riktiga testet på labbet | 25 nov 21.31 till 26 nov 03.38 | 1 | 1 424 | 594 259 | 1 145 026 | 356 112 011 | 357 852 720 | 92,07 USD |
| `5efa9355` | Fortsättning 5: webbplatsens löften, licensen, utseendet, två moduler | 26 nov 07.33 till 22.57 | 3 | 2 850 | 1 015 016 | 2 389 707 | 543 217 865 | 546 625 438 | 146,53 USD |
| `8ee733ee` | Fortsättning 6: tokens, status, egen patchstatus, säkerhetskopior, tjänster utanför, portaler, kanaler | 26 nov 23.15 till 27 nov 01.47 | 2 | 1 294 | 535 791 | 1 170 859 | 311 422 509 | 313 130 453 | 78,92 USD (till kl. 01.45) |
| `6dc5f002` | Fortsättning 7: demon, README, installationsguiden, CVE i väntande uppdateringar, det låtsade gjort riktigt, inventering, certifikat, avslut | 27 nov 02.01 till 06.48 | 3 | 2 996 | 1 207 077 | 2 702 529 | 620 731 247 | 624 643 849 | 166,19 USD |
| `59b4f97d` | Fortsättning 8: inspelningen, appen vid första ögonkastet, planen, inloggningen, självuppdateringen, en publik demo, avslut | 27 nov 07.32 till 11.11 | 4 | 2 664 | 1 278 336 | 3 054 942 | 547 246 756 | 551 582 698 | 154,52 USD |
| `afd8beab` | Fortsättning 9: två granskningar utifrån, de tre felen, gränssnittet, texterna, avslut | 27 nov 23.13 till 28 nov 01.48 | 1 | 1 236 | 464 357 | 1 050 772 | 285 506 370 | 287 022 735 | 74,01 USD |
| `db8e39b2` | Fortsättning 10: den andra granskningen utifrån, rättelserna, de nedskrivna begränsningarna, avslut | 28 nov 02.31 till 04.15 (mätt) | 1 | 880 | 437 755 | 1 019 361 | 198 522 406 | 199 980 402 | 55,76 USD (till kl. 04.15) |
| **De fyra första** | | | | **6 974** | **3 652 833** | **6 953 614** | **1 569 158 976** | **1 579 772 397** | **440,80 USD** |
| **Alla nio** | | | | **16 044** | **7 576 149** | **15 952 077** | **3 532 588 264** | **3 556 132 534** | **970,20 USD: de fem första till 27 nov kl. 01.45, den sjätte, sjunde och åttonde hela, den nionde till 28 nov kl. 04.15** |

Sessionen `8ee733ee` är nu räknad till sitt slut kl. 01.47, med slutrapporten; kl. 01.45 gav skriptet och
ccusage samma tal, 304 944 626, och listpriset gäller det läget. Sessionen `6dc5f002` är nu räknad till sitt slut kl. 06.48 den
27 november, med slutrapporten; i session 8 kunde ccusage köras, och det gav samma tal som skriptet, 624 643 849, och
listpriset 166,19 USD. Sessionen `59b4f97d` är nu räknad till sitt slut kl. 11.11 den 27 november, med slutrapporten;
i session 9 gav skriptet och ccusage samma tal för den, 551 582 698, och listpriset 154,52 USD. Fyra underagenter räknas
till den: två som byggde punkt 55 och 57, granskaren i punkt 58 och en som prövade påståendena i README och
bildtexterna åt granskningen. Sessionen `afd8beab` är nu räknad till sitt slut kl. 01.48 den 28 november, med slutrapporten; i session 10 gav
skriptet och ccusage samma tal för den, 287 022 735, och listpriset 74,01 USD. En underagent räknas till den: granskaren
i punkt 62. Sessionen `db8e39b2` är mätt kl. 04.15 den 28 november, efter punkt 63 till 66, granskningen i punkt 67,
rättelserna, grinden, två körningar till i labbet, sammanslagningen och labbets städning; skriptet
(`-Until '2026-11-28 04:15:47'`) och ccusage gav då samma tal, 199 980 402. Det som skrevs därefter, de sista
dokumenten och slutrapporten, är inte med. En underagent räknas till den: granskaren i punkt 67.

Listpriset är vad samma token skulle ha kostat genom API:t till ordinarie pris, enligt ccusage.
Alla sessioner kördes inom ett abonnemang, så den kostnaden betalades aldrig.

**Skriptet och ccusage stämmer på token när.** För varje session ovan ger
`token-usage.ps1` exakt samma summa som ccusage, underagenterna inräknade. Ägaren körde ccusage
den 26 november kl. 21.20 och fick 1 546 875 777 token för de fyra sessionerna; skriptet ger
samma tal för loggarna fram till den tiden (`pwsh scripts/token-usage.ps1 -Until '2026-11-26 21:20'`).
Sessionen `dfcba0fd` den 20 november hör till ett annat projekt och är inte med.

## Vad cacheläsningar är

Claude Code skickar hela samtalet med varje anrop till modellen: instruktionerna, de filer som
lästs, tidigare kommandon och deras svar. Det mesta av det har modellen redan sett i förra
anropet. I stället för att behandla allt på nytt läses den redan kända delen ur en cache. Det
räknas för sig och kostar en bråkdel av vanlig indata.

Därför är cacheläsningarna så många: en session med hundratals steg läser om sitt växande
sammanhang vid varje steg. Det är inte 1,5 miljarder nya ord, utan samma samtal läst om och om
igen. Det som modellen faktiskt skrev, all kod, alla tester och all dokumentation, är utdatan:
drygt 3,6 miljoner token för de fyra första sessionerna. Nytt arbete, alltså indata, utdata och
skrivning till cache, är drygt 10,6 miljoner token.

## Lokalt: språkmodellen på ägarens eget nätverk

Appen använder en språkmodell för två saker: logganalysen (punkt 13) och rapporterna
(punkt 33). Under bygget var det ägarens egen Ollama på arbetsstationen, med modellen
qwen2.5:14b. Ingen av de token som räknas här lämnade ägarens nätverk.

**Från och med punkt 35 räknar appen själv.** Varje anrop till språkmodellen sparas med
leverantör, modell, vad anropet var till, datum och antalet token som servern själv rapporterar
(Ollama: `prompt_eval_count` och `eval_count`; OpenAI-kompatibla tjänster och Anthropic: deras
`usage`). Inget av det som skickades eller svarades sparas. Summorna, uppdelade på eget nätverk
och utanför, står under Settings, Language model, *Tokens used*.

**Före punkt 35 räknade appen inte.** Appens egna sparade data (rapporterna, logganalyserna)
innehåller inga tokenantal. Men Ollamas egen serverlogg på arbetsstationen skriver för varje
anrop hur många token prompten hade, hur många av dem som behövde beräknas och hur många token
svaret blev. De siffrorna är riktiga, skrivna när anropen gjordes. Varje anrop till qwen2.5:14b
eller qwen3-vl:8b från arbetsstationen sedan 20 november har parats ihop, på sekunden, med något
i appens egna data: rapporterna på labbet (4 sparade rapporter, 6 anrop, varav 2 andra försök),
rapporterna i utvecklingsmiljön (11 rapporter, 18 anrop), logganalyserna i utvecklingsmiljön
(4 analyser och 3 test av modellen) och integrationstesterna i sessionsloggarna (3 anrop).
Inget anrop blev över och inget saknades. Ägarens andra program använder andra modeller eller
kommer från en annan dator och är inte med. Varje anrop finns i `lokala-token.csv`.

| Var | Vad | Anrop | Prompt, hela | Prompt, beräknad | Svar |
| --- | --- | ---: | ---: | ---: | ---: |
| Labbet, 26 nov | Rapporter (en schemalagd, tre på knapptryck) och ett test av modellen | 7 | 11 152 | 6 524 | 2 850 |
| Utvecklingsmiljön, 26 nov | Rapporter, när regeln i koden skärptes (D-194) | 18 | 50 053 | 17 414 | 9 071 |
| Utvecklingsmiljön, 21 och 24 nov | Logganalysen, med test av modellen | 7 | 4 300 | 3 343 | 848 |
| Utvecklingsmiljön, 21 och 24 nov | Integrationstest av logganalysen | 3 | 3 144 | 3 144 | 4 633 |
| **Totalt** | | **35** | **68 649** | **30 425** | **17 402** |

*Prompt, hela* är alla token i det som skickades; det är det tal Ollama själv rapporterar som
`prompt_eval_count`, och det appen nu sparar. *Prompt, beräknad* är de som Ollama behövde räkna
fram; resten låg kvar i dess cache från ett tidigare anrop med samma början, som cacheläsningarna
i molnet. Det syns bara i serverloggen. Att `prompt_eval_count` är hela prompten och inte bara den
beräknade delen visade den riktiga körningen nedan: appen fick 1 744 från Ollama, och Ollamas logg
skrev för samma anrop att 207 av dem beräknades.
Ett av anropen, integrationstestet den 21 november, gick till qwen3-vl:8b i stället för
qwen2.5:14b; det svaret blev 4 251 token långt, eftersom modellen tänker högt först.

**Appens egen räkning, på riktigt.** Den 26 november kl. 23.34 kördes den nya versionen på labbet
mot samma Ollama: *Test the model* och en rapport (två försök; regeln i koden släppte inte igenom
den). Appen sparade tre anrop: 29 + 6, 1 234 + 304 och 1 744 + 262 token (prompt + svar), samma tal
som Ollamas serverlogg har för hela prompten och svaret. Bilden är
`screens/real/T35-3-tokens-used-dark.png`. De tre anropen är inte med i tabellen ovan.

Session 8 gjorde inga anrop till den lokala modellen: inget av det som byggdes då använder en språkmodell.

Jämfört med molnet är det litet. Lokalt blev det sammanlagt 89 630 token: 71 656 i prompter och
17 974 i svar, de 35 återfunna anropen och de tre som appen själv räknade i den riktiga körningen.
I molnet blev det drygt 3,5 miljarder för alla nio sessionerna, varav drygt 7,5 miljoner skrivna av
modellen. Den lokala modellen gör ett avgränsat jobb i den färdiga appen; det stora arbetet var att
bygga den.

## Det som inte är uppmätt

> **Inte uppmätt, uppskattningar.** Siffrorna här kommer inte från någon logg.

* **Planering i chatt med Claude.** Uppdragen skrevs fram i samtal med Claude i webbläsaren,
  utanför Claude Code. De samtalen loggas inte på arbetsstationen.

  > **ÄGAREN FYLLER I:** ungefär ____ token för planeringen i chatt med Claude, uppskattat så här: ____.

* **Designgranskning i ChatGPT.** Sex omgångar av granskning av designen. ChatGPT:s egen
  uppskattning är ungefär 120 000 token, i spannet 98 000 till 138 000.
