# Skärmbilder: demodata, tillfälliga

**Det här är demodata.** Bilderna togs 24 november 2026 i utvecklingsmiljön på
ägarens arbetsstation, inte i hans hemmalabb. De är platshållare tills ägaren har
egna bilder från det första riktiga testet (`docs/first-real-test.md`).

Data i bilderna kommer från två håll:

* **Låtsashemmalabbet** (adresser som börjar med `fake:`): Proxmox-noden `pve` och
  gästerna `pbs`, `docker01`, `dc01`, `app01` och `web-lab` finns bara i minnet hos
  utvecklingsservern. Deras uppdateringar, ögonblicksbilder och loggar är påhittade
  för demonstrationen.
* **Testmaskinerna i utvecklingsmiljön**: `it19-debian` och `debian-dev` är en Debian
  13-container med SSH, `it19-dind` och `dind-dev` en Docker i Docker-container med
  SSH. De kör på arbetsstationen. Jobben mot dem är riktiga körningar mot riktiga
  program, men maskinerna är testcontainrar, inte ägarens servrar.

| Fil (ljus och mörk) | Vad den visar | Riktigt eller låtsas |
| --- | --- | --- |
| `overview-*.png` | Översikten: omdömet, nästa steg, aktivitetsremsan för 14 dagar, loggmodulens kort, inventeringen. | Blandat: låtsashemmalabbet och testmaskinerna. |
| `job-succeeded-*.png` | Ett lyckat patchjobb på `it19-debian`: 8 riktiga Debian-paket installerade med `apt-get dist-upgrade`, friskt efteråt. | Installationen och hälsokontrollen är riktiga; ögonblicksbilden togs av låtsas-Proxmox. |
| `job-rolled-back-*.png` | Ett patchjobb på `web-lab` vars uppdatering stoppar nginx, så att jobbet rullar tillbaka till ögonblicksbilden. | Låtsas: hela förloppet i låtsashemmalabbet. |
| `job-rolled-back-container-*.png` | En containeruppdatering av `demo-broken` där den nya avbilden inte startar, så att den förra avbilden och konfigurationen läggs tillbaka. | Riktigt: riktig Docker, riktiga avbilder från Docker Hub, i testvärden. |
| `findings-*.png` | Fynd: sårbarheter från Trivy, säkerhetsuppdateringar för värdar och fynd från loggmodulen. | Trivys fynd är riktiga skanningar av avbilderna i testvärden; värdarnas fynd kommer både från låtsashemmalabbet och från testmaskinen; loggfynden är riktiga analyser av demotexter. |
| `rings-*.png` | Ringar och policy för alla maskiner och containrar. | Blandat. |
| `log-analysis-*.png` | Loggmodulen med modellen qwen2.5:14b på ägarens nätverk. | Modellen och analyserna är riktiga; loggarna den läste är demotexter. |
| `preflight-it19-debian-*.png` | Förkontrollen av `it19-debian`: allt klart utom att en container inte kan startas om. | Maskinens del är riktig; Proxmox-delen är låtsas. |

Innan bilderna publiceras: de visar användarnamnet i utvecklingsmiljön och
adressen till ägarens modellserver på hemmanätverket (`192.168.1.100`).

Ta om bilderna, med utvecklingsservern igång (`npm run dev`):

```sh
node scripts/shoot.mjs docs/competition/screens overview findings rings logs --theme both
```

Jobbsidor tas med `job:<jobbets id>:<filnamn>`, förkontrollen med
`preflight:<maskinens namn>`.
