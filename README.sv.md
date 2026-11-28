# Liminal Homelab

[English](README.md)

Liminal Homelab håller maskinerna i ditt hemmalabb uppdaterade utan att du behöver vakta dem:
virtuella maskiner och LXC-containrar i Proxmox, Linux- och Windowsgäster, Dockercontainrar.
Uppdateringar ändrar aldrig en maskin utan ett kontrollerat skyddsnät: först en ögonblicksbild eller
en kontrollerad säkerhetskopia, sedan en kontroll av maskinen efteråt, och om kontrollen misslyckas
rullar appen själv tillbaka maskinen och håller inne de versioner som ingick i körningen som
misslyckades. Ett skript eller en installation på en maskin som inte kan få något skyddsnät körs bara
efter att du har godkänt att det körs utan, och en domänkontrollant som har andra domänkontrollanter
bredvid sig rullas inte tillbaka av sig själv. Det appen inte lovar:
[docs/known-limitations.md](docs/known-limitations.md) (på engelska).

![En riktig återställning på en Proxmoxnod i labbet: 126 uppdateringar installeras, hälsokontrollen fallerar, den virtuella maskinen rullas tillbaka till sin ögonblicksbild och kontrolleras igen](docs/competition/screens/real/B7-rollback-night.gif)

*Inspelat på en riktig Proxmox VE 9-nod (labbet, [docs/lab.md](docs/lab.md)): en virtuell maskin med
Debian 13 får 126 uppdateringar och en omstart, en hälsokontroll som fallerar med flit, och appen
rullar tillbaka maskinen till ögonblicksbilden den tog först och kontrollerar den igen. Uppsnabbat: en
bild för var fjärde sekund av ett jobb på fyra minuter. Hela en sådan körning på film, från att kontrollen
läggs till till uppgiftslistan i Proxmox, oklippt och med svenska bildtexter: uppsnabbad till 86 sekunder,
och i dubbel hastighet på 3 minuter: [docs/competition/video](docs/competition/video/).*

![Statussidan i samma labb: ett läge per maskin och varför, problemen först](docs/competition/screens/real/R45-status-dark.png)

## Prova demon

Den riktiga appen mot ett låtsashem, utan något att ställa in och utan någon anslutning utåt. Du
behöver Docker:

```sh
git clone https://github.com/lundstream/Liminal-homelab
cd Liminal-homelab
docker compose -f docker-compose.demo.yml up --build
```

Öppna <http://localhost:8080/> och logga in som `demo` med lösenordet `demo`. Tryck på *Patch* vid
`web-lab` under *Machines*, sedan *Patch now*, och se uppdateringen fallera hälsokontrollen och rullas
tillbaka. Varje sida säger att det är demon; den kan inte riktas mot en riktig maskin och svarar bara
på din egen dator. På Windows kör du kommandona i PowerShell: från Git Bash vägrar Docker Compose
att bygga i en mapp som heter `/c/...`. Vad som finns i den och vad den vägrar:
[docs/demo.md](docs/demo.md) (på engelska). En variant som är gjord för att läggas på en egen server så att
främlingar kan prova (förberedd, inte publicerad någonstans): [docs/public-demo.md](docs/public-demo.md).

## Installera på riktigt

Du behöver en Proxmox VE-nod och en egen virtuell maskin med Debian 12 eller 13 för appen (2 vCPU,
2 GB RAM, 20 GB disk). En egen maskin, eftersom den har nycklarna till allt annat
([docs/trust-model.md](docs/trust-model.md)). Appen är bara för ditt lokala nät: publicera den inte
mot internet. Som root på den maskinen (först `sudo -i` om
du loggar in som en annan användare):

```sh
apt-get update && apt-get install -y git
git clone https://github.com/lundstream/Liminal-homelab /opt/liminal-homelab
cd /opt/liminal-homelab
./deploy/install.sh
```

Skriptet installerar Docker från Dockers eget förråd, skapar den hemliga nyckeln, ett självsignerat
certifikat och inställningarna, startar appen och skriver ut dess adress, certifikatets fingeravtryck
och en engångskod för första inloggningen. Sedan:

