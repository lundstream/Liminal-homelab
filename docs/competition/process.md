# Hur Liminal Homelab byggdes

Liminal Homelab (ett arbetsnamn) håller ett hemmalabb patchat utan att ägaren
behöver passa det: Proxmox, Linux, Windows Server och Docker. Allt nedan går att
spåra: tiderna kommer från `git log`, problemen från `decisions.md` (beslut D-001 och
framåt), `docs/verification-log.md` och commit-meddelandena. Ägaren skrev
uppdragen; koden, testerna och dokumentationen skrevs av Claude Opus 5.5 i Claude
Code, som också körde testerna och verifieringen.

Uppdragen finns ordagrant i repot och läses i den här ordningen: `docs/brief.md`,
`docs/brief-amendment.md`, `docs/brief-continuation-1.md`,
`docs/brief-continuation-2.md`, `docs/brief-continuation-3.md`, `docs/brief-continuation-4.md` och
`docs/brief-continuation-5.md`, `docs/brief-continuation-6.md`, `docs/brief-continuation-7.md`,
`docs/brief-continuation-8.md` och `docs/brief-continuation-9.md`.

**Loggarna bakom tokenmätningen.** Antalet token i `tokens.md` räknas ur Claude Codes egna
sessionsloggar på arbetsstationen. Claude Code raderar sina sessionsloggar efter 30 dagar som
standard. Ägaren har en säkerhetskopia av loggarna och har satt `cleanupPeriodDays` till 365 i
Claude Codes inställningar, så att de finns kvar efter tävlingen. Skriptet
`scripts/token-usage.ps1` och ccusage ger samma antal token för varje session, på token när.

## Tidslinje

Tiderna är svensk tid och kommer från commit-historiken.

### Session 1: 20 november 2026 kl. 19.48 till 21 november kl. 00.28

| Tid | Commit | Vad som byggdes |
| --- | --- | --- |
| 20.02 | 1fa796a | Punkt 1: grundstommen. Fastify och TypeScript, React, Postgres med Drizzle, inloggning med engångstoken vid första start, sessioner, granskningslogg, ljust och mörkt tema. |
| 20.20 | 9657ec1 | Punkt 2: providerkontraktet för alla måltyper, krypterad lagring av nycklar och Proxmox-token, anslutningstest som kontrollerar behörigheter och inte bara att något svarar. |
| 20.34 | b2c4c70 | Punkt 3: inventering av Proxmox och Docker i ett träd, nya och försvunna objekt markeras. |
| 20.36 | bbbbf53 | Uppdraget och första tillägget sparas i repot. |
| 20.40 | 003ba3e | Punkt 14: produktnamnet blir ett arbetsnamn med en enda källa (`brand.json`), eftersom ett annat företag säljer säkerhetsprogramvara under namnet. |
| 20.41 | 2b7f4e4 | Ägaren ersätter tillägget; punkt 17 läggs till. |
| 20.54 | 3d1a3dd | Punkt 17: zoner och exekutorer, regeln att inloggningsuppgifter aldrig korsar zoner, säkerhetsmodellen. |
| 21.03 | dababbb | Punkt 4: insamling av tillstånd: väntande uppdateringar, omstart krävs, end of life. |
| 21.11 | 419bf52 | Punkt 5: sårbarheter med Trivy för containeravbilder och säkerhetsuppdateringar för värdar. |
| 21.17 | b7412cc | Punkt 6: ringar, fördröjning, tidsgränser och underhållsfönster. |
| 21.39 | 7ebe5f4 | Punkt 7: jobbmotorn och patchning av gäster: förkontroll, ögonblicksbild, installation, omstart, hälsokontroll och automatisk återställning; Windows-hjälparen. |
| 21.45 | ea2c11c | Punkt 8: containeruppdateringar med sparad konfiguration och återställning. |
| 23.00 | a51cb4e | Fortsättning 1 sparas. Punkt 18: standardring för nya containrar, spärr av de versioner som rullades tillbaka i stället för hela paketet, guide för första start, felsökningsinformation i jobbloggar. |
| 23.16 | acb828c | Punkt 9: e-post vid händelser och en veckosammanfattning. |
| 23.26 | 283eead | Punkt 11: översikten börjar med ett omdöme; funktioner som väntar märks "not in this version". |
| 23.40 | f82a488 | Punkt 12: begränsning av inloggningsförsök, granskningslogg i gränssnittet, installations och backupskript, dokumentation. |
| 23.57 | 61db18d | Punkt 15: modulgränsen och `/api/v1`. |
| 00.27 | 0ad0069 | Punkt 13: daglig logginsamling och analys med en språkmodell, den första modulen. |

Punkt 16 (schemalagda jobb) och punkt 10 (patchning av själva Proxmox-värden) väntar
med flit: ägaren vill först prova Windows-hjälparen och Proxmox ögonblicksbilder på
riktiga maskiner.

### Session 2: 24 november 2026, kväll

| Tid | Commit | Vad som byggdes |
| --- | --- | --- |
| 21.38 | a9fc710 | Punkt 19: verifiering mot riktiga program: en riktig `apt-get dist-upgrade` med 8 paket, riktiga containeruppdateringar som lyckas och som misslyckas och rullas tillbaka (även via compose), alla e-posttyper i en riktig SMTP-server, Trivy, en språkmodell på ägarens nätverk. Tolv fel hittades och rättades, se nedan. |
| 22.02 | cc0ba8c | Punkt 20: en förkontroll per maskin som bara läser och säger exakt vad som ska ändras och var; guiden för det första riktiga testet skrevs om till tre scenarier. |
| 22.16 | 0f043e2 | Punkt 21: jobbsidan följer körningen live och berättar en återställning som en sammanhängande historia. |
| 22.24 | afa4e40 | Punkt 22: en aktivitetsremsa för 14 dagar och modulernas kort på översikten. |
| 22.32 | 1866ab1 | Punkt 23: det här tävlingsmaterialet. |

### Session 3: 25 november 2026, förmiddag

Ägaren hävde väntan på punkt 16, schemalagda jobb, och bad att den skulle byggas helt
på en egen gren, `item-16`, så att `main` får vara kandidaten till demon den 30
november. Allt som bara kunnat provas mot låtsasvärlden skulle märkas så i
gränssnittet och i verifieringsloggen. Punkt 10 väntar fortfarande.

| Tid | Commit | Vad som byggdes |
| --- | --- | --- |
| 10.01 | 56d3a1f | På `main`: tokenförbrukningen mätt ur Claude Codes egna loggar (`token-usage.md`). Det enda som ändrades på `main` i den här sessionen. |
| 10.26 | 38166e8 | Punkt 16.1: schemaläggaren i kärnan. Tider i installationens tidszon där sommartid varken hoppar över eller dubblerar en körning, maskiner efter namn, ring, tagg, zon eller OS, listan över maskiner visas innan något sparas, en maskin som tillkommer senare väntar på godkännande, torrkörning först, missade körningar hoppas över och rapporteras i stället för att köas upp (D-138 till D-144). |
| 10.54 | 40bea88 | Punkt 16.2: skriptbiblioteket med versioner som aldrig ändras och hemliga parametrar som aldrig syns, skriptjobb i samma säkerhetskedja som patchning, och all kontakt med Windows-hjälparen bakom ett enda gränssnitt (D-145 till D-147). |
| 11.06 | 4061dd2 | Punkt 16.3: programinstallation som den andra modulen, först för Linux: paket via apt eller dnf, eller ett skript ur biblioteket, och en andra körning som inte gör något och säger det (D-148, D-149). |
| 11.12 | bbdfa68 | Punkt 16.4: installation på Windows med zip och winget; kontrollsumman kontrolleras på maskinen innan något packas upp, och winget letas upp där SYSTEM kan hitta det (D-150). |
| | | Punkt 16.5: översikten, aktivitetsremsan, scenario D och E i guiden för det första riktiga testet, och de här texterna. |

### Session 4: 25 november 2026, kväll: det första riktiga testet

Ägaren lånade ut en egen Proxmox-värd som labb (en bärbar ThinkPad P1 Gen 3 med Proxmox
VE 9.2) och gav Claude root på den, så att det första riktiga testet kunde köras utan
honom: scenario A till E ur `docs/first-real-test.md`, på riktiga virtuella maskiner. Fram
till nu hade varje anrop till Proxmox, allt på Windows och varje riktig återställning bara
körts mot låtsasvärlden. Gränserna står i `CLAUDE.md` och i `docs/brief-continuation-4.md`:
bara maskinnummer 9000 till 9099, ingen annan maskin i ägarens nätverk, ingen skanning,
inga hemligheter i repot, och appen själv fick bara de rättigheter guiden ger (en token med
rollen LiminalPatch, en användare med nyckel på Linux, en administratör med nyckel på
Windows). Varje klick gjordes i en riktig webbläsare (headless Edge), så som ägaren skulle
göra det; root användes bara för att bygga labbet och för att kontrollera resultatet utifrån.
Labbet och hur det återställs eller tas bort står i `docs/lab.md`, resultaten med datum i
`docs/verification-log.md` och bilderna i `screens/real/`.

| Tid | Commit | Vad som hände |
| --- | --- | --- |
| 21.53 | 2fc7329 | Punkt 24: värden kontrolleras först (ingen kluster, inga gäster, en backupserver med en USB-disk som inte får röras); token, användare och roll exakt enligt guiden; appen installeras med `deploy/install.sh` på en ny Debian 13 i README:ns storlek. Två fel hittas direkt (D-153, D-154). |
| 21.57 | 06b1219 | Punkt 24 klar: `lab-linux` med 125 väntande uppdateringar, en e-postfångare i labbet, ögonblicksbilden `before-test`. |
| 22.05 till 22.16 | 729bb63, 1a064fd, 5b33424 | Scenario A: förkontrollen stoppar på ett fel som skulle ha stoppat varje Debian-maskin (D-156), torrkörningen planerar ingenting (D-158). Efter rättningarna: "Installed 126 updates, rebooted; healthy", med den första riktiga ögonblicksbilden och den första riktiga omstarten. |
| 22.28 | 3451f5d | Scenario B: hälsokontrollen fallerar med flit, appen rullar tillbaka med en riktig ögonblicksbild, maskinen är frisk igen och 126 versioner spärras. Kontrollerat utifrån i Proxmox och i maskinen. 119 bilder av den levande jobbsidan sparas för ett filmklipp. |
| 22.34 till 23.13 | 36ed5ba, ca09326, 80109c7, 2260c53, be94d0a | Scenario D: ett schemalagt skript med en hemlig parameter körs på minuten, en version som misslyckas rullas tillbaka. Fyra fel hittas och rättas (D-160, D-163, D-164, D-165), varje gång körs scenariot om från en ren ögonblicksbild. |
| 23.17 till 23.48 | 6c5f685, 9d5a443, bba84ad, 93f07da | Scenario C på Windows Server 2025: hjälparen installeras för första gången på riktigt efter två rättningar (D-166), och den första riktiga Windows Update genom hjälparen hittar ännu ett fel (D-169). |
| 23.53 till 01.02 (26 november) | 261ff19, c0d2a15, 7acafaf | Gamla byggrester städas bort vid uppdatering (D-171). Windows eget verktyg mot skadlig kod hänger sig en timme och stoppas för hand; appen rullar tillbaka hela Windows-maskinen, den första riktiga återställningen av Windows (D-172, D-173). |
| 01.51 | 7735b50, def588c | Scenario C igen från en ren ögonblicksbild: "Installed 5 updates, rebooted; healthy". Scenario E: zip-paketet installeras, hoppas över och tas bort på riktigt; winget faller och rättas (D-175). |
| 01.56 till 02.18 | 04fd952, 86f0138 | Hjälparen går att uppdatera (D-176); winget installerar, hoppar över och tar bort 7-Zip. Scenario E klart. |
| 02.26 till 02.38 | cbd1e2a, 25773e7 | Punkt 28: verifieringsloggen skiljer på riktigt och låtsat, etiketten "Verified only against fakes" tas bort där labbet nådde fram och bara där (D-177), guiden och de här texterna rättas. |
| 02.30 till 03.33 | punktens sista commit | Scenario A en sista gång från `before-test` med den färdiga koden: "Installed 126 updates, rebooted; healthy". Appen tar själv bort sin ögonblicksbild efter en timme, första gången på riktigt. Labbet lämnas igång för ägarens egen demo, varje maskin vid sin `before-test`. |

