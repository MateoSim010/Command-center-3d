/**
 * Spoken commands without AI (TDR 0031): fixed phrases for status questions and confirmations,
 * the words that mark a request as an action, finding things by their spoken name, and what to
 * say back. Dutch, English and Croatian.
 */

export type Language = 'nl' | 'en' | 'hr';

export const asLanguage = (language: string | null): Language =>
  language === 'en' || language === 'hr' ? language : 'nl';

/** Lower case, no accents or punctuation, single spaces: "Što me čeka?" → "sto me ceka". */
export function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const YES = new Set([
  'ja',
  'jawel',
  'ja graag',
  'graag',
  'doe maar',
  'ja doe maar',
  'ja hoor',
  'prima',
  'oke',
  'ok',
  'okay',
  'zeker',
  'yes',
  'yeah',
  'yep',
  'sure',
  'do it',
  'go ahead',
  'please do',
  'da',
  'moze',
  'naravno',
  'da molim',
  'svakako',
]);
const NO = new Set([
  'nee',
  'neen',
  'niet',
  'nee dank je',
  'nee bedankt',
  'laat maar',
  'annuleer',
  'stop',
  'no',
  'nope',
  'cancel',
  'never mind',
  'dont',
  'ne',
  'nemoj',
  'odustani',
  'ne hvala',
]);

/** A spoken answer to "shall I?": true for yes, false for no, null when it is neither. */
export function confirmation(text: string): boolean | null {
  const said = fold(text);
  if (YES.has(said)) return true;
  if (NO.has(said)) return false;
  return null;
}

/** "What needs me?" — and, optionally, about which project. */
export interface StatusQuestion {
  project: string | null;
}

const STATUS_PATTERNS: RegExp[] = [
  // Dutch
  /^wat (?:wacht er|staat er) (?:nog )?op mij$/,
  /^wat moet ik (?:nog )?doen$/,
  /^(?:wat is de )?status(?: van(?: project)? (?<project>.+))?$/,
  /^hoe staat (?:het (?:met|ervoor met) )?(?:project )?(?<project>.+)(?: ervoor)?$/,
  /^moet ik (?:nog )?iets goedkeuren$/,
  // English
  /^what (?:needs me|is waiting for me|s waiting for me|do i need to do)$/,
  /^(?:what is the |whats the )?status(?: of(?: project)? (?<project>.+))?$/,
  /^how is (?:project )?(?<project>.+) (?:going|doing)$/,
  /^(?:is there |do i have )?anything (?:to approve|waiting)$/,
  // Croatian
  /^sto me ceka$/,
  /^status(?: projekta (?<project>.+))?$/,
  /^kako (?:ide|napreduje) (?:projekt )?(?<project>.+)$/,
];

export function statusQuestion(text: string): StatusQuestion | null {
  const said = fold(text);
  for (const pattern of STATUS_PATTERNS) {
    const match = pattern.exec(said);
    if (match) {
      const project = match.groups?.project?.replace(/ ervoor$/, '').trim() || null;
      return { project };
    }
  }
  return null;
}

/** Words that make a request an action to carry out, not a question to answer. */
const ACTION_WORDS =
  /\b(start|starten|begin|beginnen|draai|draaien|voer|uitvoeren|lanceer|maak (?:een )?plan|plan (?:maken|voor)|laat (?:de |het )?\w+ (?:uitzoeken|onderzoeken|doen)|run|launch|execute|kick off|make a plan|plan for|pokreni|pokrenite|izvrsi|napravi plan)\b/;

/**
 * "Search the web for …", "zoek op internet …", "kijk online …", "potraži na internetu …":
 * the owner asks for a web answer (M46). Otherwise the model decides whether to search.
 */
const WEB_WORDS =
  /\b(?:(?:zoek|kijk|check)(?: \w+){0,3} (?:op (?:het )?internet|online|op het web)|op internet|search (?:the )?(?:web|internet|online)|look (?:it |that )?up online|google|online opzoeken|opzoeken online|(?:potrazi|pogledaj|provjeri)(?: \w+){0,2} (?:na )?internetu?|na internetu)\b/;