1. Kopiera `/etc/liminal/secret.key` till en säker plats utanför maskinen: varje inloggningsuppgift
   krypteras med den.
2. Öppna adressen, jämför webbläsarens fingeravtryck för certifikatet med det utskrivna, ange koden
   och skapa ditt konto.
3. Lägg till din Proxmoxnod med en egen API-token ([docs/setup-proxmox.md](docs/setup-proxmox.md)),
   sedan gästerna ([docs/setup-linux.md](docs/setup-linux.md), [docs/setup-windows.md](docs/setup-windows.md))
   och Dockervärdarna ([docs/setup-docker.md](docs/setup-docker.md)). Var och en får en egen SSH-nyckel;
   appen visar den publika delen som du lägger in, och testar anslutningen.
4. Tryck *Preflight* vid en maskin under *Machines*; när den säger *Ready*, tryck *Next: dry run* och läs
   planen (ingenting ändras). Lägg maskinerna i en ring under *Patching, Rings and windows* (när, hur
   länge den väntar, godkännande eller inte); utan ring uppdateras ingenting av sig självt.

För en försiktig första körning med en återställning som du själv framkallar, följ
[docs/first-real-test.md](docs/first-real-test.md). Att uppdatera appen, säkerhetskopior och var allt
finns: [docs/install.md](docs/install.md). Guiderna är på engelska.

## Att hitta rätt

