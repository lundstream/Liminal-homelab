# Tokenanvändning, uppmätt

Den här filen skrivs av `scripts/token-usage.ps1` och ska inte redigeras för hand.
Senast skapad: 2026-11-25 01:14. Källa: Claude Codes egna sessionsloggar på
arbetsstationen. Räknat från 2026-11-20, för sessioner som nämner `Liminal-homelab`.
Varje svar från modellen räknas en gång. Planering i chatt utanför Claude Code ingår inte.

## Per session

| Session | Start | Slut | Modell | Svar | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `40c176fb` | 2026-11-20 19:48 | 2026-11-24 20:58 | claude-opus-5-5 | 735 | 1 482 | 1 222 391 | 1 826 849 | 349 526 209 | 352 576 931 |
| `3998e776` | 2026-11-24 21:03 | 2026-11-24 22:33 | claude-opus-5-5 | 322 | 650 | 365 713 | 740 364 | 155 372 535 | 156 479 262 |

## Per dag

| Dag | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2026-11-20 | 1 346 | 1 110 966 | 1 627 963 | 295 598 745 | 298 339 020 |
| 2026-11-21 | 132 | 110 360 | 152 432 | 53 822 895 | 54 085 819 |
| 2026-11-24 | 654 | 366 778 | 786 818 | 155 477 104 | 156 631 354 |
| **Totalt** | **2 132** | **1 588 104** | **2 567 213** | **504 898 744** | **509 056 193** |

Nytt arbete (indata, utdata och skrivning till cache): 4 157 449 token.
Förklaringen av cacheläsningar finns i `tokens.md`.