### Session 5: 26 november 2026: löftena från webbplatsen, licensen, utseendet och två moduler

Ägaren var på jobbet hela dagen och borta från tangentbordet. Uppdraget
(`docs/brief-continuation-5.md`) sa: frågor ställs inte, det oklara får den säkrare tolkningen
och ett beslut i `decisions.md`. Webbplatsen lovar tre saker som nu skulle visas på riktiga
maskiner: att uppdateringar körs medan ägaren sover, att lagring utan ögonblicksbilder skyddas
av en kontrollerad backup, och att en container rullas tillbaka till förra avbilden. Dessutom
skulle repot göras redo att bli publikt under GNU AGPL v3, appen få produktens utseende från
webbplatsen, och två nya moduler byggas: sårbarhetsbevakning och rapporter skrivna av en
språkmodell. Inget når `main` utan att först ha klarat en släppgrind: scenario B i labbet med
den gren som ska in, kontrollerat utifrån.

| Tid | Commit | Vad som hände |
| --- | --- | --- |
| 07.37 till 07.45 | d13a733, f5b8b14 | Steg 0: grinden kördes på `item-16` och gick igenom; grenen slogs ihop med `main` med en merge-commit. Allt därefter på grenen `next`. Guidens sista steg i scenario B slog på Debians uppdateringstimrar, och de installerade allt på tre minuter utan appen (D-178). |
| 07.45 till 08.13 | aec5206, c2d4d7e | Punkt 29: en automatisk ring gjorde och körde ett jobb själv i sitt fönster, en ring med godkännande väntade, mejlade och körde när det godkändes. Den första riktiga backupen som skyddsnät kunde inte återställas: Proxmox krävde SDN.Use (D-180, D-181, D-182). Rättat och kört om: återställd från backupen, kontrollerat inifrån. |
| 08.13 till 08.36 | 44a9f1d | Docker i labbet: en bra uppdatering och en trasig som rullades tillbaka. En LXC-container med en riktig ögonblicksbild och återställning. Felet med hjälparinstallationen på Windows som förra sessionen lämnade öppet hittades och rättades (D-184). |
| 08.46 | ff68a5a | Punkt 30: licensen, CONTRIBUTING.md, SECURITY.md och `docs/licensing.md`; hela historiken genomsökt efter hemligheter med en låst gitleaks och för hand (`docs/going-public.md`). |
| 08.55 | 4c5e6f3 | Punkt 31: natt- och morgontema med webbplatsens färger, typsnitt och märke, kontrasten uträknad för 66 färgpar. |
| 09.10 | bf42c23 | Punkt 32: sårbarhetsbevakningen som modul, med NVD och CISA:s katalog, bara efter ägarens bekräftelse av varje adress. |
| 09.26 till 09.34 | d6a794b, ee5034e, f909d04 | Ett jobb som drar över sitt fönster säger det nu (D-190). Punkt 33: en språkmodell för hela appen och rapporter vars text kontrolleras i koden. Den första rapporten med den riktiga modellen i labbet kastades av kontrollen; rättat, nästa behölls. |
| 09.44 | 3d6bb12 | Punkt 30 klar; verifieringsloggen och bildlistan för punkt 29 till 33. Kontrollen av varje sida i båda temana i labbet hittade två sidor som blev för breda på en telefon. |
| 09.52 | 3e9d754 | En ögonblicksbild som appen inte kan ta bort, på riktigt: root låste LXC-containern, städningen misslyckades och domen på översikten sa det med en länk till jobbet (D-183). Raden slutade mitt i en mening och rättades. |
| 10.16 | 0e2785f | Den första schemalagda rapporten mejlades 10.08. Den kallade en CVE medelallvarlig som sårbarhetsbevakningen kallade kritisk; modulerna delar nu NVD:s bedömning genom kärnan (D-191). |
| 10.22 | cdd6a46 | Punkt 31 klar med bilderna från labbet i båda temana. Låset togs bort och nästa städning tog bort ögonblicksbilden. |
| 10.36 till 10.42 | 21276d2, e1597c2 | Med alla tolv veckor hämtade visade det sig att sidans förklaring av NVD:s siffror var fel; nu står andelen ur datan (D-192). Punkt 32 och 33 klara; modulen avslagen och vägen till språkmodellen stängd. |
| 10.50 | 48f07e3 | De extra gästerna togs bort (D-193), deadlineprovet förbereddes, och en gammal felmarkering på Proxmox-noden rättades (D-179). |
| 11.31 | 3a59f0e | En separat granskare läste det som `next` lägger till och hittade nio fel; alla rättades, vart och ett med ett test (D-194). |
| 11.36 | 3857397 | Fönstret som stänger innan jobbet är klart kördes om på riktigt efter rättningen: "finished 20 min after its maintenance window closed". |
| 11.50 | 351808f | Noden som bara inventeras står som "inventory only" i labbet, efter att det gamla felet rensats (D-179). |
| 11.56 | 53b45cf | Historiken genomsöktes igen före sammanslagningen: inget nytt som är hemligt. |
| 22.10 till 22.22 | 208ccc3 | Deadlineprovet i riktig tid: 21 sekunder efter deadline sa översikten att den passerat, mejlet kom efter 32 sekunder, och i nästa fönster uppdaterade planeraren `lab-linux` själv. Punkt 29 klar. |
| 22.29 till 22.50 | e035be4, grindens protokoll, sammanslagningen | Punkt 34: grindens sista steg rättat (D-195), labbet städat genom gränssnittet, grinden kördes på `next` och gick igenom (återställd och frisk, kontrollerat utifrån), och `next` slogs ihop med `main` med en merge-commit. Därefter `main` i labbet och färska ögonblicksbilder `before-test` på alla tre maskinerna. |

### Session 6: 26 november 2026 kl. 23.15 till 27 november: tokens, status, säkerhetskopior och kanaler

Ägaren var borta hela dagen; det här var den sista stora sessionen före tävlingens slut. Uppdraget
(`docs/brief-continuation-6.md`) sa att färdigt och verifierat går före ambitiöst. Allt byggdes på
grenen `next`, och varje punkt kördes på riktigt i labbet där det gick.

| Tid | Commit | Vad som hände |
| --- | --- | --- |
| 23.15 till 23.37 | e76064f, 3c56666 | Punkt 35: skriptet som räknar Claude Codes token visar underagenterna med hela namnet och sin huvudsession och räknar dem genom den; per session stämmer det med ccusage på token när, och ägarens siffra från kl. 21.20, 1 546 875 777, kom ut exakt. Appen sparar nu varje anrop till språkmodellen med leverantörens egna tokenantal. De tidigare lokala anropen hämtades ur Ollamas egen logg och parades ihop med appens poster, 35 av 35. |
| 23.40 till 23.50 | 5050138 | Punkt 36: fem skärmbilder i labbet, nattema: identitetsdialogen vid en första anslutning, en förkontroll där allt är godkänt, översikten i lugnt läge efter en riktig patchning, en färdig återställning och planeraren. Två av dem ersatte bilderna på webbplatsen, som byggdes och rullades ut med Portainer. |
| 23.57 till 00.18 | e5ca1ae till ec442e0 | Punkt 37: statussidan och väggvyn. I labbet syntes fyra skäl på riktigt: en maskin som patchas, en gäst avstängd i Proxmox, en hälsokontroll som fortfarande fallerar efter en återställning och en återställning efter en misslyckad kontroll. |
| 00.24 till 00.32 | c751921 till cc2e906 | Punkt 38: appens eget tillstånd. Den första skanningen av appens egen avbild hittade 11 höga sårbarheter med en rättning; avbilden byggdes om, och nästa skanning hittade ingen som går att rätta. |
| 00.34 till 00.45 | 1b95769, 431372d | Punkt 39: en egen Proxmox Backup Server byggdes som gäst i labbet på femton minuter, `lab-linux` säkerhetskopierades dit och verifierades, och appen läste statusen med en token som bara får lista. Värdens egen backupserver rördes inte. |
| 00.52 till 00.55 | 7e2bf51, 0dd3f87 | Punkt 40: modulen för tjänster utanför hemmet. GitHub och Cloudflare har dokumenterade statusflöden utan konto; Microsoft 365, Steam och Battle.net har det inte och är inte med. I labbet var Cloudflare just då delvis störd. |
| 00.58 till 01.00 | 92ca7a6, d41616b | Punkt 41: sidan Portals med länkar till hemmets administrationssidor. |
| 01.05 till 01.09 | 1c52a4d, 9f5944e | Punkt 42: ntfy och Discord bredvid e-posten. En ntfy-server startades i labbet för provet och togs bort efteråt; en riktig återställning kom fram med samma ord som mejlet. |
| 01.12 till 01.29 | c2e3f1c | Punkt 43: en separat granskare läste allt som sessionen lagt till, utan att se resonemanget bakom, och hittade två medelallvarliga och fem mindre fel. Alla rättades, vart och ett med ett test (D-204). |
| 01.26 till 01.33 | 5ca2cb6, a00965e | Grinden kördes på `next` med rättningarna och gick igenom: återställd och frisk, kontrollerat utifrån. `next` slogs ihop med `main` med en merge-commit. Historiken genomsöktes med gitleaks: inget hemligt, och inget värde ur labbets hemliga filer i någon commit. |
| 01.35 till 01.44 | | Labbet lämnades redo för ägarens inspelning av scenario B: `main` på `lab-app`, `lab-pbs` med allt som hörde till den borttaget, inga ringar med medlemmar, modulerna som hämtar från internet avstängda, och färska ögonblicksbilder `before-test` på alla tre maskinerna. |

### Session 7: 27 november 2026 från kl. 02.01: demon, README, inventeringen och avslutet före inlämningen

Repot skulle bli publikt runt den 28 november, så uppdraget (`docs/brief-continuation-7.md`) satte
det en främling ser och kan pröva på fem minuter först, och sa att allt ska vara sant. Allt byggdes
på grenen `next`. För första gången byggde en andra Claude Opus 5.5 två av punkterna samtidigt,
som underagenter på egna grenar i egna arbetskataloger med egna databaser, medan huvudsessionen
körde de andra i labbet.