export function webRequest(text: string): boolean {
  return WEB_WORDS.test(fold(text));
}

export function looksLikeAction(text: string): boolean {
  return ACTION_WORDS.test(fold(text));
}

/**
 * The item whose name was spoken: exact, then contained either way, then the closest by
 * spelling. Speech recognition bends names ("Web site" for "Website"), so spaces are ignored.
 */
export function findByName<T>(items: T[], spoken: string, name: (item: T) => string): T | null {
  const want = fold(spoken).replace(/\s|-/g, '');
  if (!want) return null;
  const keyed = items.map((item) => ({ item, key: fold(name(item)).replace(/\s|-/g, '') }));
  const exact = keyed.find((k) => k.key === want);
  if (exact) return exact.item;
  const contains = keyed.filter((k) => k.key.includes(want) || want.includes(k.key));
  if (contains.length === 1) return contains[0]!.item;
  let best: { item: T; d: number } | null = null;
  for (const k of keyed) {
    const d = distance(k.key, want);
    if (!best || d < best.d) best = { item: k.item, d };
  }
  // Close enough: at most a third of the letters differ.
  return best && best.d <= Math.max(1, Math.floor(want.length / 3)) ? best.item : null;
}

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur.push(
        Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)),
      );
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** What Jarvis says, per language. Kept short: it is read aloud. */
const PHRASES = {
  nl: {
    confirmAgent: (agent: string, project: string, task: string) =>
      `Zal ik ${agent} starten op project ${project}, met de taak: ${task}?`,
    confirmPlan: (project: string, goal: string) =>
      `Zal ik een plan maken voor project ${project}, met als doel: ${goal}?`,
    confirmWorkflow: (workflow: string) => `Zal ik de workflow ${workflow} starten?`,
    startedAgent: (agent: string) =>
      `${agent} is gestart. Je kunt het volgen in het Activiteitencentrum.`,
    startedPlan: () =>
      'Het plan wordt gemaakt. Je keurt de stappen goed in het Activiteitencentrum voordat het begint.',
    startedWorkflow: (workflow: string) => `De workflow ${workflow} draait.`,
    cancelled: 'Oké, niet gedaan.',
    failed: (reason: string) => `Dat lukte niet: ${reason}`,
    notUnderstood:
      'Ik weet niet precies wat ik moet starten. Noem de agent, het project en de taak, of de naam van de workflow.',
    unknownProject: (name: string) => `Ik ken geen project dat ${name} heet.`,
    unknownAgent: (name: string) => `Ik ken geen agent die ${name} heet.`,
    unknownWorkflow: (name: string) => `Ik ken geen workflow die ${name} heet.`,
    workflowNotApproved: (workflow: string) =>
      `De huidige versie van ${workflow} is nog niet goedgekeurd. Keur hem eerst goed in de app.`,
    needsScreen: 'Deze actie bevestig je op je scherm, niet met je stem.',
    status: (s: StatusCounts) => statusSentence('nl', s),
  },
  en: {
    confirmAgent: (agent: string, project: string, task: string) =>
      `Shall I start ${agent} on project ${project}, with the task: ${task}?`,
    confirmPlan: (project: string, goal: string) =>
      `Shall I make a plan for project ${project}, with the goal: ${goal}?`,
    confirmWorkflow: (workflow: string) => `Shall I start the workflow ${workflow}?`,
    startedAgent: (agent: string) =>
      `${agent} has started. You can follow it in the Activity Center.`,
    startedPlan: () =>
      'The plan is being made. You approve its steps in the Activity Center before it starts.',
    startedWorkflow: (workflow: string) => `The workflow ${workflow} is running.`,
    cancelled: 'Okay, not done.',
    failed: (reason: string) => `That did not work: ${reason}`,
    notUnderstood:
      'I am not sure what to start. Name the agent, the project and the task, or the workflow.',
    unknownProject: (name: string) => `I know no project called ${name}.`,
    unknownAgent: (name: string) => `I know no agent called ${name}.`,
    unknownWorkflow: (name: string) => `I know no workflow called ${name}.`,
    workflowNotApproved: (workflow: string) =>
      `The current version of ${workflow} is not approved yet. Approve it in the app first.`,
    needsScreen: 'Confirm this one on your screen, not by voice.',
    status: (s: StatusCounts) => statusSentence('en', s),
  },
  hr: {
    confirmAgent: (agent: string, project: string, task: string) =>
      `Da pokrenem ${agent} na projektu ${project}, sa zadatkom: ${task}?`,
    confirmPlan: (project: string, goal: string) =>
      `Da napravim plan za projekt ${project}, s ciljem: ${goal}?`,
    confirmWorkflow: (workflow: string) => `Da pokrenem tijek rada ${workflow}?`,
    startedAgent: (agent: string) => `${agent} je pokrenut. Možeš ga pratiti u centru aktivnosti.`,
    startedPlan: () => 'Plan se izrađuje. Korake odobravaš u centru aktivnosti prije početka.',
    startedWorkflow: (workflow: string) => `Tijek rada ${workflow} je pokrenut.`,
    cancelled: 'U redu, nije učinjeno.',
    failed: (reason: string) => `To nije uspjelo: ${reason}`,
    notUnderstood: 'Nisam siguran što da pokrenem. Reci agenta, projekt i zadatak, ili tijek rada.',
    unknownProject: (name: string) => `Ne poznajem projekt koji se zove ${name}.`,
    unknownAgent: (name: string) => `Ne poznajem agenta koji se zove ${name}.`,
    unknownWorkflow: (name: string) => `Ne poznajem tijek rada koji se zove ${name}.`,
    workflowNotApproved: (workflow: string) =>
      `Trenutna verzija ${workflow} još nije odobrena. Prvo je odobri u aplikaciji.`,
    needsScreen: 'Ovo potvrdi na zaslonu, ne glasom.',
    status: (s: StatusCounts) => statusSentence('hr', s),
  },
} as const;

