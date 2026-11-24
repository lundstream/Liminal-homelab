Continuation 2 for Liminal Homelab. Save this text verbatim as docs/brief-continuation-2.md before you start, then read CLAUDE.md, plan.md and decisions.md.

CONTEXT
This project is being entered in a Swedish community competition (SweClockers "Skapa med AI", deadline 30 November 2026, public vote). The entry must show the whole journey including mistakes, document token usage, and clearly list every tool and model used. The demo will be a real patch run with a real rollback on the owner's own machines, which the owner performs himself later this week. Your job in this session is to make that test and that demo as likely to succeed as possible, and to make the UI show what is happening while it happens.

The owner is away from the keyboard for this whole session. Do not ask questions. When something is unclear, take the safer reading, record the decision and its reason in decisions.md, and continue.

HARD LIMITS FOR THIS SESSION
- Do not connect to any real Proxmox node, real VM, real Windows machine or any other owner infrastructure. The only targets you may touch are the dev containers from docker-compose.dev.yml (linux-target, docker-target, mailpit) and the fake providers.
- One exception, read-only inference: the owner's LAN Ollama at 192.168.1.100, exactly as CLAUDE.md describes. Use only a model that is already present. Never pull, delete or change a model. If it is unreachable, skip that check and say so.
- Items 16 and 10 stay on hold. Do not build on them.
- No new dependencies. If an item seems to need one, solve it without, or skip that part and list it in the final report.
- All existing rules in CLAUDE.md apply: brand name only through BRAND, audit on every state-changing route, executors as the only path to providers, module boundary, redaction of job logs, features on hold are labelled and never stubbed.
- User-facing UI text stays in English. The competition documents in item 23 are in Swedish.
- Before every commit: npm run typecheck, npm test and npm run build must pass. Commit after each completed numbered item with a clear message and push to origin. Update plan.md, decisions.md and CLAUDE.md at the end of every item.

ITEM 19. Real verification with what is available locally
Goal: find the bugs that fakes hide, before the owner meets them on real machines.
1. Build and start the dev targets (compose profile "targets") and mailpit (profile "mail").
2. Run the integration tests that exist: LIMINAL_IT_SSH, LIMINAL_IT_SMTP, LIMINAL_IT_TRIVY (build the production image first if needed), and the Ollama model test under the exception above.
3. Through the real API, not through service calls: add the Linux dev target, run a dry run, then a real patch job, and follow it to the end. Add the Docker dev host, run a real container update that succeeds, then one with a deliberately broken image and confirm that the previous image and configuration come back and the version is held.
4. Trigger each mail type once against mailpit and read the result.
5. Fix every defect you find, each with a test that would have caught it.
6. Write docs/verification-log.md: for every check, what ran, against what, the date, the result, and whether it ran against a real service or a fake. End with an honest list of what is still verified only against fakes.

ITEM 20. Preflight and the first real test
Goal: the owner should know before the first real patch whether it will work, without anything being changed.
1. Add a read-only preflight for a target, as an action in Targets and an API route. It changes nothing on the target. Reuse the existing connection test where it already checks something; do not duplicate.
   - Proxmox: API reachable with pinned TLS, the token has exactly the privileges that snapshot, rollback, backup and restore will need (name each missing one), the guest's storage supports snapshots, free space, guest agent present.
   - Linux: sudo rights for the commands the patch run uses, package manager not locked, free disk space, reboot possible.
   - Windows: helper installed and its version, the transport works, the update service is available.
   - Docker: socket reachable over SSH, compose detected where used.
2. Show the result as a checklist with the existing CheckList component, each failed line saying what to change and where. Run it as a job where CLAUDE.md requires that.
3. Rewrite docs/first-real-test.md as a step-by-step guide for three scenarios on disposable machines, complete in itself with no references to other documents for required steps:
   A. A Linux VM on Proxmox: snapshot, patch, health check, success.
   B. The same VM with a deliberately failing health check, so that the automatic rollback runs. Describe a safe way to break it on purpose on a disposable VM.
   C. A Windows Server VM: helper install, patch, reboot, health check.
   For each: prerequisites, exact clicks, what the owner should see at each step, what to capture as a screenshot or recording, and what to do if it fails. State first that the owner should run the preflight and a dry run before each scenario.

ITEM 21. The job view shows the run live
Goal: a screen recording of a job should show something happening.
1. While a job is running, steps and log update without a reload, with no new dependency. The active step is clearly marked, with elapsed time per step and for the whole job.
2. Show the safety net explicitly: the snapshot or backup name and when it was taken, as its own line near the top.
3. A rollback must be unmistakable: the failed step, the rollback step and the health check after rollback read as one story, and the header says in plain words what happened and that the machine is back to its earlier state.
4. Respect prefers-reduced-motion. Keep the calm, dense style in styles.css; no decoration for its own sake. Light and dark must both work.
5. Check it in a real browser with scripts/lib/cdp.mjs against the dev Linux target and the fake homelab.

ITEM 22. The overview shows history and the log analysis
1. An activity timeline for the last 14 days on the overview, built from existing jobs and events: patches, rollbacks, held versions, new findings, approvals. One compact strip that can be read at a glance, each mark linking to its job or finding. Never rely on colour alone.
2. When the log analysis module is switched on, the overview shows a card with its latest finding and suggested action, linking to the module page. Do this through the module interface so the boundary test still passes: the module contributes the card, core does not import the module. When the module is off, nothing is shown.
3. Tests for the data behind both, and a browser check.

ITEM 23. Competition material
Create docs/competition/. Everything here must be true and traceable. Do not invent mistakes, numbers or anecdotes. In the Swedish texts, do not use dashes as punctuation; use commas, colons or rephrase.
1. process.md (Swedish): a dated timeline built from git log, what was built in each step, and a section "Det som gick fel" with real problems and how they were solved, each with its decision id from decisions.md or its commit. Include what you found and fixed in item 19.
2. verktyg.md (Swedish): every tool, model, library and service used to build and run the project, with what it was used for. Take libraries from the package files.
3. tokens.md (Swedish): the first build session (id 40c176fb, 2026-11-20 19:48 to 2026-11-21 00:28) used 1 478 input, 1 221 326 output, 1 780 395 cache write and 349 421 640 cache read tokens, 352 424 839 in total, checked with ccusage, equal to about 109 US dollars at API list price but run within a subscription. Explain briefly what cache reads are. Leave a clearly marked line for the owner to add this session's numbers.
4. screens/: screenshots taken with scripts/lib/cdp.mjs of the overview, a succeeded job, a rolled-back job, findings, rings and the log analysis page, in light and dark. These use the fake homelab, so name the files and write a README that says they are demo data. They are placeholders until the owner has real ones.
5. bidrag-utkast.md (Swedish): a draft of the entry text, at most 400 words: what it is, why it was built, how AI was used, what works today, and plainly what is on hold and what is still verified only against fakes.

FINAL REPORT
When you stop, write a report that is complete in itself: per item what was done, every defect found and fixed, what is still verified only against fakes, anything skipped and why, and a numbered list of exactly what the owner must do next, with every command written out.

Try to do it in one session but if this is too much, stop after a completed numbered item, never inside one, and say which remain.