| Tid | Commit | Vad som hände |
| --- | --- | --- |
| 02.01 till 02.35 | d8344a2, ed3ef76 | Punkt 44: en demo som startas med ett kommando. Samma app med en miljövariabel: inga riktiga leverantörer, en spärr som stoppar allt nätverk utom databasen, bara de ändringar som stannar i det påhittade hemmet, och en historia som spelas upp av den riktiga jobbmotorn med klockan ställd bakåt. Byggd på 22 sekunder, igång på 6 till 7. |
| 02.35 till 02.56 | 3cb7084 | Punkt 45: README på engelska och svenska för en främling, med en rörlig bild av en riktig återställning, fångad varannan sekund medan grinden körde scenario B i labbet. |
| 02.56 till 03.10 | 2c651d9, 3d2d253 | Punkt 46: installationsguiden prövad som en främling på en ny Debiangäst. Första varvet 4 minuter 25 sekunder med tre luckor i texten; andra varvet med rättad text 2 minuter 16 sekunder utan någon rättelse. |
| 03.10 till 03.58 | 05c15ed till 074acc1 | Punkt 47: vilka CVE de väntande uppdateringarna rättar, från Debians tracker och Microsofts uppdateringsguide. I labbet rättar 95 av 126 uppdateringar på `lab-linux` 7 987 CVE, sju av dem kända att utnyttjas; på `lab-win` rättar en KB-uppdatering 628. En ring kan låta de kända gå före väntetiden. |
| 02.40 till 04.10 | 1f9ea97, a6d2c32, 280d904 | Punkt 50, byggd av en underagent från 02.40 till 03.31 och prövad i labbet efter sammanslagningen: bevakning av certifikat som snart går ut. I labbet ett certifikat som gick ut om tio dagar: "9 days left", en rad på översikten, statussidan och ett mejl. |
| 04.10 till 05.49 | d78e217, 359ffed, b302eb4 | Punkt 48: det som bara var provat mot låtsasvärlden kördes på riktigt där labbet räckte till: PowerShellskript med en hemlighet och ett som rullades tillbaka, att känna igen en installation med registervärde eller kommando, Ubuntu och AlmaLinux med en bra patchning och en återställning var, en gäst utan ögonblicksbilder återställd från en Proxmox Backup Server, och statusfallen. Allt som skapades togs bort igen. |
| 03.59 till 05.49 | a4c11d0, f2d4500, 13059bc, b302eb4 | Punkt 49, byggd av en underagent från 03.59 till 04.54 och körd i labbet efter sammanslagningen: vad som är installerat var, läst ur dpkg, rpm och registret i Windows, med historik och vad som ändrats utanför appen. I labbet stämde antalen med det som lästes utifrån på alla tre maskinerna, och appens egna ändringar skildes från rotens. |
| 05.46 till 06.02 | | Punkt 51: en separat granskare läste allt som sessionen lagt till, utan resonemanget bakom, och hittade två medelallvarliga fel, ett lågt till medel och fyra låga (D-213). |
| 06.02 till 06.24 | df2f6f6 | Alla sju rättades, vart och ett med ett test som fallerar på den gamla koden. Demon byggdes om och prövades i webbläsaren. Installationstestet kördes för första gången på Debian 12 och igen på Debian 13 och gick igenom på båda, efter att dess egen kontroll rättats. |
| 06.24 till 06.31 | 7a23a32 | Grinden på `next`: scenario B i labbet återställt och friskt, kontrollerat utifrån, apt-tidtagarna kvar avstängda. `next` slogs ihop med `main` med en merge-commit. gitleaks över alla grenar: 49 fynd, alla av kända ofarliga slag; inget värde ur labbets hemliga filer i någon commit. |
| 06.37 till 06.39 | | Labbet lämnades redo för ägarens inspelning av scenario B: `main` på `lab-app`, `lab-linux` och `lab-win` återställda och insamlade, inga ringar med medlemmar, modulerna som hämtar från internet avstängda, och färska ögonblicksbilder `before-test` på alla tre maskinerna. |

### Session 8: 27 november 2026 från kl. 07.39: inspelningen, appen vid första ögonkastet, planen, inloggningen, självuppdateringen och en publik demo

Uppdraget (`docs/brief-continuation-8.md`) satte inspelningen av scenario B och bilderna till bidraget
först, medan labbet var i känt skick, och sedan det som gör appen lätt att förstå och svår att missbruka.
Ägaren var på jobbet och kunde inte svara, så varje oklarhet fick ett beslut i `decisions.md` (D-214
och framåt). Allt byggdes på grenen `next`. Två av punkterna (55 och 57) byggdes av underagenter på
egna grenar i egna arbetskataloger med egna databaser, medan huvudsessionen körde de andra i labbet.

| Tid | Commit | Vad som hände |
| --- | --- | --- |
| 07.39 | 14defaf | Uppdraget sparas, punkterna 52 till 58 läggs i planen, och skriptet för inspelningen. |
| 07.40 till 08.01 | 8c14064 | Punkt 52: scenario B spelades in på riktigt i labbet, kl. 07.40.16 till 07.46.31, i en enda sida i headless Edge med en bild var 500:e millisekund: 737 bilder, ingen missad. Kontrollerat utifrån som grinden gör det: godkänt. Två filmer gjordes av just de bilderna, utan klipp: 86,6 sekunder med svenska bildtexter och 188 sekunder i dubbel hastighet, 3,1 och 4,1 MB. Stillbilderna E-01 till E-09. |
| 08.22 till 08.54 | 1e17bf9, ee9a1b0, c202d26 | Punkt 55, byggd av en underagent och prövad i labbet efter sammanslagningen: en andra faktor med koder från en autentiseringsapp, en ny fråga om koden före de farligaste handlingarna, de inloggade sessionerna med en knapp för att avsluta dem, en logg över varje inloggningsförsök, och en broms för fel lösenord som inte stänger ute en webbläsare som ägaren redan har loggat in från. |
| 08.28 till 08.43 | 61c1ead, cb8f83b | Punkt 53: menyn i fyra delar efter vad man vill göra, en sida per maskin med allt appen vet om den, och en sökning med tangentbordet (`/`). Prövad i en riktig webbläsare på fyra ställen: utvecklingsappen, en ny installation, labbet och demon. En sida laddades på 0,34 till 0,49 sekunder i labbet. |
| 08.48 till 09.16 | 471f356, 1627249, 55123d7 | Punkt 54: planen för de kommande 14 dagarna, räknad av samma kod som planeraren använder när den gör jobb, och vad som hänt sedan i går kväll på översikten. I labbet visade planen kl. 08.49 att `lab-linux` skulle få 126 uppdateringar i fönstret kl. 09.05; planeraren gjorde exakt det jobbet själv kl. 09.08, och det var klart kl. 09.09.59. Morgonbrevet kom kl. 09.14. |
| 08.25 till 09.24 | ce2bfb5, c5ce53c, 6165591, 3ee64ed, 706184b | Punkt 57, byggd av en andra underagent: en variant av demon för en egen server där främlingar kan prova den, förberedd men inte publicerad någonstans. Skrivskyddat filsystem, inget nät ut, inga rättigheter, gränser för minne och processer, en återställning med jämna mellanrum och en egen kantproxy framför. Underagenten försökte själv bryta sig in, bakom 127.0.0.1 på arbetsstationen. |
| 09.15 | 3b69032 | Ett säkerhetshål som hittades under det försöket och som fanns i varje installation: en adress med en kodad bokstav (`/%61pi/v1/audit`) visade granskningsloggen utan inloggning. Rättat i appen, med ett test som fallerar på den gamla koden. |
| 09.08 till 09.48 | fed2ca4, ef84ec2 | Punkt 56: appen uppdaterar sig själv bakom en ögonblicksbild av sin egen virtuella maskin. I labbet en bra uppdatering till v0.1.1 på ungefär en minut, och en v0.1.2 som fallerade sin kontroll med flit och rullades tillbaka av Proxmox, på begäran av den version som fungerade. |
| 09.49 till 10.14 | | Punkt 58: en separat granskare läste allt som sessionen lagt till, utan resonemanget bakom, körde testerna mot en egen databas och försökte bryta sig in i den publika demon bakom 127.0.0.1. Den hittade ett allvarligt, fyra medelallvarliga och tre mindre fel, och påståenden som inte stämde (D-219). |
| 10.14 till 10.50 | de397a5 | Alla rättades, vart och ett med ett test som fallerar på den gamla koden; uppdaterarens inkorg prövades i en Debiancontainer med en länk till `/proc/kcore`, en named pipe och en fil på 64 MB. Filmernas två första bildtexter rättades och filmerna gjordes om från samma bilder; båda spelas i Edge. Hela testsviten: 545 tester, 528 godkända, 17 överhoppade, inget fel. |
| 10.51 till 11.01 | ee37965, ba358ff | Grinden på `next`: scenario B i labbet återställt och friskt, kontrollerat utifrån, apt-tidtagarna kvar avstängda. Den andra faktorn prövades i labbet med lösenordet först, och stillbilderna togs om. `next` slogs ihop med `main` med en merge-commit. gitleaks över alla grenar: 56 fynd, alla av kända ofarliga slag; inget värde ur labbets hemliga filer i någon commit. |
| 11.05 till 11.07 | | Labbet lämnades i sitt vanliga läge: `main` på `lab-app`, `lab-linux` och `lab-win` återställda och insamlade, inga ringar med medlemmar, modulerna som hämtar från internet avstängda, den andra faktorn och morgonbrevet avstängda, ögonblicksbilden `before-56` borttagen, och färska ögonblicksbilder `before-test` på alla tre maskinerna. |

### Session 9: 27 november 2026 från kl. 23.14: två granskningar utifrån, det sista före inlämningen

Uppdraget (`docs/brief-continuation-9.md`) innehöll inga nya funktioner. Ägaren hade låtit ChatGPT granska
gränssnittet utifrån skärmbilderna i repot och koden på `main` vid 4d22fac utan att köra den. Varje
påstående prövades med ett test innan något ändrades, och bara det som stämde rättades. Ägaren sov och kunde
inte svara, så varje oklarhet fick ett beslut i `decisions.md` (D-220 och framåt). Allt gjordes på grenen
`next`.

| Tid | Commit | Vad som hände |
| --- | --- | --- |
| 23.14 till 23.38 | f193332 | Uppdraget sparas. Punkt 59 a och c: två av de rapporterade felen visas med tester som fallerar på 4d22fac. Ett godkänt containerjobb körde genast, eftersom appen letade upp Docker-värdens ring, och en Docker-värd har aldrig någon (D-220). En avbrytning som lästes före motorns övertagande och skrevs efter det avbröt ett jobb som redan tagit sin ögonblicksbild och installerat uppdateringarna (D-222). Båda rättade. |
| 23.38 till 23.55 | 3c09c90, 28e1f83 | Punkt 59 b: återläsningen tog bort databasen innan kopian lästs in. Visat i installationstestet med det gamla skriptet, rättat, och sedan prövat på riktigt på labbets appmaskin med fem fall efter en ögonblicksbild som maskinen återställdes till (D-221). |
| 23.55 till 00.18 | c236854 | Punkt 60: slutsatsen först överallt. En maskin som rullats tillbaka och klarat kontrollen igen är frisk och sägs så först; korta skäl med hela texten ett klick bort; väggvyn bara korta meningar; lite mer kontrast i nattemat; en bredare dialog; planens tomma dagar på en rad; certifikatens detaljer under en rubrik. Varje sida i demon prövad i båda temana vid 1360 och 390 pixlar (D-223). |
| 00.18 till 00.26 | 3135494 | Punkt 61: texterna i appen, README, dokumenten och bidraget säger nu att versionerna i den misslyckade körningen spärras och att appen inte vet vilket paket som var felet, och att data i volymer inte rullas tillbaka (D-224). |
| 00.26 till 00.55 | 82b480a | Punkt 62: en separat granskare läste allt sessionen gjort utan resonemanget bakom. Den hittade fem saker, de flesta i återläsningen; alla rättades med tester (D-225). |
| 00.55 till 01.02 | | Grinden c9-close på `next`: scenario B i labbet återställt och friskt, kontrollerat utifrån. Demon från en ny klon rullade tillbaka sitt fallerande jobb på 26 sekunder. Stillbilderna togs om och visade två formuleringar som inte stämde. |
| 01.02 till 01.20 | df61d4b, 591f669 | De två formuleringarna rättades, med ett test, och grinden c9-close2 klarades på df61d4b. Stillbilderna E-01 till E-07 togs om. De tio fallen för återläsningen kördes på labbets appmaskin under en ögonblicksbild, som maskinen sedan återställdes till. |
| 01.20 | b88e523 | `next` gick in i `main` med en sammanslagning. Gitleaks över alla grenar: 58 fynd, de 56 kända ofarliga och de två nya grindarnas fingeravtryck för värdnycklar; inget värde ur labbets hemliga filer i någon version. |
| 01.34 till 01.44 | | Labbet lämnades i sitt vanliga läge: `main` på `lab-app`, `lab-linux` och `lab-win` återställda och insamlade, inga ringar med medlemmar, modulerna som hämtar från internet avstängda, den andra faktorn och morgonbrevet av, nya ögonblicksbilder `before-test` på alla tre. `lab-win` startade i Windows återställningsskärm och fick fortsätta med Enter. |

### Session 10: 28 november 2026 från kl. 02.31: den andra granskningen utifrån, det sista som ändrar koden

Uppdraget (`docs/brief-continuation-10.md`) innehöll inga nya funktioner. Ägaren hade låtit ChatGPT granska koden på
`main` vid b7083fc igen, utan att köra den, mot sex löften som produkten ger. Varje påstående prövades med ett test, eller
genom att läsa koden, innan något ändrades. De som stämde i punkt 63 till 65 rättades med den minsta ändring som räckte,
och hellre en vägran än en ny mekanism; de i punkt 66 skrevs ner som kända begränsningar. Ägaren sov och kunde inte
svara, så varje oklarhet fick ett beslut i `decisions.md` (D-226 och framåt). Allt gjordes på grenen `next`.

