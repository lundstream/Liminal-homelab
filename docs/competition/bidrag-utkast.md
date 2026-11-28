# Utkast till bidragstext

*Texten som lämnas in är den som står på tävlingens egen sida; det här är utkastet i repot.*

## Liminal Homelab: patchning som tar ögonblicksbild först och backar själv

Ett hemmalabb blir sällan patchat i tid. Det är tråkigt, och rädslan för att en
uppdatering ska knäcka något gör att man skjuter upp det. Liminal Homelab är en
webbapp i en egen virtuell maskin som håller Proxmox-gäster,
Linux, Windows Server och Docker-containrar uppdaterade på egen hand, inom de
underhållsfönster jag bestämmer, medan jag sover.

Grundregeln är att en uppdatering aldrig ändrar en maskin utan skyddsnät. Före varje
uppdatering tas en ögonblicksbild i Proxmox, eller en kontrollerad backup där disken inte kan ta någon.
Efteråt körs en hälsokontroll, och om den fallerar rullar appen själv tillbaka maskinen,
kontrollerar den igen och mejlar mig; bara en domänkontrollant med andra bredvid sig lämnas åt mig. Versionerna som ingick i körningen spärras sedan,
så att de inte prövas igen; appen vet inte vilket paket som orsakade felet,
och nyare versioner erbjuds som vanligt. För en container läggs förra avbildningen och
dess inställningar tillbaka; data i volymer rullas inte tillbaka. Inga agenter installeras:
allt går över SSH och Proxmox API. Valfria moduler ger bland annat en sårbarhetsbevakning
och rapporter som en språkmodell på det egna nätverket skriver.

Hela appen är skriven av Claude Opus 5.5 i Claude Code. Jag skrev uppdragen och
bestämde omfattningen; AI:n skrev koden, testerna och dokumentationen och skrev ner
varje designbeslut med motivering, över 220 stycken. Uppdragen ligger
ordagrant i repot, liksom historiken, misstagen och tokenförbrukningen. Koden är
öppen under GNU AGPL v3.

Allt det här har körts på riktiga maskiner, i ett labb på en Proxmox-värd som jag lånade
ut: ögonblicksbild och återställning av Linux och Windows Server, Windows Update genom en
liten hjälpare, en backup som återställdes över en maskin och kontrollerades inifrån,
en LXC-container, Docker med en trasig avbild som rullades tillbaka, planeraren som
patchar själv i fönstret, schemalagda skript med hemligheter och programinstallation med
zip och winget. Varje fel som labbet hittade är rättat och har ett test. Ingen ändring når huvudgrenen utan att först ha klarat
en återställning i labbet. Två filmer visar en sådan körning från början till slut, utan
klipp: [den korta](video/scenario-b-kort.mp4) och [hela körningen](video/scenario-b-hela.mp4).

Ärligt om läget: kluster är bara provade mot en låtsasvärld, och patchning av själva
Proxmox-värden är inte byggd än. Två utomstående granskningar av koden hittade nitton fel,
alla rättade med tester som visar felet, och några begränsningar som står beskrivna i repot.
