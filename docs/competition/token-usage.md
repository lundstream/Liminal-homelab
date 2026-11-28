# Tokenanvändning, uppmätt

Den här filen skrivs av `scripts/token-usage.ps1` och ska inte redigeras för hand.
Senast skapad: 2026-11-28 04:16. Källa: Claude Codes egna sessionsloggar på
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
| `6dc5f002` |  |  | 2026-11-27 02:01 | 2026-11-27 06:48 | claude-opus-5-5 | 989 | 1 994 | 730 079 | 1 457 934 | 472 934 785 | 475 124 792 |
| `agent-a590cb96da01e1493` | `6dc5f002` | Build item 50: certificate expiry watch | 2026-11-27 02:40 | 2026-11-27 03:31 | claude-opus-5-5 | 214 | 434 | 186 416 | 450 725 | 67 187 497 | 67 825 072 |
| `agent-aabf3ff3abbb4c58e` | `6dc5f002` | Build item 49: software inventory | 2026-11-27 03:59 | 2026-11-27 04:54 | claude-opus-5-5 | 203 | 412 | 214 471 | 488 286 | 66 185 378 | 66 888 547 |
| `agent-af2d6374a69e9db15` | `6dc5f002` | Independent review of next | 2026-11-27 05:46 | 2026-11-27 06:01 | claude-opus-5-5 | 77 | 156 | 76 111 | 305 584 | 14 423 587 | 14 805 438 |
| `59b4f97d` |  |  | 2026-11-27 07:32 | 2026-11-27 11:11 | claude-opus-5-5 | 812 | 1 640 | 653 096 | 1 404 812 | 400 873 865 | 402 933 413 |
| `agent-a9226dde2ae036b10` | `59b4f97d` | Item 55: sign-in hardening | 2026-11-27 07:47 | 2026-11-27 08:37 | claude-opus-5-5 | 159 | 324 | 245 303 | 465 555 | 49 427 248 | 50 138 430 |
| `agent-a49402aa9acfbd88a` | `59b4f97d` | Item 57: public demo variant | 2026-11-27 07:47 | 2026-11-27 09:12 | claude-opus-5-5 | 211 | 430 | 269 490 | 646 702 | 74 380 112 | 75 296 734 |
| `agent-acd2c79322dac7241` | `59b4f97d` | Item 58a: security review of next | 2026-11-27 09:49 | 2026-11-27 10:14 | claude-opus-5-5 | 69 | 142 | 66 875 | 308 580 | 12 032 486 | 12 408 083 |
| `agent-a9a734e1831474a2d` | `59b4f97d` | Verify README and video caption claims | 2026-11-27 09:49 | 2026-11-27 09:58 | claude-opus-5-5 | 63 | 128 | 43 572 | 229 293 | 10 533 045 | 10 806 038 |
| `afd8beab` |  |  | 2026-11-27 23:13 | 2026-11-28 01:48 | claude-opus-5-5 | 533 | 1 086 | 388 233 | 786 683 | 271 805 941 | 272 981 943 |
| `agent-a4fb5b9a2ba6aa8be` | `afd8beab` | Review session 9 changes | 2026-11-28 00:21 | 2026-11-28 00:37 | claude-opus-5-5 | 74 | 150 | 76 124 | 264 089 | 13 700 429 | 14 040 792 |
| `db8e39b2` |  |  | 2026-11-28 02:31 | 2026-11-28 04:15 | claude-opus-5-5 | 370 | 756 | 361 906 | 734 380 | 186 923 133 | 188 020 175 |
| `agent-aae3cfa5f0af20c23` | `db8e39b2` | Review session changes vs promises | 2026-11-28 03:22 | 2026-11-28 03:35 | claude-opus-5-5 | 62 | 124 | 75 849 | 284 981 | 11 599 273 | 11 960 227 |

## Per session med dess underagenter

Så räknar ccusage en session; summan ska stämma med `npx ccusage@latest session` på token när.

| Session | Underagenter | Start | Slut | Svar | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |
| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `40c176fb` | 0 | 2026-11-20 19:48 | 2026-11-24 20:58 | 735 | 1 482 | 1 222 391 | 1 826 849 | 349 526 209 | 352 576 931 |
| `3998e776` | 0 | 2026-11-24 21:03 | 2026-11-25 11:30 | 605 | 1 218 | 821 167 | 1 592 032 | 320 302 891 | 322 717 308 |
| `8cf83d04` | 1 | 2026-11-25 21:31 | 2026-11-26 03:38 | 708 | 1 424 | 594 259 | 1 145 026 | 356 112 011 | 357 852 720 |
| `5efa9355` | 3 | 2026-11-26 07:33 | 2026-11-26 22:57 | 1 397 | 2 850 | 1 015 016 | 2 389 707 | 543 217 865 | 546 625 438 |
| `8ee733ee` | 2 | 2026-11-26 23:15 | 2026-11-27 01:47 | 640 | 1 294 | 535 791 | 1 170 859 | 311 422 509 | 313 130 453 |
| `6dc5f002` | 3 | 2026-11-27 02:01 | 2026-11-27 06:48 | 1 483 | 2 996 | 1 207 077 | 2 702 529 | 620 731 247 | 624 643 849 |
| `59b4f97d` | 4 | 2026-11-27 07:32 | 2026-11-27 11:11 | 1 314 | 2 664 | 1 278 336 | 3 054 942 | 547 246 756 | 551 582 698 |
| `afd8beab` | 1 | 2026-11-27 23:13 | 2026-11-28 01:48 | 607 | 1 236 | 464 357 | 1 050 772 | 285 506 370 | 287 022 735 |
| `db8e39b2` | 1 | 2026-11-28 02:31 | 2026-11-28 04:15 | 432 | 880 | 437 755 | 1 019 361 | 198 522 406 | 199 980 402 |

## Per dag

| Dag | Indata | Utdata | Cache, skrivning | Cache, läsning | Totalt |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2026-11-20 | 1 346 | 1 110 966 | 1 627 963 | 295 598 745 | 298 339 020 |
| 2026-11-21 | 132 | 110 360 | 152 432 | 53 822 895 | 54 085 819 |
| 2026-11-24 | 654 | 366 778 | 786 818 | 155 477 104 | 156 631 354 |
| 2026-11-25 | 1 446 | 843 672 | 1 630 308 | 378 074 243 | 380 549 669 |
| 2026-11-26 | 3 914 | 1 409 179 | 3 194 108 | 758 954 408 | 763 561 609 |
| 2026-11-27 | 6 906 | 3 035 199 | 6 956 472 | 1 479 689 679 | 1 489 688 256 |
| 2026-11-28 | 1 646 | 699 995 | 1 603 976 | 410 971 190 | 413 276 807 |
| **Totalt** | **16 044** | **7 576 149** | **15 952 077** | **3 532 588 264** | **3 556 132 534** |

Nytt arbete (indata, utdata och skrivning till cache): 23 544 270 token.
Förklaringen av cacheläsningar finns i `tokens.md`.