| Tid | Commit | Vad som hände |
| --- | --- | --- |
| 02.31 till 02.39 | fca19fb | Uppdraget sparas ordagrant och punkterna läggs in i planen. |
| 02.39 till 02.58 | a1261ca | Punkt 63: sju påståenden om jobb, skyddsnät och fönster, alla sanna, visade med tester som fallerar på b7083fc. Värst: när en maskin länkades om under ett jobb lästes en annan gästs säkerhetskopia tillbaka över fel maskin. Rättat med transaktioner, en sista vakt före varje ändring, en ny kontroll av fönstret och radlås (D-226). |
| 02.58 till 03.18 | 0b50d16 | Punkt 64: återläsningen och uppdateringen av appen själv, fyra sanna påståenden. Installationstestet kördes med det gamla och det nya skriptet; det gamla föll i de nya fallen, det nya klarade alla (D-227). |
| 03.18 till 03.20 | bd95c35, c82a63e | Punkt 65: inloggning, hemligheter och demon, fem sanna påståenden, alla rättade (D-228). Punkt 66: `docs/known-limitations.md`, och löftet om skyddsnät säger nu exakt vad som gäller (D-229). |
| 03.20 till 03.28 | d1148b3 | De femton fallen för återläsningen kördes på labbets appmaskin under en ögonblicksbild, som maskinen sedan återställdes till. |
| 03.22 till 03.44 | c03da7b | Punkt 67: en separat granskare hittade tre fel till, alla rättade med tester, och en mycket ovanlig sak skrevs ner som begränsning 6 (D-230). |
| 03.45 till 03.50 | | Grinden c10-close på `next`: scenario B i labbet återställt och friskt, kontrollerat utifrån, apt-tidtagarna kvar avstängda. Demon från en ny klon rullade tillbaka sitt fallerande jobb på 26 sekunder, och dess kommandorad vägrade allt. |
| 03.50 till 03.56 | | Två körningar till i labbet: en uppdatering vars ögonblicksbild Proxmox vägrade slutade innan något ändrats, och ett jobb vars fönster stängde före dess första ändring avbröts utan att röra maskinen. |
| 03.56 till 04.08 | cc5b9bb | Fall 14 för återläsningen på labbets appmaskin: det föll med skriptet från före granskarens rättelse och klarades med det nya. Appmaskinen återställdes efteråt. |
| 04.10 | f2fd8ea | `next` gick in i `main` med en sammanslagning. Gitleaks över alla grenar: 59 fynd, de 58 kända ofarliga och den nya grindens fingeravtryck för en värdnyckel; inget värde ur labbets hemliga filer i någon version. |
| 04.11 till 04.15 | | Labbet lämnades i sitt vanliga läge: `main` på `lab-app`, `lab-linux` och `lab-win` återställda och insamlade, inga ringar med medlemmar, modulerna som hämtar från internet avstängda, den andra faktorn och morgonbrevet av, nya ögonblicksbilder `before-test` på alla tre. |

## Det som gick fel

Riktiga problem, hur de upptäcktes och hur de löstes. Inget här är påhittat; varje
punkt har ett beslut i `decisions.md` eller en rad i verifieringsloggen.

### Under första sessionen

* **En krypterad nyckel hamnade i loggen (D-028, punkt 2).** När en insert mot
  databasen misslyckades skrev Drizzle frågans parametrar i felmeddelandet, och
  loggen fick med en förseglad inloggningsuppgift. Nu loggas fel bara via
  `errorMessage()`, som tar med databasens eget meddelande och inget annat.
* **Proxmox-token kunde ha skickats okrypterad (D-030, punkt 3).** HTTP över en
  befintlig ström skickade `agent: false`; då ignorerar Node den ström man ger och
  öppnar i stället en vanlig TCP-anslutning till `localhost:80`. Samma hjälpfunktion
  används mot Proxmox. Det hittades av integrationstestet mot Docker. Rättat, och ett
  test kontrollerar nu att anropet går över rätt ström.
* **Räknare som alltid visade noll (D-045, punkt 17).** Underfrågor i Drizzle tappade
  tabellnamnet, så "används av" för nycklar hade visat 0 ända sedan punkt 2. Testerna
  i punkt 17 hittade det; frågorna skrivs nu med tabellnamn för hand.
* **Ett bibliotek från samma dag (D-093, punkt 9).** Låsfilen hade löst `nodemailer`
  till en version som publicerats samma dag. Det är just då ett kapat paket gör
  skada, så den låstes till 10.3.1, publicerad två veckor tidigare. Sedan dess gäller
  regeln för alla beroenden.
* **"Försök inte igen efter en återställning" stoppade för mycket (D-087, punkt 18).**
  Den första lösningen spärrade hela paketet efter en återställning, även nyare
  versioner. Nu spärras bara de versioner som ingick i körningen som rullades tillbaka,
  och nyare versioner erbjuds som vanligt. Appen vet inte vilket paket i körningen som
  orsakade felet, så alla versioner i den spärras.
* **Dev-servrar som stal varandras arbete (CLAUDE.md, `scripts/dev-stop.ps1` från
  7ebe5f4).** På Windows lämnade det kvar `tsx watch`-processer när man dödade
  servern på dess port; flera tävlade sedan om migreringar och port. Ett eget
  stoppskript löser det.

### Under verifieringen (punkt 19)

Allt här hittades genom att köra mot riktiga program i utvecklingsmiljöns
containrar, inte mot låtsasvärlden. Varje rättelse har ett test.

* **Liveloggen frös vid stora uppgraderingar (D-121).** Utdata lästes som de sista
  30 kB och räknades i rader; över 30 kB slutade raderna öka och loggen stod still.
* **"8 upgraded" försvann (D-121).** apt skriver sin summering tidigt, så den föll ur
  fönstret vid stora uppgraderingar och loggen påstod "Nothing was installed".
* **dpkg:s förloppsrader smetades ihop till en lång rad (D-121).**
* **Hälsokontrollen som utlöste återställningen visades som lyckad (D-122).**
* **Kontrollen efter en containeråterställning loggade ingenting (D-122).**
* **"Running: exited" sa för lite (D-123).** Nu med slutkod och containerns sista rader.
* **En äldre backup kunde räknas som skyddsnät (D-124).** Efter en lyckad vzdump togs
  den nyaste backupen av gästen som bevis, utan kontroll av att just den körningen
  gjort den. En återställning hade då lagt tillbaka en gammal backup. Hittat genom
  att läsa koden mot Proxmox API; testat mot en stubbe, eftersom ingen riktig
  Proxmox fanns att tillgå.
* **"Onåbar i mer än 4 timmar" räknade med appens egen nedtid (D-125).** Efter fyra
  dagar utan att appen körde skickades larmet direkt vid första misslyckade
  försöket. Nu räknas tiden från första misslyckandet.
* **Tre fel i e-posttexterna (D-126):** dubbel punkt efter ett felmeddelande, en
  spärrad container med hela 64 tecken långa hashen, och modulens e-post som länkade
  till fel sida.
* **"Preflight failed: Preflight failed:" i loggen (D-122).**

### Under förkontrollen, livevyn och översikten (punkt 20 till 22)

* **Fel sorts container (D-128).** Förkontrollen skulle säga att en Docker-container
  inte kan startas om, men under Docker Desktop svarade `systemd-detect-virt` "wsl".
  Nu kontrolleras `/.dockerenv` först.
* **En compose-fil som försvunnit (D-128).** Förkontrollen hittade ett compose-projekt
  i testvärden vars fil inte längre fanns: en riktig brist som en uppdatering hade
  snubblat på.
* **En idé som inte höll (D-130).** Guiden skulle skapa en väntande uppdatering genom
  att nedgradera tzdata, men på Debian 13 kände apt bara till en version. Idén ströks;
  scenario B rullar i stället tillbaka till ägarens egen ögonblicksbild.
* **Borttagen ögonblicksbild gav evigt fel (D-129).** Om ägaren tar bort en
  ögonblicksbild för hand hade städningen misslyckats vid varje körning. Nu räcker det
  att den redan är borta.
* **Claudes eget misstag (verifieringsloggen, punkt 20).** Första körningen av
  scenario B slutade med "Roll back failed": Claude ändrade en serverfil mitt under jobbet, den
  bevakade utvecklingsservern startade om och låtsasvärldens ögonblicksbild, som bara
  finns i minnet, försvann. Ingen brist i produkten. Körningen gjordes om utan
  ändringar.
* **"Nothing to install" förvirrade (D-134).** Efter scenario B installerades inget,
  helt korrekt eftersom versionerna var spärrade, men texten sa inte varför. Nu gör
  den det.

### Under de schemalagda jobben (punkt 16, session 3)

* **Den skyddade jobbmappen gjorde jobbet osynligt (D-146).** För att ett skripts
  utdata och parametrar inte skulle kunna läsas av andra gjordes jobbmappen på
  Linux-maskinen läsbar bara för root. Första körningen av det riktiga
  integrationstestet mot testcontainern föll direkt med "the job is not on the target
  any more": avläsningen körde som den vanliga användaren och såg inte längre mappen.
  Nu läses den som root. Patchningen använder samma kod, så dess integrationstester
  kördes om; de gick igenom.
* **apt:s förklaring försvann ur sammanfattningen (D-149).** När en installation av ett
  paket som inte finns rullades tillbaka sa sammanfattningen "Reading package
  lists... | Reading package lists... | Building dependency tree... | …" och klippte
  bort det viktiga: "E: Unable to locate package". Hittat i den riktiga körningen mot
  testcontainern. Nu citeras apt:s och dnf:s egna felrader, även vid patchning.
* **Ett meddelande på .NET-språk (D-150).** Hjälparens kontroll av en fil som inte är
  en zip körde rätt på arbetsstationen, men svaret löd "Exception calling OpenRead with
  1 argument(s): Central Directory corrupt". Nu står det att filen inte är ett läsbart
  zip-arkiv och att inget packades upp eller kördes.
* **Formuläret frågade för tidigt (D-151).** Kontrollen i en riktig webbläsare hittade
  ett konsolfel: schemaformuläret bad servern räkna ut maskinerna innan några maskiner
  var valda, och servern svarade med fel. Nu frågar formuläret först när valet är
  gjort och säger själv vad som saknas.
* **Claudes eget testfel (verifieringsloggen, 16.4).** Ett test skulle visa att en
  lagrad zip som ändrats på disken aldrig skickas. Testet skrev en nolla i filens sista
  byte, men den byten är redan noll i en zip, så filen ändrades inte och testet
  föll. Det var testet som var fel, inte koden: nu vänds en byte mitt i filen, och
  kontrollsumman stoppar körningen som den ska.
* **Ett testkörningsfel som inte kom tillbaka (verifieringsloggen, 16.2).** En gång
  föll sex inventeringstester i hela testsviten. Filen ensam och nästa hela körning
  gick igenom, och felet har inte synts sedan. Det står i loggen i stället för att
  tigas ihjäl.

### Under det första riktiga testet (punkt 24 till 28, session 4)

Allt nedan hittades på labbvärden, i riktiga körningar. Varje fel fick en rättning och ett
test som hade fångat det, och scenariot kördes om från en ren ögonblicksbild. Om felet
också finns på `main` står det sist i punkten.

* **Gästerna syntes först efter en timme (D-153).** Guiden lovar att noden och dess gäster
  syns "inom en minut". Men inventeringen kördes vid start, när det ännu inte fanns några
  mål, och sedan en gång i timmen. Nu inventeras en nod direkt efter sitt första godkända
  anslutningstest. Finns på `main`.
* **En varning som pekade fel (D-154).** Med guidens roll saknas bara VM.Migrate, som bara
  behövs i kluster, men varningen sa att uppslagning av gästernas adresser var begränsad.
  Nu står varje saknad rättighet med sitt eget syfte. Finns på `main`.
* **Varje Debian-maskin såg upptagen ut (D-156).** Förkontrollen stoppade på "Package
  manager free: In use: 764 unattended-upgr". Debian låter en liten väntande process från
  unattended-upgrades gå hela tiden, och den har samma förkortade namn som en riktig
  uppdatering. Ett patchjobb hade stoppat på samma kontroll, på varje vanlig Debian-maskin.
  Testcontainern har ingen systemd och därför aldrig den processen. Nu räknas bara riktiga
  körningar. Finns på `main`.
