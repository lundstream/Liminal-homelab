// The facts of a report (item 33), written by the app from its own data: what was patched, what
// was rolled back and why, what waits for the owner, and (when the vulnerability watch is on)
// what is unpatched. Each fact is one sentence with the machines and CVEs in it and the page where
// it can be checked. The model is given these and nothing else.
import type { KnownFinding, ModuleApi, PeriodJob, PeriodSummary } from '../api';
import type { Fact, SectionKey } from './check';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const who = (j: { target: string; subject: string }) => (j.subject ? `${j.subject} on ${j.target}` : j.target);
const SEV_RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };

export interface ReportFacts { facts: Fact[]; known: string[]; counts: Record<SectionKey, number>; vulnWatch: boolean }

export async function buildFacts(api: ModuleApi, from: Date, to: Date): Promise<ReportFacts> {
  const p: PeriodSummary = await api.summary.period(from, to);
  const facts: Fact[] = [];
  const add = (section: SectionKey, text: string, link: string, machines: string[], cves: string[] = []) => {
    facts.push({ id: `F${facts.length + 1}`, section, text, link, machines: [...new Set(machines.filter(Boolean))], cves });
  };
  const job = (section: SectionKey, j: PeriodJob) => add(section, `${who(j)}: ${j.summary} (finished ${when(j.finishedAt)}).`, j.link, [j.target, j.subject]);

  for (const j of p.patched) job('patched', j);
  for (const j of p.rolledBack) job('rolled_back', j);
  for (const j of p.failedOrStopped) job('waiting', j);
  for (const w of p.awaitingApproval) add('waiting', `${who(w)}: a job waits for your approval since ${when(w.since)}.`, w.link, [w.target, w.subject]);
  for (const u of p.unreachable) add('waiting', `${u.target} cannot be reached since ${when(u.since)}.`, u.link, [u.target]);
  if (p.heldBack.length) {
    const by = new Map<string, string[]>();
    for (const h of p.heldBack) by.set(who(h), [...(by.get(who(h)) ?? []), h.subject ? 'its image' : h.name]);
    for (const [machine, items] of by) {
      const first = p.heldBack.find((h) => who(h) === machine)!;
      add('waiting', `${machine}: ${items.length} version${items.length === 1 ? ' is' : 's are'} held back after a rollback.`, first.link, [first.target, first.subject]);
    }
  }
  // The verdict's other lines (what the overview says needs the owner), without repeating the above.
  for (const a of p.attention) {
    if (/rolled back this week|not healthy after a rollback|failed or stopped this week|waiting for your approval|cannot be reached|held back after a rollback/.test(a.title)) continue;
    add('waiting', `${a.title}: ${a.detail}`, a.link, []);
  }

  const vulnWatch = api.moduleActive('vuln-watch');
  if (vulnWatch) {
    const known = await api.findings.known();
    const byCve = new Map<string, KnownFinding[]>();
    for (const f of known) if (/^CVE-\d{4}-\d{4,}$/.test(f.vulnId)) byCve.set(f.vulnId, [...(byCve.get(f.vulnId) ?? []), f]);
    // The rating the vulnerability watch's page shows (the NVD's, D-191), else the scanner's own: a
    // report must not call a CVE medium that the page beside it calls critical (found on the lab).
    const rated = (list: KnownFinding[]) => {
      const r = list.find((f) => f.rating)?.rating;
      if (r) return { severity: r.severity, text: `${r.severity.toLowerCase()}${r.score != null ? ` ${r.score.toFixed(1)}` : ''}, ${r.source}`, summary: r.summary };
      const severity = list.map((f) => f.severity).sort((a, b) => SEV_RANK[b] - SEV_RANK[a])[0];
      return { severity, text: `${severity.toLowerCase()}, the scanner`, summary: '' };
    };
    const top = [...byCve].sort(([, a], [, b]) => SEV_RANK[rated(b).severity] - SEV_RANK[rated(a).severity])
      .filter(([, list]) => ['CRITICAL', 'HIGH'].includes(rated(list).severity)).slice(0, 10);
    for (const [cve, list] of top) {
      const machines = [...new Set(list.map((f) => (f.subject ? `${f.subject} on ${f.targetName}` : f.targetName)))];
      const r = rated(list);
      const fix = list.some((f) => f.pendingUpdate) ? 'a pending update or newer image is waiting' : list.some((f) => f.fixAvailable) ? 'a fixed version exists' : 'no fix is published yet';
      add('unpatched', `${cve} (${r.text}) is open on ${machines.join(', ')}; ${fix}.${r.summary ? ` What it is: ${r.summary}` : ''}`, '/m/vuln-watch', list.flatMap((f) => [f.targetName, f.subject]), [cve]);
    }
    const rest = byCve.size - top.length;
    if (rest > 0 && !top.length) add('unpatched', `${rest} CVE${rest === 1 ? ' is' : 's are'} open on your machines, none rated high or critical.`, '/m/vuln-watch', []);
    else if (rest > 0) add('unpatched', `${rest} more CVE${rest === 1 ? ' is' : 's are'} open besides the ${top.length} above.`, '/m/vuln-watch', []);
  }

  const targets = await api.targets.list();
  // A machine named in a fact's own sentence is in the data, even where the app did not list it.
  for (const f of facts) {
    for (const t of targets) if (new RegExp(`(^|[^A-Za-z0-9_-])${t.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_-])`, 'i').test(f.text)) f.machines.push(t.name);
    f.machines = [...new Set(f.machines)];
  }
  const known = [...new Set([...targets.map((t) => t.name), ...facts.flatMap((f) => f.machines)])];
  const counts = { patched: 0, rolled_back: 0, waiting: 0, unpatched: 0 } as Record<SectionKey, number>;
  for (const f of facts) counts[f.section]++;
  return { facts, known, counts, vulnWatch };
}
