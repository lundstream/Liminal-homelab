# Design: the night and the morning

The app takes on the product's identity from its website (item 31). The idea: the product
patches at night and you read about it in the morning, so the dark theme is the night and the
light theme is the morning. What did not change: the dense, calm layout, the status-first
overview, words and shapes beside every colour (no state is shown by colour alone), nothing that
moves by itself except the live job page, `prefers-reduced-motion` respected, and the three-way
theme switch (system, light, dark).

## Where things come from

| What | Where in this repository | Source |
| --- | --- | --- |
| The mark | `brand/mark.svg`, named in `brand.json` (`mark`), drawn by `components/BrandMark.tsx` as a mask in the theme's `--mark` colour | the website's `public/logo.svg` (repository lundstream/postliminalsystems.com, branch liminal-homelab, 2c9f35e) |
| The favicon | `brand/favicon.svg` (`favicon` in `brand.json`) | the website's `public/favicon.svg` |
| Fonts | `web/public/fonts/`: Syne 700 and 800, IBM Plex Sans 400 and 600, IBM Plex Mono 400, as WOFF2, with `OFL.txt` (SIL Open Font License 1.1) | the website's `public/fonts/` |

The fonts are served by the app itself (`/fonts/...`); the page makes no request to anyone else
(the Content-Security-Policy allows only the app's own origin). Syne is for headings, the brand
name and the verdicts; IBM Plex Sans for text; IBM Plex Mono for logs, times and code.

## The palette

Night is the website's sky: background `#0F1634` (a little darker than the website's `#121A3A` since
item 60, so the panels stand out from it), panels `#1C2753`, borders `#34417C`, text `#E9ECF5`, quiet
text `#B4BAD5` (lighter since item 60, easier to read on the panels), the mark `#C9CCDA`, failure
`#FF6B4A` (the flare), healthy or restored `#7FE3C0` (the aurora). Waiting is a warm amber `#F4C56E`,
information a pale blue `#A9C1FF`. The table heads stay `#212C5B`: lighter, and the flare on them would
fall below 4.5:1. The brand's own colours (the mark, the favicon, the browser bar) are unchanged.

Morning is derived from the dawn tone `#FBE3C4` and the ink `#1A1730`, toned down so that long
tables stay easy to read: the page is a pale dawn `#FAF5EE`, panels almost white `#FFFDF9`, table
heads `#F4EBDF`, text the ink. Failure `#A9311A` and healthy `#17694F` are the flare and the aurora
made darker so they hold their contrast on light paper; links, the primary button and the mark are
a night blue `#27306A`, the night carried into the morning.

The tokens are at the top of `web/src/styles.css`. The browser's bar takes `themeColorLight` and
`themeColorDark` from `brand.json` and follows an explicit choice in the theme switch.

## Contrast

`node scripts/contrast.mjs` checks every text colour against every surface it is drawn on, in
both themes, and fails below 4.5:1 (the mark, a graphic, needs 3:1). The result for this version:

| Colour on background | Needs | Morning (light) | Night (dark) |
| --- | --- | --- | --- |
| --text on --bg | 4.5:1 | 16.01 (#1a1730 on #faf5ee) | 15.01 (#e9ecf5 on #0f1634) |
| --text on --surface | 4.5:1 | 17.09 (#1a1730 on #fffdf9) | 12.14 (#e9ecf5 on #1c2753) |
| --text on --surface-2 | 4.5:1 | 14.72 (#1a1730 on #f4ebdf) | 11.28 (#e9ecf5 on #212c5b) |
| --muted on --bg | 4.5:1 | 7.60 (#514b66 on #faf5ee) | 9.22 (#b4bad5 on #0f1634) |
| --muted on --surface | 4.5:1 | 8.11 (#514b66 on #fffdf9) | 7.46 (#b4bad5 on #1c2753) |
| --muted on --surface-2 | 4.5:1 | 6.98 (#514b66 on #f4ebdf) | 6.93 (#b4bad5 on #212c5b) |
| --faint on --bg | 4.5:1 | 5.75 (#635d78 on #faf5ee) | 8.36 (#aab1cf on #0f1634) |
| --faint on --surface | 4.5:1 | 6.14 (#635d78 on #fffdf9) | 6.76 (#aab1cf on #1c2753) |
| --faint on --surface-2 | 4.5:1 | 5.28 (#635d78 on #f4ebdf) | 6.28 (#aab1cf on #212c5b) |
| --accent on --bg | 4.5:1 | 11.27 (#27306a on #faf5ee) | 11.09 (#c9ccda on #0f1634) |
| --accent on --surface | 4.5:1 | 12.04 (#27306a on #fffdf9) | 8.97 (#c9ccda on #1c2753) |
| --accent on --surface-2 | 4.5:1 | 10.36 (#27306a on #f4ebdf) | 8.33 (#c9ccda on #212c5b) |
| --ok on --bg | 4.5:1 | 6.11 (#17694f on #faf5ee) | 11.52 (#7fe3c0 on #0f1634) |
| --ok on --surface | 4.5:1 | 6.52 (#17694f on #fffdf9) | 9.32 (#7fe3c0 on #1c2753) |
| --ok on --surface-2 | 4.5:1 | 5.61 (#17694f on #f4ebdf) | 8.66 (#7fe3c0 on #212c5b) |
| --warn on --bg | 4.5:1 | 6.47 (#7f4e00 on #faf5ee) | 11.02 (#f4c56e on #0f1634) |
| --warn on --surface | 4.5:1 | 6.91 (#7f4e00 on #fffdf9) | 8.92 (#f4c56e on #1c2753) |
| --warn on --surface-2 | 4.5:1 | 5.95 (#7f4e00 on #f4ebdf) | 8.29 (#f4c56e on #212c5b) |
| --bad on --bg | 4.5:1 | 6.16 (#a9311a on #faf5ee) | 6.29 (#ff6b4a on #0f1634) |
| --bad on --surface | 4.5:1 | 6.58 (#a9311a on #fffdf9) | 5.09 (#ff6b4a on #1c2753) |
| --bad on --surface-2 | 4.5:1 | 5.67 (#a9311a on #f4ebdf) | 4.73 (#ff6b4a on #212c5b) |
| --info on --bg | 4.5:1 | 7.73 (#284a95 on #faf5ee) | 9.93 (#a9c1ff on #0f1634) |
| --info on --surface | 4.5:1 | 8.26 (#284a95 on #fffdf9) | 8.03 (#a9c1ff on #1c2753) |
| --info on --surface-2 | 4.5:1 | 7.11 (#284a95 on #f4ebdf) | 7.46 (#a9c1ff on #212c5b) |
| --ok on --ok-soft | 4.5:1 | 5.66 (#17694f on #e0f1e9) | 7.86 (#7fe3c0 on #183a48) |
| --warn on --warn-soft | 4.5:1 | 5.92 (#7f4e00 on #f9ead2) | 7.53 (#f4c56e on #3a3343) |
| --bad on --bad-soft | 4.5:1 | 5.44 (#a9311a on #fbe3da) | 4.91 (#ff6b4a on #3e2340) |
| --info on --info-soft | 4.5:1 | 6.89 (#284a95 on #e3e9f6) | 6.66 (#a9c1ff on #263466) |
| --accent on --accent-soft | 4.5:1 | 9.97 (#27306a on #e7e7f3) | 7.09 (#c9ccda on #2c3768) |
| --text on --accent-soft | 4.5:1 | 14.16 (#1a1730 on #e7e7f3) | 9.59 (#e9ecf5 on #2c3768) |
| --accent-text on --accent | 4.5:1 | 12.04 (#fffdf9 on #27306a) | 10.64 (#121a3a on #c9ccda) |
| --mark on --surface | 3:1 | 12.04 (#27306a on #fffdf9) | 8.97 (#c9ccda on #1c2753) |
| --mark on --bg | 3:1 | 11.27 (#27306a on #faf5ee) | 11.09 (#c9ccda on #0f1634) |

all 66 pairs pass

The lowest text contrast is 4.73:1 (the flare on the night's table head); the morning's lowest is
5.28:1 (the faint text on its table head).

## Checked on the lab

Every page (16, with the job pages of a succeeded, a rolled-back and a rolled-back container job)
in both themes at 1360 and 390 px, on lab-app with the lab's real data, in headless Edge
(`node scripts/lab-promises.mjs identity-check`): no console errors and no sideways scroll. The
first run found the overview and the report page too wide at 390 px: a Proxmox task id and a backup
volume name have no space to break at. Both now break such words (`overflow-wrap: anywhere`).