* **Var 256:e nyckel var trasig (D-157).** En hel testkörning föll i tio tester med
  "Malformed OpenSSH private key". Biblioteket ssh2 tappar en inledande nollbyte i en
  publik ed25519-nyckel, ungefär en gång på 256. Uppmätt: 22 av 5 000. Nu görs en ny nyckel
  om kontrollen underkänner den, så en trasig nyckel lämnar aldrig appen. Finns på `main`.
* **Torrkörningen planerade ingenting (D-158).** "The plan is ready", men utan en enda
  uppdatering, fast 125 väntade. Planen lästes ur databasen, som bara fylls av den
  timvisa insamlingen, och maskinen var nyss tillagd. Ett riktigt jobb hade slutat med
  "Nothing to install". Nu samlar varje patchjobb in läget först. Finns på `main`.
* **Ingen knapp för att samla in igen (D-159).** Scenario B börjar med att maskinen rullas
  tillbaka för hand och att man klickar på "Collect now". Men när maskinen stod som "up to
  date" fanns ingen knapp alls. Nu är insamlingen alltid ett klick bort. Finns på `main`.
* **"Schedule…" öppnade ingenting (D-160).** Knappen i skriptbiblioteket bytte adress men
  sidan var redan öppen och läste bara adressen när den laddades första gången. Bara på
  grenen.
* **Hemligheten låg kvar i maskinens journal (D-163).** Guidens skript skriver ut sin hemliga
  token med flit, för att visa att appen döljer den. I appens loggar stod det "[secret]",
  men i maskinens egen journal låg raden kvar i klartext: under systemd hamnade skriptets
  utdata där. Guidens egen kontroll tittade bara i två mappar och missade det. Nu hamnar
  utdata i jobbets skyddade mapp, som tas bort efteråt. Bara på grenen (på `main` går bara
  apt:s utdata den vägen).
* **En mening som rann ihop (D-164).** Mejlet om återställningen löd "... 5% / The guest was
  rolled back". Nu avslutas felbeskrivningen med en punkt. Formen finns i patch och
  containermejlen på `main` också.
* **En frisk maskin kallades sjuk (D-165).** När scenario D kördes om från en ren
  ögonblicksbild slutade återställningen med "still unhealthy" och ett larm. Hälsokontrollen
  jämförde med allt som råkade köra innan, och då hade Claude själv varit inloggad och
  en tjänst som bara startar vid behov hunnit gå. Samma sak i ett patchjobb hade rullat
  tillbaka en bra uppdatering så fort någon loggade ut under jobbet. Nu jämförs bara
  aktiverade tjänster, som på Windows där bara automatiska tjänster jämförs. Finns på `main`.
* **Brandväggsraden i Windows-guiderna gjorde ingenting (D-161).** Windows Server 2025 har
  OpenSSH och en brandväggsregel från början, men bara för nätverksprofilen Private, och en
  ny server hamnar i Public. Guidens kommando försökte skapa regeln, misslyckades tyst, och
  SSH gick inte att nå. Nu sätter guiden regeln för alla profiler men bara för appens
  maskin. Ett fel i guiden, finns på `main`.
* **En ny maskin hittades inte (D-162).** Windows-maskinen skapades efter nodens första
  inventering och förblev olänkad i upp till en timme. Nu letar appen efter nya maskiner när
  ett mål inte går att länka. Finns på `main`.
* **Hjälparen gick inte att installera (D-166).** Första gången appen körde PowerShell på en
  riktig Windows-maskin föll installationen med "Split-Path: Cannot bind argument to
  parameter 'Path' because it is null". Installationsskriptet letade efter det appen skickat
  med i fel räckvidd. Felet kom dessutom fram som PowerShells XML-format, oläsligt. Båda är
  rättade; testet kör skriptet genom appens egen start i arbetsstationens PowerShell. Finns
  på `main`: där har installationen av hjälparen från appen aldrig fungerat.
* **En borttagen maskin kunde inte läggas till igen (D-167).** När Windows-målet togs bort och
  lades till på nytt kom ett rått databasfel, eftersom nyckeln som gjorts för målet låg
  kvar. Nu tas en nyckel som gjorts för ett enda mål bort med det. Finns på `main`.
* **Ögonblicksbilden för Windows togs för tidigt (D-168).** Guiden tog `before-test` innan
  OpenSSH startats, och då får maskinen nya värdnycklar efter varje återställning. Appen
  stoppade som den ska på "Host key changed". Nu tas bilden efter steg 2, som för Linux.
* **Appen hörde aldrig av sig från hjälparen (D-169).** Den första riktiga Windows Update
  genom hjälparen fungerade på maskinen, men varje avläsning tog mer än en minut och brände
  processor tills den kraschade med "OutOfMemoryException". I Windows PowerShell 5.1 bär
  varje rad från `Get-Content` med sig dolda egenskaper som `ConvertTo-Json` skriver ut
  på djupet. Ett jobb hade gått till sin tidsgräns utan ett ord från hjälparen. Nu skickas
  raderna som ren text, och hjälparen är version 1.1.2. Finns på `main`.
* **126 klick för att försöka igen (D-170).** En återställning spärrar varje version jobbet
  provade, och att släppa dem krävde ett klick var. Nu finns "Offer all N again". Finns på
  `main`.
* **Disken fylldes sakta (D-171).** Efter tio uppdateringar av appen låg 3,9 GB byggcache kvar
  på en maskin med 20 GB disk, den storlek README:n föreslår. `update.sh` städar nu bort
  gamla lager efter en lyckad uppdatering. Finns på `main`.
* **Windows eget verktyg hängde sig (D-172).** Under Windows-uppdateringen körde verktyget mot
  skadlig kod (KB890830) sin genomsökning på under en minut och väntade sedan i en timme
  utan att göra något. Det var Windows, inte appen. Claude stoppade processen för hand, så
  att uppdateringen misslyckades, och då gjorde appen vad den ska: den rullade tillbaka hela
  maskinen. Det blev den första riktiga återställningen av en Windows-maskin. Sedan kördes C
  igen med just den uppdateringen spärrad.
* **Windows startar vissa tjänster senare (D-173).** Efter den återställningen sa
  kontrollen "still unhealthy": fem tjänster saknades 45 sekunder efter omstarten. Alla fem
  är av typen "Automatic (Delayed Start)" och körde tre minuter senare. Efter en lyckad
  patch hade samma sak rullat tillbaka en bra uppdatering. Nu räknas bara tjänster som
  startar med maskinen, precis som på Linux (D-165). Finns på `main`.
* **Ett test som berodde på slumpen (D-174).** Ett test började falla varje gång efter en
  ändring av en text: två jobb i testet blev klara på exakt samma tidpunkt, och översikten
  valde det "senaste" efter radernas ordning i databasen. Nu avgör tiden de skapades.
* **winget kunde inte starta som SYSTEM (D-175).** Den första riktiga installationen med winget
  slutade med felkoden 0xC0000135, en DLL som inte hittas. Startad direkt från sin mapp, utan
  sitt paket runt sig, hittar winget.exe inte de ramverkspaket det bygger på. Säkerhetskedjan
  gjorde sitt: installationen rullades tillbaka med en riktig ögonblicksbild. Nu lägger
  hjälparen de paketen först i sökvägen, och winget installerade, hoppade över och tog bort
  7-Zip som det ska. Hjälparen blev version 1.1.3. Bara på grenen (`main` har ingen winget).
* **Hjälparen gick inte att uppdatera (D-176).** Att installera om hjälparen lämnade dess filer
  med tomma behörighetslistor, så att inte ens SYSTEM kunde skriva dem igen, och en låsfil i
  samma skick fick hjälparen att avsluta utan ett ord. Installationsskriptet sätter nu
  rättigheterna på mappen och låter allt under ärva dem, och tar bort en gammal låsfil. Finns
  på `main`.

### Under löftena från webbplatsen och de nya modulerna (punkt 29 till 34, session 5)

Allt nedan hittades i riktiga körningar i labbet, med appen från grenen `next`. Varje fel fick
en rättning och ett test som hade fångat det, och körningen gjordes om från ett rent läge.

* **Grinden startade det den skulle låta bli (D-178).** Guiden säger att man efter scenario B
  slår på Debians automatiska uppdateringar igen. I labbet gjordes det, och den sparade timern
  körde direkt: alla 125 uppdateringar installerades på tre minuter, utan appen. Grinden slår
  inte längre på timrarna; labbet ska ha dem avstängda.
* **En nod som bara visar sina gäster larmades som onåbar (D-179).** Guidens Proxmox-nod har
  ingen SSH-nyckel, med flit: appen ska bara läsa dess inventering. Men den timvisa insamlingen
  försökte ändå logga in med SSH, misslyckades varje timme, och klockan 02.48 kom ett mejl om att
  `pve-p1` varit onåbar i fyra timmar, fast den svarade hela tiden. Nu samlas en sådan nod inte
  in, och om den nås avgörs av inventeringen.
* **En backup som inte gick att återställa (D-180).** Det första riktiga provet med en backup
  som skyddsnät: backupen togs och hittades, uppdateringarna installerades, hälsokontrollen
  fallerade med flit, appen stoppade maskinen för att återställa den, och då vägrade Proxmox:
  tokenen saknade rättigheten SDN.Use på nätbryggan, något Proxmox VE 8 och senare kräver för
  en återställning. Maskinen blev stående avstängd. Nu finns rättigheten i rollen och i guiden,
  anslutningstestet och förkontrollen säger till om den saknas, och appen prövar rättigheten
  innan den stoppar en maskin. Samma prov gjordes sedan om från ett rent läge och lyckades:
  maskinen återställdes från backupen och var den gamla, kontrollerat inifrån.
* **Den misslyckade återställningen mejlades inte (D-181).** Det enda spåret var en händelse
  "job failed", som inte mejlas som standard. En återställning som misslyckas mejlas nu direkt.
* **Planen sa ögonblicksbild när det skulle bli en backup (D-182).** Jobbsidans plan lovade en
  ögonblicksbild som sparas i 24 timmar, för en disk som inte kan ta någon. Nu står det backup,
  var den hamnar och hur länge den sparas.
* **En ögonblicksbild som inte gick att ta bort syntes bara i loggen (D-183).** Översikten säger
  det nu, med en länk till jobbet. Prövat på riktigt med en låst LXC-container.
* **Hjälparinstallationen på Windows tog ibland exakt 120 sekunder och avbröts (D-184).** Det
  felet lämnades öppet i förra sessionen. Nu kom det tillbaka direkt, och en spårning visade att
  PowerShell väntade på slutet av sin indata: Windows OpenSSH skickade ibland inte vidare slutet
  på ett skript på 38 kilobyte. Varje anrop till PowerShell berodde på det. Nu skickar appen
  skriptets längd först, och PowerShell läser exakt så mycket. Fem installationer i rad tog sedan
  nio sekunder var.
* **Ett jobb som drog över sitt fönster sa ingenting om det (D-190).** En Windows Update som
  startade i ett fönster på femton minuter höll på i 21 minuter efter att fönstret stängt. Appen
  gjorde rätt som körde klart, för att avbryta mitt i en uppdatering hade varit sämre, men ägaren
  kunde inte se det. Nu säger jobbet det.
* **Sidorna gick att skrolla i sidled på en telefon.** Kontrollen av varje sida i båda temana
  hittade att översikten och rapportsidan blev för breda vid 390 punkter: ett id för en uppgift i
  Proxmox och namnet på en backupfil har inga mellanslag att bryta vid. Nu bryts sådana ord.
* **Den första rapporten från språkmodellen kastades.** En mening nämnde maskiner utan att
  hänvisa till något faktum, så kontrollen i koden kastade rapporten efter ett nytt försök, precis
  som den ska. Två saker blev bättre av det: fakta tar inte med ett fel som ett senare jobb redan
  rättat, och modellen får se ett exempel på hur en hänvisning ser ut. Nästa rapport behölls vid
  första försöket.
* **NVD svarade ibland inte på 30 sekunder.** Modulen gjorde som den skulle: källan visades som
  nere och sidan visade det som hämtats tidigare. Tidsgränsen är nu 90 sekunder.
