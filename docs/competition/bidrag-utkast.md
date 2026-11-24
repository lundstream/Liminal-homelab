# Utkast till bidragstext

*Utkast, högst 400 ord. Ägaren skriver den slutliga texten.*

## Liminal Homelab: patchning som tar ögonblicksbild först och backar själv

Ett hemmalabb blir sällan patchat i tid. Det är tråkigt, och rädslan för att en
uppdatering ska knäcka något gör att man skjuter upp det. Liminal Homelab (ett
arbetsnamn) är en webbapp i en egen virtuell maskin som håller Proxmox-gäster,
Linux, Windows Server och Docker-containrar uppdaterade på egen hand, inom de
underhållsfönster jag bestämmer.

Grundregeln är att inget ändras utan skyddsnät. Före varje uppdatering tas en
ögonblicksbild i Proxmox, eller en kontrollerad backup. Efteråt körs en
hälsokontroll, och om den fallerar rullar appen själv tillbaka maskinen, kontrollerar
den igen och mejlar mig. Exakt den version som gick fel spärras; nyare versioner
erbjuds som vanligt. Inga agenter installeras: allt går över SSH och Proxmox API.
Sårbarheter skannas med Trivy, och en valfri modul låter en språkmodell på det egna
nätverket läsa loggarna varje dag.

Hela appen är skriven av Claude Opus 5.5 i Claude Code. Jag skrev uppdragen och
bestämde omfattningen; AI:n skrev koden, testerna och dokumentationen, körde testerna
och skrev ner varje designbeslut med motivering, 136 stycken. Uppdragen ligger
ordagrant i repot, liksom historiken, misstagen och tokenförbrukningen: första
sessionen använde 352 miljoner token, varav 349 miljoner var cacheläsningar.

Det här fungerar och är provat mot riktiga program: patchning av Linux med apt,
containeruppdateringar och automatisk återställning av en trasig container, även via
docker compose, e-post, Trivy, loggmodulen mot en lokal språkmodell och en
förkontroll som bara läser och säger exakt vad som ska ändras och var. Jobbsidan
visar körningen live och berättar en återställning i klartext. När allt kördes mot
riktiga program för första gången hittades tolv fel som låtsasvärlden hade dolt; alla
är rättade och har tester.

Ärligt om läget: allt mot Proxmox, alltså ögonblicksbild, återställning och backup,
och allt mot Windows Server har hittills bara körts mot en låtsasvärld och stubbar.
Därför gör jag själv det första riktiga testet, med en riktig patch och en riktig
återställning på egna maskiner, enligt en guide i tre scenarier. Schemalagda skript
och patchning av själva Proxmox-värden väntar tills det testet är gjort.

> **ÄGAREN FYLLER I:** hur det första riktiga testet gick, med länk till inspelningen.
