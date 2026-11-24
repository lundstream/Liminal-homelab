# Tokenförbrukning

Siffrorna är uppmätta med ccusage, som läser Claude Codes egna loggar på
arbetsstationen. Inget här är uppskattat.

## Session 1: själva bygget

Session `40c176fb`, från 20 november 2026 kl. 19.48 till 21 november 2026 kl. 00.28,
modell Claude Opus 5.5. Under den sessionen byggdes punkt 1 till 9, 11 till 15, 17
och 18 (`process.md`).

| Slag av token | Antal |
| --- | ---: |
| Indata (input) | 1 478 |
| Utdata (output) | 1 221 326 |
| Skrivning till cache (cache write) | 1 780 395 |
| Läsning ur cache (cache read) | 349 421 640 |
| **Totalt** | **352 424 839** |

Till API:ts listpris motsvarar det ungefär 109 amerikanska dollar. Sessionen kördes
inom ett abonnemang, så den kostnaden betalades aldrig.

## Vad cacheläsningar är

Claude Code skickar hela samtalet med varje anrop till modellen: instruktionerna, de
filer som lästs, tidigare kommandon och deras svar. Det mesta av det har modellen
redan sett i förra anropet. I stället för att behandla allt på nytt läses den redan
kända delen ur en cache. Det räknas för sig och kostar en bråkdel av vanlig indata.

Därför är cacheläsningarna så många: en session på fyra timmar och fyrtio minuter,
med ett anrop för varje steg, läser om sitt sammanhang vid varje steg. Det är inte 349 miljoner nya ord, utan samma
växande samtal läst om och om igen. Det som modellen faktiskt skrev, all kod, alla
tester och all dokumentation, är utdatan: drygt 1,2 miljoner token.

## Session 2: verifiering, förkontroll, livevy, översikt och tävlingsmaterial

Session med arbetskatalogen `3998e776-a1ac-4594-ba72-38a54c57cd81`, 24 november 2026,
modell Claude Opus 5.5. Punkt 19 till 23.

> **ÄGAREN FYLLER I:** indata ____, utdata ____, skrivning till cache ____, läsning
> ur cache ____, totalt ____, ungefär ____ dollar till listpris; tid från ____ till ____.
> Hämta siffrorna med `npx ccusage session` och ta raden för den här sessionen.