* **Felet om en ögonblicksbild slutade mitt i en mening.** När Proxmox vägrade ta bort den låsta
  containerns ögonblicksbild stod det "Task log (last lines):." sist på raden i domen, eftersom
  felmeddelandets första rad också innehöll början på loggen. Nu är första raden en hel mening.
* **Rapporten och sårbarhetsbevakningen sa olika saker (D-191).** Den första schemalagda rapporten
  sa att ingen av de fyra öppna CVE:erna var allvarlig, medan sårbarhetsbevakningen kallade en av
  dem kritisk med 9,4 enligt NVD. Rapporten använde skannerns egen bedömning. Modulerna får inte
  läsa varandras data, så kärnan bär nu en offentlig bedömning per CVE som sårbarhetsbevakningen
  lämnar och rapporten läser, och rapporten säger vems bedömning det är. Samma rapport räknade upp
  alla 27 fakta i en allmän mening; nu är sammanfattningen allmän och utan hänvisningar.
* **Sidan påstod något om NVD som inte stämde (D-192).** Med två veckor hämtade såg det ut som att
  NVD bedömer de flesta nya CVE några veckor senare, och sidan sa det. Med alla tolv veckor syntes
  att NVD:s filter bara hittar en bedömning för ungefär 8 av 100 CVE även i september. Nu står
  andelen på sidan, räknad ur det som hämtats.
* **En gammal felmarkering satt kvar för gott (D-179).** Efter rättningen av den onåbara noden
  samlades den inte längre in, men felet från före rättningen låg kvar och visades som "state
  failed" bredvid en nod som var uppsatt precis som guiden säger. Nu rensas det och noden heter
  "inventory only".
* **En andra läsning innan grenen når main (D-194).** Medan labbet väntade på riktig tid läste en
  separat granskare det som `next` lägger till, utan författarens resonemang, och hittade nio fel.
  De allvarligaste: en sparad nyckel till språkmodellen följde med till en ny adress, en borttagen
  modell kom tillbaka vid varje start, publika IPv6-adresser räknades som det egna nätverket, och
  kontrollen av rapporterna gick att ta sig förbi på flera sätt, till exempel med "48h" eller med en
  siffra som råkade vara minuten i en tid. Kontrollen görs nu mening för mening mot de fakta varje
  mening hänvisar till. Dessutom: ett jobb vars maskin inte kom tillbaka efter återställningen
  mejlades inte direkt, och skyddsnätet efter ett misslyckat jobb kunde tas bort efter ett dygn
  fast det kanske var enda vägen tillbaka. Alla nio rättades, var och en med ett test.
* **Grinden gjorde inte det som beslutet om den sa (D-195).** Enligt D-178 håller labbet Debians
  uppdateringstimrar avstängda, och grinden tar bara bort markören efter scenario B. Men skriptet
  startade fortfarande timrarna; koden hade aldrig ändrats. Hade den sista grinden körts så, hade
  unattended-upgrades installerat alla 125 uppdateringar på `lab-linux` några minuter efteråt,
  utan appen, och maskinen hade inte varit redo för ägarens inspelning av scenario B. Det hittades
  när skriptet lästes igen före grinden. Nu tar grinden bara bort markören.

### Under den sista stora sessionen (punkt 35 till 43, session 6)

* **Tokenskriptet skilde inte underagenterna åt (D-196).** Två olika underagenter hette båda
  `agent-af` i tabellen, och en underagent räknades bara om dess egen logg nämnde repot. Hittat
  när ägaren läste tabellen. Nu syns hela namnet och huvudsessionen, och summan stämmer fortfarande
  med ccusage på token när.
* **Ett påstående i tokenfilen var fel (D-196).** Utkastet sa att Ollamas `prompt_eval_count` bara
  räknar den del av prompten som beräknas på nytt. Den riktiga körningen i labbet visade att Ollama
  rapporterar hela prompten (1 744) medan dess egen logg sa att 207 beräknades. Texten rättades innan
  den checkades in som klar.
* **En hälsokontroll som aldrig kunde bli godkänd (D-198).** Labbets hjälpskript fogade ihop alla
  argument efter utgångskoden till kommandot, så ett bildnamn hamnade i kontrollen och `test`
  avslutade med 2 före och efter uppdateringen. Appen gjorde rätt: den återställde, kontrollerade igen
  tre gånger och sa att maskinen fortfarande inte var frisk. Den körningen fick bli det riktiga
  exemplet på en kontroll som fallerar; därefter kördes scenario B som guiden säger.
* **Ett skript utan rätt att köras (D-199).** Skriptet som skriver ner vad som körs checkades in från
  Windows utan körbit, så `update.sh` kunde inte starta det. Syntes som en varning i första
  utrullningen; nu anropas det genom `bash` och har biten.
* **Appens egen avbild hade sårbarheter som gick att rätta (D-199).** Den första skanningen hittade
  11 höga med en rättning: tio i den npm som Node-avbilden har med sig men appen aldrig kör, och en i
  libzstd1 där Debian hade en nyare version än basavbilden. Avbilden lämnar nu npm utanför och tar
  Debians säkerhetsuppdateringar när den byggs; nästa skanning hittade ingen som går att rätta.
* **Backupserverns token såg inte datalagret (D-200).** Proxmox Backup Server ger en token högst det
  dess användare har, så användaren behövde samma roll. Guiden säger det nu.
* **En kanal skrev över en annans kvitto, och ett svar kunde eka en hemlighet (D-203).** Hittat av
  testerna för ntfy och Discord: när två kanaler levererade samma händelse försvann den förstas
  anteckning och nästa varv skickade igen, och en servers felsvar kunde innehålla en annan kanals
  ämne. Leveranserna slås nu ihop i databasen och alla kanalers adresser tas bort ur varje fel.
* **Två sidor passade inte en telefon.** Statussidans fyra kolumner blev trånga och sidan om appens
  eget tillstånd gick att skrolla i sidled vid 390 pixlar; båda rättades och kontrollerades igen i
  båda temana.
* **Granskaren hittade sju fel till (D-204).** Det allvarligaste: Proxmox Backup Server anger för
  varje rättighet om den förs vidare nedåt, inte om den finns, så en roll utan vidareföring kom
  igenom förkontrollen som "bara Datastore.Audit". Det andra: en säkerhetskopia matchades bara på
  VMID, så två noder med samma VMID kunde få en annan gästs kopia. Nu sägs det rakt ut när kopiorna
  inte går att skilja åt. De fem mindre: en felskriven adress till backupservern kunde få sidan
  Portals att krascha, en tom hemlighet behöll den gamla nyckeln för en ny adress, ett databasfel
  under appens skanning av sig själv kunde avsluta processen, svar från internet lästes helt innan
  de kortades, och en dag med många händelser kunde tränga undan nya aviseringar till ntfy och
  Discord.

### Under sessionen före inlämningen (punkt 44 till 51, session 7)

* **Demon startade inte första gången (D-206).** Spärren som stoppar allt nätverk utom databasen
  stoppade också den DNS-fråga Fastify gör om sin egen lyssnaradress `0.0.0.0`. Nu frågar en
  IP-adress eller localhost ingen DNS-server, och ett test lyssnar genom spärren.
* **Översikten i demon bad besökaren ställa in e-post och lovade en skanning som aldrig kommer.** Båda
  passar nu demon.
* **Ungefär 150 kvarlämnade webbläsare (D-207).** Testverktygen hade lämnat headless Edge kvar med
  öppna felsökningsportar, och en körning styrde en gammal sida i labbet. Verktyget stänger nu sina
  webbläsare och väljer en ledig port; senare städades ytterligare drygt tusen gamla processer bort.
* **Översikten nämnde samma maskin fyra gånger** när den rullats tillbaka fyra gånger. Nu står det
  "lab-linux (4 times)", med ett test.
* **Tre luckor i installationsguiden (D-208).** Prövad som en främling på en ny gäst saknade texten
  fältet Name i formulären, `sudo -i` och vägen till provkörningen. Andra varvet med rättad text gick
  på 2 minuter 16 sekunder utan någon rättelse.
* **En kärnuppdatering visade exakt 5 000 CVE (D-209).** En gräns i värden kapade listan; Debians fil
  har 7 577 för den. Gränsen höjdes, med ett test.
* **Labbets skript skrev över incheckade skärmbilder, två gånger.** Bilderna återställdes, och skriptet
  vägrar nu ett namn som redan är incheckat.
* **Fel port i ett felmeddelande (D-212).** När backupservern stoppades sa appen att anslutningen
  nekades på "API-porten (standard 8006)", som är Proxmox VE:s; backupservern lyssnar på 8007. Nu
  står porten som frågades och produktens egen standard, med ett test.
* **Testerna fastnade (D-211).** Underagenten som byggde inventeringen hittade att fyra samtidiga
  insamlingar kunde vänta på varandra i all evighet, eftersom en uppslagning bad om en andra
  databasanslutning inne i en låst transaktion. Rättat, med ett test som kör åtta samtidigt.
* **Ett ord som bröts mitt itu på en telefon.** "amd64" blev "amd6" och "4" i inventeringens detaljvy
  vid 390 pixlar i labbet; rättat och kontrollerat igen.
* **Labbets egna hinder, inte appens.** Proxmox ville att Ubuntus avbild hette `.qcow2`,
  AlmaLinux kontrollsummefil hade ett annat format än väntat, och AlmaLinux gästagent vägrar köra
  kommandon, så gästens värdnyckel lades i dess startdata i stället för att läsas genom agenten.
* **Granskaren hittade sju fel (D-213).** De två medelallvarliga: demons formulär för scheman kunde
  inte spara, eftersom förhandsvisningen saknades i listan över det som är tillåtet i demon, och
  inventeringen kunde räkna appens egen installation som en ändring utanför appen när den började
  medan en insamling pågick. Ett lågt till medel: ett paket eller en utgåva med namnet
  `constructor` stoppade sårbarhetsuppgifterna för alla maskiner. De fyra låga: demon ändrade en
  databas innan den vägrade den, spärren täckte inte hela DNS och kom efter biblioteken, läsaren av
  stora JSON-filer saknade gräns för nästling och för allt den sparar, och tre påståenden i README.
  Alla rättades med tester.
* **Installationstestet kunde inte ha gått igenom sedan den 20 november.** Dess egen kontroll frågade
  fortfarande efter `/api/health`, men alla adresser flyttades till `/api/v1` i punkt 15. Hittat när
  testet kördes på Debian 12 för att pröva ett påstående i README; rättat, och nu går det igenom på
  Debian 12 och 13.
* **43 webbläsare till var kvar vid avslutet.** De kom från körningar som slutade med ett fel innan
  de hann stänga sin webbläsare. Nu stängs webbläsaren också när skriptet avslutas, prövat med ett
  skript som fallerar med flit.

### Under inspelningen, inloggningen och självuppdateringen (punkt 52 till 58, session 8)

* **Bildtexterna kom före det de beskrev (D-214).** I första versionen av den korta filmen stod
  "maskinen startas om" och "hälsokontrollen misslyckas" några sekunder innan sidan visade det. Varje
  bildtext börjar nu på den bild där sidan först visar steget, med klockslaget ur bildernas egen
  tidslista, och decimalerna skrivs med komma.
* **En färdig avbild med ffmpeg från Docker Hub fick inte hämtas.** Claude Codes behörighetskontroll
  stoppade en avbild från en tredje part. En egen avbild byggdes i stället på `debian:trixie` med
  Debians eget ffmpeg paket; den används bara på arbetsstationen.
* **"Sedan i går kväll" nämnde samma maskin fyra gånger** och åtta rader om återställningar, när
  labbets dag hade varit full av prov, och sa att ett skript som rullats tillbaka höll versioner
  tillbaka. Nu en rad per maskin med antalet och hur det slutade, och tillbakahållna versioner bara för
  uppdateringar (1627249). Morgonbrevets ämnesrad räknade patchade och tillbakarullade på olika sätt;
  nu räknas jobb åt båda hållen.
* **En kodad adress hoppade över alla kontroller, i varje installation.** Hittat av underagenten som
  försökte bryta sig in i den publika demon: appen avgjorde om ett anrop gick till API:t genom den
  råa adressen, medan dess router avkodar `%61` till `a`. Så `GET /%61pi/v1/audit` gav
  granskningsloggen utan session. Nu avgör appen också genom den väg routern valde, med ett test som
  fallerar på den gamla koden (3b69032).