export const phrases = (language: Language) => PHRASES[language];

export interface StatusCounts {
  /** The project asked about, or null for all projects. */
  project: string | null;
  approvals: number;
  runsRunning: number;
  plansActive: number;
  failures: number;
}

function statusSentence(language: Language, s: StatusCounts): string {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const parts: string[] = [];
  if (language === 'nl') {
    if (s.approvals)
      parts.push(`${n(s.approvals, 'goedkeuring wacht', 'goedkeuringen wachten')} op je`);
    if (s.runsRunning) parts.push(`${n(s.runsRunning, 'agent werkt', 'agents werken')} nog`);
    if (s.plansActive) parts.push(`${n(s.plansActive, 'plan loopt', 'plannen lopen')}`);
    if (s.failures)
      parts.push(`${n(s.failures, 'taak is mislukt', 'taken zijn mislukt')} deze week`);
    const where = s.project ? `Bij ${s.project}: ` : '';
    return parts.length ? `${where}${parts.join(', ')}.` : `${where}Er wacht niets op je.`;
  }
  if (language === 'en') {
    if (s.approvals)
      parts.push(`${n(s.approvals, 'approval is', 'approvals are')} waiting for you`);
    if (s.runsRunning) parts.push(`${n(s.runsRunning, 'agent is', 'agents are')} still working`);
    if (s.plansActive) parts.push(`${n(s.plansActive, 'plan is', 'plans are')} in progress`);
    if (s.failures) parts.push(`${n(s.failures, 'task', 'tasks')} failed this week`);
    const where = s.project ? `For ${s.project}: ` : '';
    return parts.length ? `${where}${parts.join(', ')}.` : `${where}Nothing is waiting for you.`;
  }
  if (s.approvals) parts.push(`odobrenja na čekanju: ${s.approvals}`);
  if (s.runsRunning) parts.push(`agenti koji rade: ${s.runsRunning}`);
  if (s.plansActive) parts.push(`aktivni planovi: ${s.plansActive}`);
  if (s.failures) parts.push(`neuspjeli zadaci ovaj tjedan: ${s.failures}`);
  const where = s.project ? `Za ${s.project}: ` : '';
  return parts.length ? `${where}${parts.join(', ')}.` : `${where}Ništa te ne čeka.`;
}
