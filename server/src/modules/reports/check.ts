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
const CITE = /\[(F\d+)\]/g;
// Dates and times the app writes ("26 Nov, 07:55"): a sentence may repeat them, but their digits
// never count as a number for anything else (found in review: "installed 14 updates" passed
// because 14 was the minute of a time in the facts).
const TIME = /\b\d{1,2}:\d{2}\b/g;
const DATE = /\b\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\b/gi;
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ORDINALS = ['', '', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
const SPELLED: Record<string, number> = { hundred: 100, thousand: 1000, million: 1_000_000, billion: 1_000_000_000, dozen: 12, twice: 2, thrice: 3 };
ONES.forEach((w, i) => (SPELLED[w] = i));
ORDINALS.forEach((w, i) => w && (SPELLED[w] = i));
TENS.forEach((t, i) => {
  if (!t) return;
  SPELLED[t] = i * 10;
  for (let u = 1; u <= 9; u++) SPELLED[`${t}-${ONES[u]}`] = i * 10 + u;
});
/** Quantities that cannot be checked at all; the model is told to write the number instead. */
const VAGUE = new Set(['hundreds', 'thousands', 'millions', 'billions', 'dozens']);
/** Common words with a hyphen that are not names (anything else with a hyphen must be in the facts). */
const HYPHENATED_WORDS = new Set(['up-to-date', 'out-of-date', 'follow-up', 'built-in', 'long-running', 're-run', 'one-time', 'day-to-day', 'well-known', 'self-signed', 'read-only', 'non-zero', 'e-mail', 'end-to-end', 'so-called', 'rolled-back', 'held-back', 'step-by-step']);
/** The prose is plain text in a mail: no link, address or code the model could slip in (found in review). */
const NOT_TEXT = /(?:https?:|ftp:|:\/\/|\bwww\.|[\w.+-]+@[\w-]+\.[\w.]+|`|<|>)/i;

/** The digit runs of a text, each as a plain number ("6.12.118" gives 6, 12 and 118; "03" gives 3). */
export function numbersIn(text: string): string[] {
  return [...new Set([...text.replace(CVE, ' ').replace(CITE, ' ').matchAll(/\d+/g)].map((m) => String(Number(m[0]))))];
}

interface FactView { numbers: Set<string>; times: Set<string>; text: string; machines: Set<string>; cves: Set<string> }
function view(f: Fact): FactView {
  const times = new Set([...f.text.matchAll(TIME), ...f.text.matchAll(DATE)].map((m) => m[0].toLowerCase()));
  return {
    numbers: new Set(numbersIn(f.text.replace(TIME, ' ').replace(DATE, ' '))), times, text: f.text.toLowerCase(),
    machines: new Set(f.machines.map((m) => m.toLowerCase())), cves: new Set(f.cves.map((c) => c.toUpperCase())),
  };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text: string, name: string) => new RegExp(`(^|[^A-Za-z0-9_-])${escape(name)}($|[^A-Za-z0-9_-])`, 'i').test(text);
/**
 * Sentences: split after . ! ? whatever follows, and at line breaks (found in review: a sentence
 * that began in lower case rode on the citation of the one before). A piece that is only citations
 * belongs to the sentence before it ("... cleanly. [F1]").
 */
function sentences(text: string): string[] {
  const out: string[] = [];
  for (const piece of text.replace(/\b(e\.g|i\.e)\./gi, '$1').split(/(?<=[.!?])\s+|\n+/)) {
    const s = piece.trim();
    if (!s) continue;
    if (/^(\[F\d+\]\s*)+[.!?]?$/.test(s) && out.length) out[out.length - 1] += ` ${s}`;
    else out.push(s);
  }
  return out;
}

/**
 * The rule, sentence by sentence: every number, date, time, machine, name with a hyphen and CVE in
 * a sentence must be in the facts that sentence cites; a sentence that cites none may contain none
 * of them. `known`: every machine and container name the app knows. Returns the violations, empty
 * when the prose keeps the rule.
 */
export function checkReport(r: ModelReport, facts: Fact[], known: string[]): string[] {
  const v: string[] = [];
  const byId = new Map(facts.map((f) => [f.id, view(f)]));
  const names = [...new Set([...known, ...facts.flatMap((f) => f.machines)].filter(Boolean).map((n) => n.toLowerCase()))];
  const namePrefixes = new Set(names.filter((n) => n.includes('-')).map((n) => n.split('-')[0]));
  const sectionKeys = new Set(facts.map((f) => f.section));
  const parts = [{ where: 'the summary', text: r.summary }, ...r.sections.map((s) => ({ where: `the section "${s.key}"`, text: s.text }))];

  for (const s of r.sections) if (!sectionKeys.has(s.key)) v.push(`a section "${s.key}" that has no facts`);
  for (const { where, text } of parts) {
    if (typeof text !== 'string') { v.push(`${where} is not text`); continue; }
    for (const [, id] of text.matchAll(CITE)) if (!byId.has(id)) v.push(`${where} cites [${id}], which is not one of the facts`);
    if (NOT_TEXT.test(text.replace(CITE, ' '))) v.push(`${where} has a link, an address or code; write plain text only`);
    for (const sentence of sentences(text)) {
      const cited = [...sentence.matchAll(CITE)].map((m) => byId.get(m[1])).filter((f): f is FactView => !!f);
      const quote = `"${sentence.slice(0, 80)}"`;
      const bare = sentence.replace(CITE, ' ');
      const lower = bare.toLowerCase();
      const missing = (what: string) => v.push(cited.length
        ? `${where}: ${quote} has ${what}, which is not in the facts it cites`
        : `${where}: ${quote} has ${what} without citing a fact`);

      for (const c of bare.match(CVE) ?? []) if (!cited.some((f) => f.cves.has(c.toUpperCase()) || f.text.includes(c.toLowerCase()))) missing(c.toUpperCase());
      let rest = bare.replace(CVE, ' ');
      for (const t of [...rest.matchAll(TIME), ...rest.matchAll(DATE)].map((m) => m[0].toLowerCase())) if (!cited.some((f) => f.times.has(t))) missing(`the date or time ${t}`);
      rest = rest.replace(TIME, ' ').replace(DATE, ' ');
      for (const n of numbersIn(rest)) if (!cited.some((f) => f.numbers.has(n))) missing(`the number ${n}`);
      for (const w of rest.toLowerCase().match(/\b[a-z]+(?:-[a-z]+)?\b/g) ?? []) {
        if (VAGUE.has(w)) v.push(`${where}: ${quote} says "${w}"; write the number from the facts`);
        else if (SPELLED[w] !== undefined && !cited.some((f) => f.numbers.has(String(SPELLED[w])))) missing(`the number "${w}"`);
      }
      for (const n of names) if (mentions(lower, n) && !cited.some((f) => f.machines.has(n) || mentions(f.text, n))) missing(`the machine ${n}`);
      // A name the app does not know cannot be found by name (found in review: "pve02" and invented
      // names passed). One with digits is caught as a number; one with a hyphen that starts like
      // the app's own names ("lab-backup" beside "lab-linux") is caught here. Ordinary words with a
      // hyphen ("non-existent") are left alone: on the real model they dropped good reports.
      for (const w of rest.toLowerCase().match(/\b[a-z0-9]+(?:-[a-z0-9]+)+\b/g) ?? []) {
        if (/^\d+(-\d+)*$/.test(w) || HYPHENATED_WORDS.has(w) || SPELLED[w] !== undefined || names.includes(w)) continue;
        if (!namePrefixes.has(w.split('-')[0])) continue;
        if (!cited.some((f) => mentions(f.text, w))) missing(`the name ${w}`);
      }
    }
  }
  return [...new Set(v)];
}
