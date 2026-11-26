# Changing the product name

"Liminal" and "Liminal Homelab" are working names. Everything a user sees takes
the name from one file, so a rebrand is an edit, a test run and a rebuild. The
technical identifiers listed at the end deliberately stay as they are.

## Where the visible name comes from

`brand.json` at the repository root:

```json
{
  "name": "Liminal Homelab",
  "shortName": "Liminal",
  "vendor": "PostLiminal Systems",
  "url": "https://github.com/lundstream/Liminal-homelab",
  "mark": "brand/mark.svg",
  "favicon": "brand/favicon.svg",
  "themeColorLight": "#faf5ee",
  "themeColorDark": "#121a3a"
}
```

`mark` and `favicon` are files, with paths from the repository root (item 31). The mark is a
one-colour SVG (`currentColor`): the app draws it as a mask in the theme's `--mark` colour, so
it is moonlight at night and ink in the morning; the favicon is drawn as it is.
`web/vite.config.ts` serves both under `/brand/<file name>` and puts them in the build; the web
app refers to the mark only as `BRAND.markUrl` (`components/BrandMark.tsx`: the top bar, the
sign-in and setup pages), and `index.html` gets the favicon and the two theme colours (the
browser's bar) from the same file. `url` is also the source link the AGPL asks for
(`components/SourceNotice.tsx`). To change the mark: replace the files in `brand/`, or point
`brand.json` at others.

It feeds three consumers, and nothing else may hold the name:

| Consumer | File | Used for |
| --- | --- | --- |
| Server brand module | `server/src/brand.ts` | log banners, error messages and hints, emails, generated recovery instructions, CLI output |
| Web brand module | `web/src/brand.ts` | every UI text, `document.title` |
| Page title, favicon and theme colour in HTML | `web/vite.config.ts` replaces `%BRAND_NAME%`, `%BRAND_FAVICON%` and `%BRAND_THEME_*%` in `web/index.html`, and serves the mark and favicon | the title and icon before the app loads |
| Shell scripts | `deploy/lib/brand.sh` (sets `BRAND_NAME`, `BRAND_SHORT`, `BRAND_VENDOR`, `BRAND_URL`) | install and update script output |

`name` is the full name (page titles, email subjects, banners); `shortName` is
used in running text ("Liminal connects out to each target").

## Steps

1. Edit the values in `brand.json` (and the files `mark` and `favicon` point to).
2. Run the tests: `npm test`. The brand test (`server/src/brand.test.ts`) fails
   if the name in `brand.json` appears as a literal in user-facing source outside
   the brand modules. Before editing, run it once with the old name still in
   place; it should already pass, which proves no old literal is left behind.
3. Update prose documentation, which is written for people and uses the name as
   text: `README.md` and `docs/*.md`, except `docs/brief.md` and
   `docs/brief-amendment.md`, which are historical records and stay unchanged.
   Find the occurrences with:
   `git grep -n "Liminal" -- README.md docs ':!docs/brief*.md'`
4. Rebuild and deploy as for any update (`deploy/update.sh` on the VM). Both
   bundles embed the name at build time, so a rebuild is required.
5. Optional: rename the GitHub repository. Nothing in the code depends on its name.

No logo exists: the visual identity is plain text plus a neutral check-mark
favicon (`web/public/favicon.svg`) that does not carry the name.

## Internal identifiers that stay

These are a stable internal codename. Users do not normally see them, and
renaming them would break existing installations (environment files, paths on
the VM, database contents, cookies in browsers, labels on running containers)
for no gain. They are not renamed at a rebrand.

| Identifier | Where |
| --- | --- |
| `LIMINAL_` environment variable prefix | `.env`, `docker-compose.yml`, `server/src/config.ts` |
| `/etc/liminal/` (secret key, TLS certificate) | the VM, `docker-compose.yml`, install script |
| `/opt/liminal-homelab` install directory | install and update scripts |
| Database name, role and user `liminal`; test database `liminal_test` | Postgres, compose files |
| Compose project names `liminal-homelab`, `liminal-homelab-dev` | compose files |
| Docker image `liminal-homelab:local` | Dockerfile, compose |
| Container label `homelab.liminal.self` | compose file; Docker discovery uses it to never update its own containers |
| HTTP header `X-Liminal` | every mutating API request |
| Session cookie `liminal_session` | browsers |
| Browser storage key `liminal-theme` | browsers |
| npm package names `liminal-homelab`, `@liminal/server`, `@liminal/web` | package.json files |
| PowerShell output marker `##LIMINAL-JSON##` | Windows scripts |
| Windows helper folder and task names (item 7) | Windows targets |
| SSH key comments `liminal-...` | `authorized_keys` on targets |
| Proxmox user `liminal@pve` and role `LiminalPatch` in the docs | Proxmox nodes (owners may already have created them) |
