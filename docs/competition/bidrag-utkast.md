# Utkast till bidragstext

*Utkast, högst 400 ord. Ägaren skriver den slutliga texten.*

## Liminal Homelab: patchning som tar ögonblicksbild först och backar själv

Ett hemmalabb blir sällan patchat i tid. Det är tråkigt, och rädslan för att en
uppdatering ska knäcka något gör att man skjuter upp det. Liminal Homelab (ett
arbetsnamn) är en webbapp i en egen virtuell maskin som håller Proxmox-gäster,
Linux, Windows Server och Docker-containrar uppdaterade på egen hand, inom de
underhållsfönster jag bestämmer, medan jag sover.

Grundregeln är att inget ändras utan skyddsnät. Före varje uppdatering tas en
ögonblicksbild i Proxmox, eller en kontrollerad backup där disken inte kan ta någon.
Efteråt körs en hälsokontroll, och om den fallerar rullar appen själv tillbaka maskinen,
kontrollerar den igen och mejlar mig. Exakt den version som gick fel spärras; nyare
versioner erbjuds som vanligt. Inga agenter installeras: allt går över SSH och Proxmox
API. Bland de valfria modulerna *(rättat 27 nov: var "Två valfria moduler"; de är nu fem)* finns en sårbarhetsbevakning med NVD och CISA, och rapporter som en
språkmodell på det egna nätverket skriver, där koden kastar varje rapport som nämner en
siffra, en maskin eller en CVE som appen inte gav den.

Hela appen är skriven av Claude Opus 5.5 i Claude Code. Jag skrev uppdragen och
bestämde omfattningen; AI:n skrev koden, testerna och dokumentationen, körde testerna
och skrev ner varje designbeslut med motivering, 219 stycken *(rättat 27 nov: var 193, sedan 205, sedan 213)*. Uppdragen ligger
ordagrant i repot, liksom historiken, misstagen och tokenförbrukningen. Koden blir
öppen under GNU AGPL v3.

Allt det här har körts på riktiga maskiner, i ett labb på en Proxmox-värd som jag lånade
ut: ögonblicksbild och återställning av Linux och Windows Server, Windows Update genom en
liten hjälpare, en backup som återställdes över en maskin och kontrollerades inifrån,
en LXC-container, Docker med en trasig avbild som rullades tillbaka, planeraren som
patchar själv i fönstret, schemalagda skript med hemligheter och programinstallation med
zip och winget. Varje fel som labbet hittade, och det var många som låtsasvärlden hade
dolt, är rättat och har ett test. Ingen ändring når huvudgrenen utan att först ha klarat
en återställning i labbet.

Ärligt om läget: kluster är *(rättat 27 nov: säkerhetskopiornas status läses nu på riktigt från en Proxmox Backup Server)* *(rättat 27 nov igen: PowerShellskript genom hjälparen och Proxmox Backup Server som lagring för skyddsnätet har nu körts på riktigt i labbet och är struket här)*
bara provade mot en låtsasvärld, och patchning av själva Proxmox-värden är inte byggd än.

> **ÄGAREN FYLLER I:** hur det första riktiga testet gick, med länk till inspelningen.
