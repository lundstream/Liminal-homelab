# Tokenanvändning, uppmätt

Den här filen skrivs av `scripts/token-usage.ps1` och ska inte redigeras för hand.
Senast skapad: 2026-11-27 06:44. Källa: Claude Codes egna sessionsloggar på
arbetsstationen. Räknat från 2026-11-20, för sessioner som nämner `Liminal-homelab`,
och för underagenter (subagents) som de sessionerna startade. Varje svar från modellen räknas
en gång. Planering i chatt utanför Claude Code ingår inte.

## Per session och underagent

En underagents namn är hela namnet på dess loggfil; kolumnen Huvudsession säger vilken session
som startade den.

| Session | Huvudsession | Uppgift | Start | Slut | Modell | Svar | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |
| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `40c176fb` |  |  | 2026-11-20 19:48 | 2026-11-24 20:58 | claude-opus-5-5 | 735 | 1 482 | 1 222 391 | 1 826 849 | 349 526 209 | 352 576 931 |
| `3998e776` |  |  | 2026-11-24 21:03 | 2026-11-25 11:30 | claude-opus-5-5 | 605 | 1 218 | 821 167 | 1 592 032 | 320 302 891 | 322 717 308 |
| `8cf83d04` |  |  | 2026-11-25 21:31 | 2026-11-26 03:38 | claude-opus-5-5 | 706 | 1 420 | 591 118 | 1 127 682 | 356 107 921 | 357 828 141 |
| `agent-a796e6abcf8e65171` | `8cf83d04` | Check WS2025 eval ISO download page | 2026-11-25 21:34 | 2026-11-25 21:34 | claude-haiku-5-5 | 2 | 4 | 3 141 | 17 344 | 4 090 | 24 579 |
| `5efa9355` |  |  | 2026-11-26 07:33 | 2026-11-26 22:57 | claude-opus-5-5 | 1 258 | 2 566 | 890 757 | 1 875 812 | 527 637 336 | 530 406 471 |
| `agent-a3963c4caeaf7ffe5` | `5efa9355` | Study SecurityDashboard repo | 2026-11-26 08:01 | 2026-11-26 08:05 | claude-opus-5-5 | 26 | 52 | 16 489 | 142 309 | 2 545 312 | 2 704 162 |
| `agent-af4728dedd3ebc58e` | `5efa9355` | Secret and PII history scan | 2026-11-26 08:01 | 2026-11-26 08:18 | claude-opus-5-5 | 68 | 140 | 63 977 | 183 968 | 7 082 396 | 7 330 481 |
| `agent-af42d1a50a5811148` | `5efa9355` | Review next-branch risky code | 2026-11-26 11:06 | 2026-11-26 11:15 | claude-opus-5-5 | 45 | 92 | 43 793 | 187 618 | 5 952 821 | 6 184 324 |
| `8ee733ee` |  |  | 2026-11-26 23:15 | 2026-11-27 01:47 | claude-opus-5-5 | 591 | 1 196 | 490 015 | 883 185 | 305 689 962 | 307 064 358 |
| `agent-a86d72646a1fd3582` | `8ee733ee` | Check official status API docs | 2026-11-27 00:45 | 2026-11-27 00:46 | claude-haiku-5-5 | 4 | 8 | 7 529 | 90 978 | 161 820 | 260 335 |
| `agent-a681e6d67b87f646b` | `8ee733ee` | Security review of next branch | 2026-11-27 01:10 | 2026-11-27 01:17 | claude-opus-5-5 | 45 | 90 | 38 247 | 196 696 | 5 570 727 | 5 805 760 |
| `6dc5f002` |  |  | 2026-11-27 02:01 | 2026-11-27 06:43 | claude-opus-5-5 | 965 | 1 946 | 702 455 | 1 425 865 | 459 970 563 | 462 100 829 |
| `agent-a590cb96da01e1493` | `6dc5f002` | Build item 50: certificate expiry watch | 2026-11-27 02:40 | 2026-11-27 03:31 | claude-opus-5-5 | 214 | 434 | 186 416 | 450 725 | 67 187 497 | 67 825 072 |
| `agent-aabf3ff3abbb4c58e` | `6dc5f002` | Build item 49: software inventory | 2026-11-27 03:59 | 2026-11-27 04:54 | claude-opus-5-5 | 203 | 412 | 214 471 | 488 286 | 66 185 378 | 66 888 547 |
| `agent-af2d6374a69e9db15` | `6dc5f002` | Independent review of next | 2026-11-27 05:46 | 2026-11-27 06:01 | claude-opus-5-5 | 77 | 156 | 76 111 | 305 584 | 14 423 587 | 14 805 438 |

## Per session med dess underagenter

Så räknar ccusage en session; summan ska stämma med `npx ccusage@latest session` på token när.

| Session | Underagenter | Start | Slut | Svar | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |
| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `40c176fb` | 0 | 2026-11-20 19:48 | 2026-11-24 20:58 | 735 | 1 482 | 1 222 391 | 1 826 849 | 349 526 209 | 352 576 931 |
| `3998e776` | 0 | 2026-11-24 21:03 | 2026-11-25 11:30 | 605 | 1 218 | 821 167 | 1 592 032 | 320 302 891 | 322 717 308 |
| `8cf83d04` | 1 | 2026-11-25 21:31 | 2026-11-26 03:38 | 708 | 1 424 | 594 259 | 1 145 026 | 356 112 011 | 357 852 720 |
| `5efa9355` | 3 | 2026-11-26 07:33 | 2026-11-26 22:57 | 1 397 | 2 850 | 1 015 016 | 2 389 707 | 543 217 865 | 546 625 438 |
| `8ee733ee` | 2 | 2026-11-26 23:15 | 2026-11-27 01:47 | 640 | 1 294 | 535 791 | 1 170 859 | 311 422 509 | 313 130 453 |
| `6dc5f002` | 3 | 2026-11-27 02:01 | 2026-11-27 06:43 | 1 459 | 2 948 | 1 179 453 | 2 670 460 | 607 767 025 | 611 619 886 |

## Per dag

| Dag | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2026-11-20 | 1 346 | 1 110 966 | 1 627 963 | 295 598 745 | 298 339 020 |
| 2026-11-21 | 132 | 110 360 | 152 432 | 53 822 895 | 54 085 819 |
| 2026-11-24 | 654 | 366 778 | 786 818 | 155 477 104 | 156 631 354 |
| 2026-11-25 | 1 446 | 843 672 | 1 630 308 | 378 074 243 | 380 549 669 |
| 2026-11-26 | 3 914 | 1 409 179 | 3 194 108 | 758 954 408 | 763 561 609 |
| 2026-11-27 | 3 724 | 1 527 122 | 3 403 304 | 846 421 115 | 851 355 265 |
| **Totalt** | **11 216** | **5 368 077** | **10 794 933** | **2 488 348 510** | **2 504 522 736** |

Nytt arbete (indata, utdata och skrivning till cache): 16 174 226 token.
Förklaringen av cacheläsningar finns i `tokens.md`.