* **De första versionstaggarna i labbet vägrades, som det var tänkt.** De sattes på en commit före den
  som `lab-app` körde, och maskinen säger då "not a continuation of the running commit". När de sattes
  om vägrade git att flytta en tagg den redan hämtat, vilket också är rätt, men uppdateraren sa bara
  "see the log" och loggen var tom. Nu säger den vilken tagg som flyttats och varför det vägras.
* **Jobbsidan kraschade för ett självuppdateringsjobb.** Planens hälsokontroll var en text där sidan
  väntade sig en lista. Rättat på båda sidor, med ett test.
* **Testerna delar en databas.** När flera testfiler kördes samtidigt för att spara tid föll 102 tester;
  de körs nu en fil i taget, som `npm test` gör.
* **Testet för produktnamnet stoppade två rader i uppdateraren** som skrev arbetsnamnet direkt i
  systemd-enheternas beskrivning. Nu läses namnet ur `deploy/lib/brand.sh`, som alla skript gör.
* **Granskaren hittade ett allvarligt, fyra medelallvarliga och tre mindre fel (D-219).** Det allvarliga:
  koder som skickades i samma ögonblick tog sig förbi alla gränser, eftersom ett försök räknades först
  efter att koden kontrollerats. 61 koder på en gång prövades alla, och den rätta, som nummer 46, loggade
  in. Nu räknas varje försök innan det kontrolleras. De medelallvarliga: den som fortsätter att gissa
  varje gång en fördröjning tar slut kunde hålla ett användarnamn fördröjt hur länge som helst (nu
  släpps en adress som ägaren loggat in från förut igenom, och det som återstår står i dokumenten);
  i den publika demon kunde ett enda anrop fylla alla platser för jobb fram till nästa återställning;
  en självuppdatering kunde starta medan andra jobb körde, och dess återställning hade då spolat
  tillbaka databasen under dem; och ny kod som körs som root på maskinerna frågade inte efter den
  andra faktorn. De mindre: att slå på den andra faktorn krävde inget lösenord, uppdateraren följde
  länkar i sin inkorg som root, och databasens lösenord syntes på en kommandorad under en
  återställning. Alla rättades med tester. Granskaren hittade också påståenden som inte stämde: den
  första bildtexten i filmerna sa "en uppdatering som går fel", men det var hälsokontrollen, byggd för
  att fallera, som fallerade. Bildtexten rättades och filmerna gjordes om från samma bilder.
* **När inget matchade kraschade sökningen efter appens egen virtuella maskin.** Hittat när rättelserna
  ovan testades: appen försökte spara ett tomt svar i en kolumn som inte tar emot det. Rättat, med ett
  test.

### Två granskningar utifrån (punkt 59 till 61, session 9)

Den 27 november lät ägaren ChatGPT granska appen två gånger: gränssnittet utifrån skärmbilderna i
repot, och koden på `main` vid 4d22fac utan att köra den. Granskningen av koden rapporterade tre fel.
Varje påstående prövades med ett test innan något ändrades, och alla tre stämde.

* **Ett containerjobb kunde starta utanför sitt underhållsfönster (D-220). Stämde, och värre än det
  beskrevs.** Planeraren gjorde jobbet i containerns egen ring, men när jobbet godkändes "till nästa
  fönster" letade appen upp Docker-värdens ring. En Docker-värd har aldrig någon egen ring, så varje
  sådant jobb körde genast. Samma fel fanns för en maskin som flyttats ur sin ring, en ring som tagits
  bort, ett schemalagt skripts jobb och "nästa fönster" på en maskin utan ring. Nu sparas ringen som
  jobbet planerades i på jobbet självt och används vid godkännandet; finns inget fönster vägras "nästa
  fönster" i stället för att jobbet körs genast.
* **En återläsning av appens egen databas kunde förstöra en fungerande databas (D-221). Stämde.**
  Skriptet stoppade appen och tog bort databasen innan säkerhetskopian lästs in. En kopia vars
  innehållsförteckning gick att läsa men vars data var avklippt lämnade appen stoppad och utan data;
  det visades i installationstestet med det gamla skriptet. Nu läses kopian in i en ny databas bredvid
  medan appen kör, de två byter namn, och den gamla tas bort först när appens egen kontroll säger ok;
  annars går appen tillbaka till den gamla. Provat på riktigt på labbets appmaskin med fem fall, efter en
  ögonblicksbild som maskinen sedan återställdes till. Självuppdateringens återställning prövades mot
  samma resonemang och höll: den tar aldrig bort databasen.
* **Ett avbrutet jobb kunde skriva över ett jobb som redan startat (D-222). Stämde.** Avbrytningen
  läste jobbets läge och skrev sedan "avbrutet" utan villkor. I ett test där avbrytningens skrivning
  hölls tillbaka tills jobbet tagit sin ögonblicksbild och installerat uppdateringarna avbröts jobbet
  ändå, och hälsokontrollen och återställningen hoppades över. Nu är varje lägesändring för ett jobb och
  ett steg villkorad i samma SQL sats, och en avbrytning som kommer för sent säger att jobbet kör klart
  med sin kontroll och sin återställning.
* **Texterna lovade mer än appen vet.** Granskningen påpekade att alla 126 versioner i den inspelade
  körningen spärrades efter återställningen, och att appen inte vet vilket paket som orsakade felet,
  medan texterna sa att exakt den version som gick fel spärras. Appen, README och dokumenten säger nu
  att versionerna i körningen spärras, att nyare erbjuds som vanligt och att appen inte vet vilket paket
  det var; att en container rullas tillbaka till förra avbildningen och dess inställningar, men inte
  data i volymer, står nu överallt där det beskrivs.

Granskningen av gränssnittet gav jobbsidan högst betyg, eftersom den säger slutsatsen först och
detaljerna när man vill. Samma princip infördes på statussidan, väggvyn, översikten och maskinsidan
(punkt 60, D-223): en maskin som rullats tillbaka och klarat sin kontroll igen är frisk, och det sägs
först; att en uppdatering rullades tillbaka sägs efter. Långa skäl blev en kort mening med hela texten
ett klick bort, och väggvyn visar bara korta meningar med större text. Nattemat fick lite mer skillnad
mellan bakgrund, paneler och den svagare texten, dialogen med väntande uppdateringar blev nästan lika
bred som sidan, planen samlar dagar utan något planerat på en rad, och certifikatsidan visar
utgångsdatum, namn och utfärdare först med de tekniska detaljerna under en rubrik man öppnar.

### Under avslutet (punkt 62, session 9)

* **Den egna granskaren hittade fem saker (D-225).** Att gå tillbaka i återläsningen kunde avbrytas av ett
  andra Ctrl-C eller en tappad SSH session, så att appen stod stoppad; en återläsning gick aldrig att göra när
  databasen saknades helt, vilket är just vad det gamla skriptet lämnade efter sig; skriptet kapade appens egna
  anslutningar när det tog bort en gammal kopia; ett jobb som pågick när säkerhetskopian togs fortsatte genast
  efter en återläsning, och en återläsning kunde kapa ett jobb som körde; och jobbmotorn kunde ta över ett jobb
  som den själv fortfarande körde om dess lån hade gått ut, så att samma steg kördes två gånger. Det sista fanns
  på `main` sedan länge. Alla fem rättades med tester, och installationstestet visade att skriptet före
  granskningen fallerar på dem.
* **Granskaren kunde inte ta bort sin egen provfil.** Behörighetskontrollen stoppade den. Filen ligger kvar
  utanför git och togs inte med i någon commit eller testkörning; ägaren tar bort den.
* **Stillbilderna visade två formuleringar som inte stämde.** Ett skript som fallerat sades ha "failed to
  install", och rubriken "Healthy" på väggvyn gällde också en maskin som bara är listad. Båda rättades, och
  grinden kördes igen.
* **lab-win startade i Windows återställningsskärm.** Ögonblicksbilden har inget minnesinnehåll, så för
  Windows ser starten ut som efter en krasch. Tidigare återställningar hade startat som vanligt. Skärmen
  lästes genom Proxmox och "Continue" valdes med Enter; sedan startade Windows. Det står nu i
  `docs/lab.md`.
* **Appen glömmer sina egna ögonblicksbilder när labbets appmaskin återställs.** Varje gång `lab-app`
  rullades tillbaka till sin `before-test` försvann uppgiften om de ögonblicksbilder som jobben tagit på
  de andra maskinerna, så de ligger kvar. Det gäller bara labbet, och `docs/lab.md` säger nu hur de tas
  bort för hand.

### Den andra granskningen utifrån (punkt 63 till 67, session 10)

Den 28 november lät ägaren ChatGPT granska koden på `main` vid b7083fc en gång till, utan att köra den, mot sex
löften som produkten ger: inget ändras på en maskin utan ett skyddsnät först, och en hälsokontroll som fallerar leder
till en återställning och en ny kontroll; inget jobb körs utanför det fönster det planerades för; ett jobb som avbryts,
startas om eller fallerar halvvägs slutar alltid i ett känt läge; inget nås utan inloggning, och hemligheter syns
aldrig i loggar, mejl, exporter eller kommandorader; att läsa tillbaka eller uppdatera appen lämnar den aldrig utan en
fungerande databas; demon kan inte nå eller ändra något riktigt. Granskningen rapporterade sexton fel och fyra saker som
skulle skrivas ner i stället för att rättas. Varje påstående prövades med ett test, eller genom att läsa koden, innan
något ändrades. Alla tjugo stämde. Kolumnen längst till höger säger om rättelsen har körts på riktigt eller bara är
visad i tester.

| Påstående | Stämde | Vad som gjordes | På riktigt eller bara provat |
| --- | --- | --- | --- |
| 63 a: en motor som dör efter att en misslyckad ögonblicksbild sparats kunde låta nästa motor installera utan skyddsnät, och en misslyckad installation kunde hoppa över återställningen | ja | ett misslyckat steg och följden av det skrivs i en och samma transaktion, och en sista vakt vägrar första ändringen utan ett sparat skyddsnät (D-226) | i labbet: en låst maskin vägrade ögonblicksbilden och jobbet slutade innan något ändrades; motorn som dör är visad i tester |
| 63 b: en containeruppdatering "i nästa fönster" fick inga tidsgränser och kördes genast | ja | containerns egen ring och båda gränserna, annars vägras begäran | bara i tester |
| 63 c: ett jobb som startade strax före fönstrets slut, eller fortsatte nästa dag, började installera efter fönstret | ja | fönstret kontrolleras igen före skyddsnätet och första ändringen, också efter en omstart | i labbet: appen frystes när motorn tog jobbet och tinades efter fönstret, och jobbet avbröts innan något ändrades; omstarten nästa dag är visad i tester |
| 63 d: en maskin som länkades om under ett jobb kunde rullas tillbaka över fel gäst | ja, och värre: en annan gästs backup lästes tillbaka | återställningen jämför skyddsnätets gäst med länken, och länk, anslutning och zon ändras inte under ett aktivt jobb | bara i tester |
| 63 e: att ta bort en maskin under ett jobb tog med jobbet och skyddsnätets post | ja | vägras, med radlås så att inget jobb hinner göras emellan | bara i tester, med riktiga lås i Postgres |
| 63 f: en kommandokontroll för en container kördes aldrig men räknades som godkänd | ja | vägras när den skapas, och en sparad stoppar förkontrollen | bara i tester |
| 63 g: ett väntande jobb utan sparad ring godkändes för dagens ring | ja | "nästa fönster" vägras för ett sådant jobb | bara i tester |
| 64 a: återläsningens sista titt på jobben kunde missa ett jobb som togs strax före stoppet, och ett fel räknades som noll | ja | appen stoppas före den sista titten, och ett fel stoppar återläsningen (D-227) | i installationstestet och på labbets appmaskin, med ögonblicket framkallat |
| 64 b: en krasch mellan två namnbyten lämnade ingen databas med appens namn | ja | båda namnbytena i en transaktion, en återläsning i taget, båda kopiorna kvar när vägen tillbaka misslyckas, och nästa körning säger vad den hittade | i installationstestet och på labbets appmaskin, med kraschen framkallad |
| 64 c: uppdateringen för hand sa att den lyckats fast appens egen kontroll fallerade | ja | godtas bara med rätt commit och godkänd egen kontroll, annars kommandona för att gå tillbaka | i labbet godtogs varje driftsättning så; felfallen bara med låtsade program |
| 64 d: självuppdateringens besked saknade jobbets id, så jobbet väntade en timme | ja | varje besked bär jobbets id | bara i ett test |
| 65 a: installationsnyckeln skrevs i loggen | ja | loggen säger bara var den finns (D-228) | på riktigt: den riktiga servern startades och hela dess utskrift lästes |
| 65 b: en hälsokontrolls adress med lösenord eller signatur hamnade hel i granskningsloggen och jobbloggen | ja | adressen visas utan användardel och med frågevärdena ersatta, överallt | bara i tester, mot en riktig lokal webbserver |
| 65 c: en kommandokontroll kunde skapas utan en färsk kod | ja | hälsokontroller kräver en färsk kod; alla andra vägar gicks igenom | bara i tester |
| 65 d: en inloggning som började före den andra faktorn kunde ge en session med bara lösenordet | ja | sessionen görs först efter en ny, låst läsning av kontot | bara i tester |
| 65 e: demons kommandorad kunde ändra en riktig databas | ja | varje kommando vägras i demoläget innan en databas öppnas | på riktigt i demons avbild |
| 66 a: en omstart som redan skickats kan skickas igen av nästa motor | ja | nedskrivet; den enda ändringen: en motor som tappat jobbet slutar driva det (D-229) | ett test visar två omstarter |
| 66 b: självuppdateringen har två vägar tillbaka som inte fungerar av sig själva | ja | nedskrivet, med kommandona för hand, och märkt som ett försök | genom att läsa koden |
| 66 c: Windowshjälparen installeras utan skyddsnät | ja | nedskrivet; planen och dialogen säger det nu | genom att läsa koden |
| 66 d: två avsiktliga undantag gör det ovillkorliga löftet osant | ja | löftet säger nu exakt vad som gäller, i appen, båda README och bidraget | genom att läsa koden, och ett test |

