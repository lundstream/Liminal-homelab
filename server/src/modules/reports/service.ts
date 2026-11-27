// Writing a report (item 33): the app gathers the facts, the app's one language model writes the
// prose around them, the app checks the prose (check.ts) and keeps or drops the report. A kept
// report is shown in the app and, on a schedule, mailed through the app's mail path.
import { ModuleLlmError, type ModuleApi } from '../api';
import { checkReport, SECTION_TITLES, type Fact, type ModelReport, type SectionKey } from './check';
import { buildFacts } from './facts';

export interface ReportRecord {
  id: string;
  createdAt: string;
  from: string;
  to: string;
  trigger: 'owner' | 'schedule';
  state: 'done' | 'dropped' | 'failed';
  /** The model and how it was reached, named on every report. */
  model: string | null;
  kind: string | null;
  summary: string;
  sections: Array<{ key: SectionKey; title: string; text: string }>;
  facts: Fact[];
  /** Why it was dropped or failed. */
  problems: string[];
  attempts: number;
  mailed: boolean;
}

export interface ReportSettings {
  schedule: 'off' | 'daily' | 'weekly';
  /** 0 = Sunday, for weekly. */
  day: number;
  hour: number;
}
export const DEFAULT_SETTINGS: ReportSettings = { schedule: 'off', day: 1, hour: 7 };

export const SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    sections: {
      type: 'array',
      items: { type: 'object', properties: { key: { type: 'string', enum: ['patched', 'rolled_back', 'waiting', 'unpatched'] }, text: { type: 'string' } }, required: ['key', 'text'], additionalProperties: false },
    },
  },
  required: ['summary', 'sections'],
  additionalProperties: false,
};

export const SYSTEM = [
  'You write a short report for the owner of a homelab about what their patching app did and what needs them.',
  'You get a list of facts, each with an id like F3. The facts are the only truth you have.',
  'Rules, all of them strict:',
  '- Every number, machine name and CVE id you write must appear in the facts. Write no other number, machine or CVE, not even a total you added up yourself.',
  '- Every sentence that names a machine, a number or a CVE ends with the ids it comes from in square brackets, like [F3] or [F2][F5]. Example: "lab-linux installed its updates and rebooted cleanly [F4]." A sentence without an id may only say something general, like "It was a quiet week."',
  '- Each number, machine name and CVE in a sentence must be in the facts that sentence cites, not only somewhere in the list. Write numbers in digits, exactly as the facts write them. Write no dates or times: the facts below each paragraph show them.',
  '- Write machine names exactly as the facts write them. Write no links, addresses or commands: plain sentences only.',
  '- Prefer fewer, shorter sentences: one sentence may cite several facts.',
  '- The summary says in general what the period was like, without machine names or numbers, so it needs no ids. Never list every id.',
  '- Write plain, calm English. No headings, no lists, no markdown. Do not give advice beyond what the facts say.',
  'Answer with JSON: {"summary": one to three sentences about the whole period, "sections": [{"key": one of patched, rolled_back, waiting, unpatched, "text": two to five sentences}]}. Write a section only for a key that has facts.',
].join('\n');

export function userMessage(facts: Fact[], from: Date, to: Date): string {
  const by = (k: SectionKey) => facts.filter((f) => f.section === k);
  const lines = [`Period: ${from.toISOString().slice(0, 10)} to ${to.toISOString().slice(0, 10)}.`, 'Facts:'];
  for (const k of Object.keys(SECTION_TITLES) as SectionKey[]) {
    const list = by(k);
    if (!list.length) continue;
    lines.push(`Section ${k} (${SECTION_TITLES[k]}):`);
    for (const f of list) lines.push(`[${f.id}] ${f.text}`);
  }
  if (!facts.length) lines.push('(none: nothing happened and nothing waits)');
  return lines.join('\n');
}

function parse(text: string): ModelReport {
  const j = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) as ModelReport;
  if (typeof j.summary !== 'string' || !Array.isArray(j.sections)) throw new Error('The answer is not {summary, sections}');
  return { summary: j.summary.trim(), sections: j.sections.filter((s) => s && typeof s.text === 'string').map((s) => ({ key: s.key, text: s.text.trim() })) };
}

const newId = (now: Date) => `${now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`;

