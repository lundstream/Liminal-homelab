# Hur Liminal Homelab byggdes

Liminal Homelab (ett arbetsnamn) håller ett hemmalabb patchat utan att ägaren
behöver passa det: Proxmox, Linux, Windows Server och Docker. Allt nedan går att
spåra: tiderna kommer från `git log`, problemen från `decisions.md` (beslut D-001 och
framåt), `docs/verification-log.md` och commit-meddelandena. Ägaren skrev
uppdragen; koden, testerna och dokumentationen skrevs av Claude Opus 5.5 i Claude
Code, som också körde testerna och verifieringen.

Uppdragen finns ordagrant i repot och läses i den här ordningen: `docs/brief.md`,
`docs/brief-amendment.md`, `docs/brief-continuation-1.md`,
`docs/brief-continuation-2.md` och `docs/brief-continuation-3.md`.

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
| 23.00 | a51cb4e | Fortsättning 1 sparas. Punkt 18: standardring för nya containrar, spärr av exakt den version som rullades tillbaka, guide för första start, felsökningsinformation i jobbloggar. |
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
  versioner. Nu spärras bara exakt den version som rullades tillbaka.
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

## Vad som fortfarande bara är provat mot låtsasvärlden

Den fullständiga och ärliga listan finns sist i `docs/verification-log.md`. Det
viktigaste: allt mot Proxmox (ögonblicksbild, återställning, backup, restore) och
allt mot Windows har bara körts mot låtsasvärlden och stubbar. Det gäller också punkt
16: skript och paketinstallationer på Linux har körts på riktigt mot testcontainern,
men med en låtsad ögonblicksbild, och skript, zip och winget på Windows har bara
körts mot låtsasvärlden. Hjälparens egna funktioner för kontrollsumma, uppackning och
att hitta winget har körts på arbetsstationen, utan administratörsrättigheter och
utan att något installerades. Det är därför ägaren gör det första riktiga testet
själv, med `docs/first-real-test.md`, nu i fem scenarier.