Sessionens egen granskare (en separat Claude Opus 5.5) läste sedan allt som ändrats mot samma sex löften och hittade
tre fel till, alla rättade med tester (D-230): en självuppdatering som rullats tillbaka för hand enligt de nya
anvisningarna lämnade över samma version igen; en nyckel som flyttades till en annan zon eller byttes under ett aktivt
jobb fick jobbets omstart och återställning att misslyckas; och i återläsningens sista titt räknades ett misslyckat
svar på frågan "finns databasen" fortfarande som "inga jobb". En fjärde, mycket ovanlig sak skrevs ner som begränsning 6.

### Kända begränsningar (punkt 66, session 10)

Den andra granskningen utifrån pekade också på fem saker som skrevs ner i stället för att rättas, eftersom en
riktig rättelse är en större ändring än vad som är säkert så nära inlämningen. Listan på engelska, med vad som
syns och vad man gör, finns i `docs/known-limitations.md`. Löftet om skyddsnät lyder nu exakt så här:
uppdateringar ändrar aldrig en maskin utan ett kontrollerat skyddsnät, och en hälsokontroll som fallerar
efteråt leder till en återställning och en ny kontroll. Löftet om fönster: inget jobb börjar ändra en maskin
utanför sitt fönster, och ett jobb som har börjat får avsluta sin kedja.

1. **En handling som redan skickats till en maskin går inte att ta tillbaka.** Om appen dör efter att den
   skickat en omstart, en installation eller en ögonblicksbild men innan den sparat att den gjort det, tar
   nästa körning om steget, och maskinen kan startas om två gånger. Ovanligt i ett hem: fönstret är några
   sekunder per jobb. Jobbets sida säger då "continuing (attempt 2)". Ett test visar att det blir två
   omstarter. Den enda ändringen som gjordes: en motor som märker att en annan har tagit över jobbet slutar
   driva det direkt. En riktig rättelse kräver ett id för varje handling och en kontroll vid övertagandet.
2. **Självuppdateringen har två vägar tillbaka som inte fungerar av sig själva, och är märkt som ett försök.**
   Om en ny version gör databasen oläslig för den förra versionen kan den förra versionen inte läsa
   anslutningen till Proxmox och kan inte be om återställningen. Och om uppdaterarens kontroll utifrån klarar
   sig men jobbets egen kontroll en stund senare fallerar, ber ingen om återställningen. I båda fallen finns
   ögonblicksbilden kvar i en vecka, jobbet säger vad den heter, och man rullar tillbaka för hand i Proxmox
   (`qm rollback <vmid> liminal_self_<id>` och `qm start <vmid>`). Uppdateringen för hand påverkas inte.
3. **Installationen av Windowshjälparen har inget skyddsnät.** Den skriver hjälparens mapp och dess schemalagda
   uppgift utan ögonblicksbild, säkerhetskopia eller återställning. Dialogen och jobbets plan säger det nu
   innan den körs. Om något går fel installerar man igen eller kör `uninstall.ps1`.
4. **Ett skript eller en installation på en maskin som inte kan få något skyddsnät körs utan, när ägaren har
   tillåtit det.** Bara efter att ägaren godkänt just det jobbet, eller tillåtit det i schemat, med en text som
   säger att inget skyddsnät finns. Uppdateringar gör aldrig så.
5. **En domänkontrollant som har andra domänkontrollanter bredvid sig rullas inte tillbaka av sig själv.** Det
   är avsiktligt, eftersom en ögonblicksbild av en domänkontrollant bredvid andra kan förstöra domänen (USN
   rollback). Jobbet stannar, ägaren får ett mejl direkt och väljer själv. Det är bara provat mot
   låtsasvärlden.
6. **En återläsning som går tillbaka tar bort den återlästa kopian, även om ett jobb hann starta i den.** Hittat
   av sessionens egen granskare, och så var det redan före. Det kräver att återläsningen misslyckas just när ett
   fönster är öppet och appen hinner starta ett jobb under de minuter den kör på kopian, vilket är mycket
   ovanligt. Råd: läs tillbaka när inget fönster är öppet, och titta efteråt i Proxmox efter en ögonblicksbild
   `liminal_...` som appen inte känner till.

## Vad som fortfarande bara är provat mot låtsasvärlden

Den fullständiga och ärliga listan finns i `docs/verification-log.md`. Efter session 4 hade alla
fem scenarierna i `docs/first-real-test.md` körts på riktiga maskiner i labbet. Session 5 lade
till, på riktigt i samma labb: planeraren som gör och kör jobb själv i ett fönster, med och utan
godkännande; en backup med vzdump som skyddsnät och en riktig återställning från den; Docker med
en bra och en trasig uppdatering av både en vanlig container och en tjänst i ett compose-projekt;
en LXC-container med ögonblicksbild och återställning; en borttagning av en ögonblicksbild som
misslyckas och syns på översikten, och som lyckas när låset är borta; sårbarhetsbevakningens
hämtningar från NVD och CISA; och rapporter som en riktig språkmodell skrev, en kastad och en
behållen. Session 6 lade till, på riktigt: statussidan med fyra olika skäl; appens skanning av sin
egen avbild; säkerhetskopiornas status lästa från en riktig Proxmox Backup Server, med en riktig
säkerhetskopia och verifiering; statusflödena från GitHub och Cloudflare; och ntfy som kanal för
en riktig händelse. Session 7 lade till, på riktigt: vilka CVE väntande uppdateringar rättar,
från Debians tracker och Microsofts uppdateringsguide; certifikat som snart går ut; PowerShellskript
genom hjälparen med en hemlighet, och ett som fallerade och rullades tillbaka; att känna igen en
installation med ett registervärde eller ett kommando; paketinstallationer på Linux med en riktig
ögonblicksbild; Ubuntu 24.04 med apt och AlmaLinux 9 med dnf, med en bra patchning och en
återställning var; Proxmox Backup Server som lagring för skyddsnätet, med en riktig återläsning av
en gäst som inte kan ta ögonblicksbilder; en säkerhetskopia som inte klarade kontrollen och en
backupserver som inte svarar; och vad som är installerat var, läst ur dpkg, rpm och registret i
Windows. Session 8 lade till, på riktigt: hela scenario B på film; planen för 14 dagar och ett riktigt
underhållsfönster där planeraren gjorde det planen visade; morgonbrevet; en andra faktor med koder
uträknade som en autentiseringsapp gör, frågan om koden före en farlig handling, och fel lösenord från
en annan maskin i labbet som inte stängde ute ägarens webbläsare; och att appen uppdaterar sig själv
från en versionstagg, en gång bra och en gång tillbakarullad av Proxmox. Session 9 lade till, på riktigt:
återläsningen av appens egen databas på labbets appmaskin, med fem fall (en avklippt kopia, en kopia från en
nyare version, en kopia som appen inte kan starta på, en återläsning som avbryts och en bra kopia), med en
ögonblicksbild före och maskinen återställd efteråt. Session 10 lade till, på riktigt: en uppdatering vars
ögonblicksbild Proxmox vägrade, som slutade innan något ändrats; ett jobb godkänt för ett fönster som stängde
före dess första ändring, som avbröts utan att röra maskinen; återläsningens nya skydd på labbets appmaskin,
med varje ögonblick framkallat; uppdateringen för hand som bara godtas med rätt commit och en godkänd egen
kontroll; och demons kommandorad som vägrar allt. Det som fortfarande bara är provat mot låtsasvärlden:

* Proxmox: kluster, och en Proxmox VE-nod vars API inte svarar (backupserverns gjorde det på riktigt).
* Flera domänkontrollanter i samma domän.
* Discord som kanal: bara mot låtsade svar i testerna; inget skickades till Discord.
* En statussida från Statuspage som ägaren lägger till själv: bara mot en låtsasserver; GitHub och
  Cloudflare hämtades på riktigt.
* Ubuntus säkerhetsmeddelanden i sårbarhetsbevakningen: bara mot inspelade svar, eftersom ingen
  Ubuntugäst fanns i labbet när modulen kördes.
* Windows: händelseloggar i logganalysen, och Windows Server 2019 och 2022 (labbet körde 2025).
* Linux: Fedora och RHEL själva (dnf kördes på AlmaLinux 9).
* Rapporterna och loggmodulen med en språkmodell som tjänst på internet (OpenAI-kompatibel
  eller Anthropic): bara mot låtsasservrar i testerna, ingen nyckel har använts.
* E-post bara mot en e-postfångare, aldrig mot en riktig brevlåda.
* Den andra faktorn med en riktig telefon: QR koden har inte skannats av någon telefon; koderna räknades
  ut ur nyckeln på arbetsstationen, som en autentiseringsapp gör.
* Självuppdateringen när Proxmox inte svarar efter en misslyckad uppdatering, med en databas utanför den
  virtuella maskinen, med signerade versionstaggar, och i en installation som inte är en gäst i Proxmox:
  bara i testerna.
* Den publika demon på en riktig server, bakom en riktig proxy med TLS och nåbar från internet: den
  kördes bara på arbetsstationen, bakom 127.0.0.1.
* Rättelserna av session 9 för fönster och samtidighet: att ett godkänt jobb väntar på fönstret i den
  ring det planerades i, och att två som skriver samtidigt aldrig båda vinner. De är visade i testerna,
  med låtsasmaskiner och med kapplöpningar som framkallas med flit; i labbet körde bara grinden, som
  inte prövar dem särskilt.
* Rättelserna av session 10 som inte kördes i labbet: en motor som dör mellan två skrivningar, en maskin som
  länkas om, flyttas eller tas bort under sitt jobb, en nyckel som flyttas under ett jobb, en kommandokontroll
  för en container, godkännandet av ett jobb utan sparad ring, en adress med lösenord i en hälsokontroll och en
  inloggning som började innan den andra faktorn slogs på. De är visade i tester, med kapplöpningarna
  framkallade med flit.

Appens översikt nämner de flesta av dem under "Built, not yet tried on a real machine". Etiketten "Verified
only against fakes" på enskilda Windowsvägar togs bort när de vägarna kördes på riktigt.