/** Writes one report for the period; the stored record says whether it was kept, dropped or failed. */
export async function writeReport(api: ModuleApi, from: Date, to: Date, trigger: 'owner' | 'schedule'): Promise<ReportRecord> {
  const now = api.now();
  const { facts, known } = await buildFacts(api, from, to);
  const rec: ReportRecord = {
    id: newId(now), createdAt: now.toISOString(), from: from.toISOString(), to: to.toISOString(), trigger, state: 'failed',
    model: null, kind: null, summary: '', sections: [], facts, problems: [], attempts: 0, mailed: false,
  };
  const llm = await api.llm.config();
  if (!llm) {
    rec.problems = ['No language model is set up (Settings, Language model)'];
    await api.store.put('reports', rec, { key: rec.id });
    return rec;
  }
  rec.model = llm.model;
  rec.kind = llm.kind;
  const user = userMessage(facts, from, to);
  const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [{ role: 'user', content: user }];
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      rec.attempts = attempt;
      const answer = await api.llm.chat({ system: SYSTEM, messages, schema: SCHEMA, timeoutMs: 10 * 60_000, purpose: attempt === 1 ? 'report' : 'report-retry' });
      rec.model = answer.model;
      let report: ModelReport;
      try {
        report = parse(answer.text);
      } catch (err) {
        rec.problems = [`The answer was not the JSON asked for: ${(err as Error).message}`];
        messages.push({ role: 'assistant', content: answer.text.slice(0, 6000) || '(empty)' }, { role: 'user', content: 'That was not valid JSON of the form asked for. Answer again with only the JSON object.' });
        continue;
      }
      const problems = checkReport(report, facts, known);
      if (!problems.length) {
        Object.assign(rec, {
          state: 'done', problems: [], summary: report.summary,
          sections: report.sections.map((s) => ({ key: s.key, title: SECTION_TITLES[s.key], text: s.text })),
        });
        break;
      }
      rec.problems = problems;
      rec.state = 'dropped';
      // Once more, saying exactly what broke the rule; a second answer that breaks it is dropped.
      messages.push(
        { role: 'assistant', content: answer.text.slice(0, 6000) },
        { role: 'user', content: `Your report broke the rules:\n${problems.map((p) => `- ${p}`).join('\n')}\nWrite it again. Use only numbers, machine names and CVE ids that are in the facts, and cite the fact ids in every sentence that states a fact.` },
      );
    }
  } catch (err) {
    rec.state = 'failed';
    rec.problems = [err instanceof ModuleLlmError && err.retryable ? `The language model could not be reached: ${err.message}` : (err as Error).message];
  }
  if (rec.state !== 'done' && rec.state !== 'failed') rec.state = 'dropped';
  await api.store.put('reports', rec, { key: rec.id });
  api.log.info('report written', { id: rec.id, state: rec.state, attempts: rec.attempts, problems: rec.problems.length });
  return rec;
}

/** The report as mail text: marked as written by a language model, each fact with its link. */
export function mailText(r: ReportRecord): string {
  const out = [
    `Written by a language model: ${r.model} (${r.kind}). The facts below each paragraph come from the app; the model wrote only the paragraphs, and the app checked that they name no number, machine or CVE that is not in the facts.`,
    '',
    r.summary,
  ];
  // Every section with facts, the app's own list in full, with the model's paragraph when it wrote one.
  for (const key of Object.keys(SECTION_TITLES) as SectionKey[]) {
    const facts = r.facts.filter((f) => f.section === key);
    if (!facts.length) continue;
    const prose = r.sections.find((s) => s.key === key)?.text;
    out.push('', SECTION_TITLES[key], '');
    if (prose) out.push(prose, '');
    for (const f of facts) out.push(`[${f.id}] ${f.text} {{app:${f.link}}}`);
  }
  out.push('', `Report ${r.id}, ${r.from.slice(0, 10)} to ${r.to.slice(0, 10)}: {{app:/m/reports}}`);
  return out.join('\n');
}

/** The latest scheduled slot at or before `now` (local time of the app), or null when off. */
export function lastSlot(s: ReportSettings, now: Date): Date | null {
  if (s.schedule === 'off') return null;
  for (let back = 0; back <= 7; back++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, s.hour, 0, 0, 0);
    if (d > now) continue;
    if (s.schedule === 'weekly' && d.getDay() !== s.day) continue;
    return d;
  }
  return null;
}

/** Background: once per slot, never a backlog. The first slot after switching on is the next one. */
export async function scheduledRun(api: ModuleApi): Promise<ReportRecord | null> {
  const s = await api.settings.get<ReportSettings>('settings', DEFAULT_SETTINGS);
  const slot = lastSlot(s, api.now());
  if (!slot) return null;
  const done = await api.settings.get<string>('last_slot', '');
  if (!done) {
    await api.settings.set('last_slot', slot.toISOString());
    return null;
  }
  if (done >= slot.toISOString()) return null;
  await api.settings.set('last_slot', slot.toISOString());
  const days = s.schedule === 'daily' ? 1 : 7;
  const r = await writeReport(api, new Date(slot.getTime() - days * 86_400_000), slot, 'schedule');
  if (r.state === 'done') {
    const sent = await api.mail.send({ subject: `${s.schedule === 'daily' ? 'Daily' : 'Weekly'} report, written by a language model`, text: mailText(r) });
    r.mailed = sent.sent;
    if (!sent.sent) r.problems = [`Not mailed: ${sent.reason}`];
    await api.store.put('reports', r, { key: r.id });
  }
  return r;
}
