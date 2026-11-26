// The rule of the language-model reports (item 33): the numbers, the machines and the CVEs come
// from the app; the model only writes the prose around them. This checks a model's prose against
// the facts it was given and lists every way it broke the rule. A report with any violation is
// not shown or mailed (it is dropped, after one retry that names the violations to the model).

export interface Fact {
  /** "F1", "F2", ...: how the prose cites it. */
  id: string;
  section: SectionKey;
  /** One plain sentence the app wrote. */
  text: string;
  /** Where in the app it can be checked ("/jobs/<id>", "/findings", ...). */
  link: string;
  machines: string[];
  cves: string[];
}

export type SectionKey = 'patched' | 'rolled_back' | 'waiting' | 'unpatched';
export const SECTION_TITLES: Record<SectionKey, string> = {
  patched: 'What was patched',
  rolled_back: 'What was rolled back, and why',
  waiting: 'What waits for you',
  unpatched: 'What is unpatched',
};

export interface ModelReport {
  summary: string;
  sections: Array<{ key: SectionKey; text: string }>;
}

const CVE = /\bCVE-\d{4}-\d{4,}\b/gi;
const CVE_ONE = /\bCVE-\d{4}-\d{4,}\b/i;
const CITE = /\[(F\d+)\]/g;
const SPELLED: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, hundred: 100, dozen: 12, thousand: 1000,
};

/** Every number written in a text, as digit strings ("126", "6.12.118" gives 6, 12 and 118 too). */
export function numbersIn(text: string): string[] {
  const out = new Set<string>();
  // A number stands on its own: the digits of a name (docker01, deb13) are part of the name.
  for (const m of text.replace(CVE, ' ').replace(CITE, ' ').matchAll(/(?<![A-Za-z0-9_-])\d+(?:[.,:]\d+)*(?![A-Za-z0-9_])/g)) {
    out.add(m[0]);
    for (const part of m[0].split(/[.,:]/)) out.add(String(Number(part)));
  }
  return [...out];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text: string, name: string) => new RegExp(`(^|[^A-Za-z0-9_-])${escape(name)}($|[^A-Za-z0-9_-])`, 'i').test(text);
const sentences = (text: string) => text.split(/(?<=[.!?])\s+(?=[A-Z0-9\[])/).map((s) => s.trim()).filter(Boolean);

/**
 * `known`: every machine and container name the app knows, so a name the model brings in from
 * outside the facts can be recognised. Returns the violations, empty when the prose keeps the rule.
 */
export function checkReport(r: ModelReport, facts: Fact[], known: string[]): string[] {
  const v: string[] = [];
  const ids = new Set(facts.map((f) => f.id));
  const allowedNumbers = new Set(facts.flatMap((f) => numbersIn(f.text)));
  const factMachines = new Set(facts.flatMap((f) => f.machines).map((m) => m.toLowerCase()));
  const factCves = new Set(facts.flatMap((f) => f.cves).map((c) => c.toUpperCase()));
  const outsiders = known.filter((n) => n && !factMachines.has(n.toLowerCase()));
  const sectionKeys = new Set(facts.map((f) => f.section));
  const parts = [{ where: 'the summary', text: r.summary }, ...r.sections.map((s) => ({ where: `the section "${s.key}"`, text: s.text }))];

  for (const s of r.sections) if (!sectionKeys.has(s.key)) v.push(`a section "${s.key}" that has no facts`);
  for (const { where, text } of parts) {
    if (typeof text !== 'string') { v.push(`${where} is not text`); continue; }
    const withoutCites = text.replace(CITE, ' ');
    for (const [, id] of text.matchAll(CITE)) if (!ids.has(id)) v.push(`${where} cites [${id}], which is not one of the facts`);
    for (const n of numbersIn(withoutCites)) if (!allowedNumbers.has(n)) v.push(`${where} has the number ${n}, which is not in the facts`);
    for (const w of withoutCites.toLowerCase().match(/\b[a-z]+\b/g) ?? []) {
      if (SPELLED[w] !== undefined && !allowedNumbers.has(String(SPELLED[w]))) v.push(`${where} has the number "${w}", which is not in the facts`);
    }
    for (const [c] of withoutCites.matchAll(CVE)) if (!factCves.has(c.toUpperCase())) v.push(`${where} names ${c.toUpperCase()}, which is not in the facts`);
    for (const n of outsiders) if (mentions(withoutCites, n)) v.push(`${where} names the machine ${n}, which is not in the facts`);
    // Every sentence that states something checkable says where to check it.
    for (const sentence of sentences(text)) {
      const bare = sentence.replace(CITE, ' ');
      const checkable = /\d/.test(bare.replace(CVE, '')) || CVE_ONE.test(bare) || [...factMachines].some((m) => mentions(bare, m));
      if (checkable && !/\[F\d+\]/.test(sentence)) v.push(`${where}: "${sentence.slice(0, 80)}" states a fact without citing it`);
    }
  }
  return [...new Set(v)];
}