Menyn har fyra delar: *Overview* (är allt i ordning, och vad hände sedan i går kväll), *Machines* (varje
maskins egen sida med allt appen vet om den, den installerade programvaran, fynden), *Patching* (planen
för de kommande 14 dagarna, jobben, scheman och ringar) och *Settings*. Tryck `/` var som helst för att
söka efter en maskin, ett paket, en CVE, ett jobb eller en inställning. Mer:
[docs/install.md](docs/install.md#finding-your-way).

## Vad ångra betyder, per sorts maskin

| Maskin | Skyddsnät före en ändring | När kontrollen fallerar efteråt |
| --- | --- | --- |
| Virtuell maskin eller LXC-container i Proxmox, på lagring som klarar ögonblicksbilder (LVM-thin, ZFS, Ceph, qcow2) | en ögonblicksbild i Proxmox utan minnesinnehåll | återställs till ögonblicksbilden, startas och kontrolleras igen |
| Virtuell maskin i Proxmox på lagring som inte klarar ögonblicksbilder (LVM-thick, råa filer) | en säkerhetskopia med vzdump, kontrollerad att den finns på lagringen | säkerhetskopian läses tillbaka, maskinen startas och kontrolleras igen |
| Windowsmaskin i Proxmox | en ögonblicksbild, som för alla virtuella maskiner; Windows Update körs genom en liten hjälpuppgift på maskinen | återställs till ögonblicksbilden |
| Dockercontainer | den förra avbildningen och containerns inställningar sparas | den förra avbildningen och inställningarna läggs tillbaka; data i volymer rullas inte tillbaka |
| En maskin som inte är en gäst i Proxmox | inget | ett uppdateringsjobb stannar innan det ändrar något |
| Själva Proxmoxnoden | | inte i den här versionen: dess uppdateringar visas men installeras inte |
| Appen själv, i en virtuell maskin i Proxmox som den når med sin egen token (på försök) | en ögonblicksbild av sin egen maskin | Proxmox rullar tillbaka maskinen på begäran av den version som fungerade ([docs/self-update.md](docs/self-update.md)); i två fall måste du rulla tillbaka för hand ([docs/known-limitations.md](docs/known-limitations.md)) |

Efter en återställning hålls de versioner inne som ingick i körningen som misslyckades, så nästa körning
försöker inte med dem igen; nyare versioner erbjuds som vanligt. Appen vet inte vilket paket som orsakade
felet: när en körning installerade 126 uppdateringar och kontrollen fallerade hålls alla 126 versioner
inne, och du kan erbjuda dem igen själv. Ögonblicksbilder tas bort 24 timmar efter ett lyckat jobb och
sparas 7 dagar efter en återställning.

## Vad som har körts på riktiga maskiner, och vad som bara har provats mot attrapper

På riktigt, på en Proxmox VE 9.2-nod i ett labb med virtuella maskiner med Debian 13, Ubuntu 24.04,
AlmaLinux 9 och Windows Server 2025: ögonblicksbilder, återställningar och att appen tar bort sina egna
ögonblicksbilder; en kontrollerad säkerhetskopia som skyddsnät och återläsning av den, också från en
Proxmox Backup Server; en LXC-container som rullats tillbaka; apt och dnf med omstart och en fallerande
hälsokontroll som rullats tillbaka; Windows Update genom hjälpuppgiften med omstart, och en återställning
efter en misslyckad installation; uppdateringar av Dockercontainrar, där en trasig rullades tillbaka;
schemaläggarens fönster, godkännanden och missade tidsgränser; schemalagda Linux- och PowerShellskript
med en hemlighet, där ett som fallerade rullades tillbaka; paketinstallationer på Linux, zip- och
wingetinstallationer på Windows, upptäckta genom ett registervärde eller ett kommando; status för
säkerhetskopior från en Proxmox Backup Server, en misslyckad kontroll och en server som inte svarar;
ntfy; rapporter skrivna av en lokal språkmodell; e-post till en uppsamlande e-postserver i labbet; vilka
CVE:er väntande uppdateringar rättar, från Debians tracker och Microsofts uppdateringsguide, med de kända
att utnyttjas; certifikat som snart går ut, lästa från en Proxmoxnod, appen själv och en adress som lagts
till för hand; vad som är installerat var, läst ur dpkg, rpm och registret i Windows; schemaläggarens
plan för 14 dagar och ett riktigt underhållsfönster som gjorde det planen visade; en andra faktor med koder
uträknade som en autentiseringsapp gör, och felaktiga lösenord från en annan adress som inte stängde ute
ägaren; att appen uppdaterar sig själv från en versionstagg, och en version som fallerade sin kontroll och
rullades tillbaka av Proxmox; återläsning av appens egen databas från en säkerhetskopia, där en avklippt
kopia, en kopia från en nyare version, en kopia som appen inte kan starta på och en återläsning som avbröts
halvvägs alla lämnade appen på sin fungerande databas. Sedan den andra granskningen utifrån: en uppdatering
vars ögonblicksbild Proxmox vägrade (maskinen var låst), som slutade innan något ändrats; ett jobb godkänt
för ett fönster som stängde före dess första ändring (appen frystes i samma ögonblick som den startade
jobbet och tinades efter fönstret), som slutade utan att ändra maskinen; och återläsningens nya skydd (ett
jobb som tas strax före stoppet, en fråga som misslyckas, två återläsningar samtidigt, maskinen som dör
mellan namnbytena, vägen tillbaka som misslyckas), varje ögonblick framkallat på labbets appmaskin.

Hittills bara mot attrapper: kluster och migrering, Fedora och RHEL själva (dnf kördes på AlmaLinux),
Windows Server 2019 och 2022, en domän med flera domänkontrollanter, e-post genom en publik leverantör,
Discord, språkmodeller i molnet, Ubuntus säkerhetsmeddelanden i sårbarhetsbevakningen (bara inspelade
svar), en Proxmoxnod vars API inte svarar, logganalysen av en virtuell maskins journal, händelseloggar i
Windows eller en riktig nods misslyckade uppgifter (modellen var riktig, loggarna påhittade), QR koden
skannad av en telefon, en självuppdatering när Proxmox inte svarar, med databasen utanför den virtuella
maskinen eller i en installation som inte är en gäst i Proxmox, signerade versionstaggar, den publika
demovarianten på en riktig server (den kördes bara på en arbetsdator), och jobbmotorns skydd mot att vänta
på fel rings fönster, mot att två ändrar ett jobb samtidigt, mot en motor som dör mellan två skrivningar och
mot en maskin som länkas om, flyttas eller tas bort under sitt jobb, och en inloggning som började innan den
andra faktorn slogs på (visade i tester, med kapplöpningarna framkallade med flit). Varje kontroll, med datum och
skärmbilder: [docs/verification-log.md](docs/verification-log.md). Appen märker själv på sin översikt
det som är byggt men inte provat.

## Moduler

Valfria funktioner, var och en påslagen under *Settings, Modules* och avstängd från början
([docs/modules.md](docs/modules.md)):

| Modul | Vad den gör |
| --- | --- |
| Software installation | paket med apt eller dnf, skript ur biblioteket, zippaket och wingetinstallationer, versionerade, på schema, i samma skyddskedja |
| Vulnerability watch | nya CVE:er varje vecka och de som är kända att utnyttjas (NVD och CISA), de CVE:er som finns på dina maskiner, och vilka CVE:er varje väntande uppdatering rättar (Debians tracker, Ubuntus säkerhetsmeddelanden, Microsofts uppdateringsguide) med de kända att utnyttjas markerade; en ring kan låta dem slippa sina väntedagar |
| Reports | en daglig eller veckovis rapport skriven av en språkmodell du väljer, kontrollerad mening för mening mot de fakta den får använda |
| Log analysis | varningar och fel från valda maskiner, lästa av en språkmodell |
| Outside services | om GitHub och Cloudflare fungerar, från deras publika statusflöden |

En modul som behöver internet säger vilka adresser innan den slås på, och hämtar ingenting förrän du
har bekräftat varje adress.

## Säkerhetsmodell

Appen ansluter utåt; ingenting på dina maskiner ansluter till den. Varje maskin får en egen SSH-nyckel,
Proxmoxtoken får en roll med bara de rättigheter som en ögonblicksbild, en säkerhetskopia och en
återställning kräver (och i ett kluster en migrering), Windows får en lokal administratör och en hjälpuppgift, och säkerhetskopieserverns
token får bara läsa. Varje inloggningsuppgift förseglas med en nyckel som ligger utanför databasen,
appen är tänkt för en egen virtuell maskin i ditt lokala nät, och varje handling loggas med vem som
gjorde den. Inloggningen kan be om en andra faktor (koder från en autentiseringsapp); att slå på den kräver
lösenordet. Koden frågas igen före allt som lägger till eller ändrar en anslutning, sparar en hemlighet,
lägger till kod som ska köras på dina maskiner, uppdaterar appen eller stänger av den andra faktorn. De
inloggade sessionerna och varje inloggningsförsök listas. Fel lösenord bromsar främlingar utan att stänga
ute en webbläsare, eller en adress, som du har loggat in från förut; en ny webbläsare på en adress du
aldrig loggat in från kan hållas ute så länge någon fortsätter att gissa ditt lösenord. En borttappad
telefon: en återställningskod loggar in dig, och är koderna också borta stänger maskinens egen konsol av
den andra faktorn. Zoner håller isär inloggningsuppgifter om du vill det. Vad ett intrång i appen skulle
avslöja, och varför: [docs/trust-model.md](docs/trust-model.md). Har du hittat ett säkerhetsproblem?
Rapportera det i förtroende: [SECURITY.md](SECURITY.md).

## Licens

GNU Affero General Public License version 3 ([LICENSE](LICENSE)). Fri att använda hemma och på jobbet.
Betalda tillägg kan komma senare som valfria moduler för sådant som mest företag behöver; kärnan förblir
fri och öppen källkod. Med enkla ord: [docs/licensing.md](docs/licensing.md).

## Bidra

Felrapporter och idéer är välkomna som ärenden på GitHub. Hur du kör testerna och föreslår en ändring:
[CONTRIBUTING.md](CONTRIBUTING.md).

## Hur den gjordes

Hela appen, dess tester och dokumentation skrevs av en AI-modell (Claude, i Claude Code) under en
människas ledning: ägaren skrev uppdragen och fattade besluten, modellen skrev koden och körde testerna
i ett labb som ägaren lånade ut. Uppdragen finns i [docs/](docs/) (`brief.md`, `brief-amendment.md`,
`brief-continuation-1.md` till `brief-continuation-8.md`), varje designbeslut med sitt skäl i
[decisions.md](decisions.md), och berättelsen om hur den byggdes, vad som gick fel och hur det
upptäcktes, på svenska, i [docs/competition/process.md](docs/competition/process.md).
