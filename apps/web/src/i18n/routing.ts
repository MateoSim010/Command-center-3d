import type { Language, MessageRouting } from '@acc/contracts';

/**
 * Localizes routing explanations. The server stores them in English (also used in the audit
 * log); for other languages the text is rebuilt from the structured fields, whose vocabulary
 * is fixed by the router in packages/ai. Unknown phrases are shown as they are.
 */

interface Words {
  signals: Record<string, string>;
  /** "asks for ..." and what can follow it. */
  asksFor: string;
  asks: Record<string, string>;
  notes: Record<string, string>;
  manual: (model: string) => string;
  project: (model: string) => string;
  automatic: (why: string, model: string) => string;
}

const WORDS: Record<Exclude<Language, 'en'>, Words> = {
  nl: {
    signals: {
      'contains code': 'bevat code',
      'long request': 'lang verzoek',
      'long conversation': 'lang gesprek',
      'large context': 'grote context',
      'short, simple request': 'kort, eenvoudig verzoek',
      'everyday request': 'alledaags verzoek',
    },
    asksFor: 'vraagt om',
    asks: {
      analysis: 'analyse',
      architecture: 'architectuur',
      design: 'ontwerp',
      debugging: 'debuggen',
      refactoring: 'refactoring',
      'a review': 'een review',
      strategy: 'strategie',
      'a proof': 'een bewijs',
      'a comparison': 'een vergelijking',
      'trade-offs': 'afwegingen',
      optimisation: 'optimalisatie',
      'step-by-step reasoning': 'stapsgewijs redeneren',
    },
    notes: {
      selected: 'gekozen',
      'not capable enough for this request': 'niet capabel genoeg voor dit verzoek',
      'conversation too long for its context window': 'gesprek te lang voor het contextvenster',
      'more expensive than needed': 'duurder dan nodig',
      'your choice': 'jouw keuze',
      'project default': 'projectstandaard',
    },
    manual: (model) => `Je koos ${model}.`,
    project: (model) => `${model} is het standaardmodel van dit project.`,
    automatic: (why, model) => `${why}: ${model} is het goedkoopste geschikte model.`,
  },
  de: {
    signals: {
      'contains code': 'enthält Code',
      'long request': 'lange Anfrage',
      'long conversation': 'langes Gespräch',
      'large context': 'großer Kontext',
      'short, simple request': 'kurze, einfache Anfrage',
      'everyday request': 'alltägliche Anfrage',
    },
    asksFor: 'bittet um',
    asks: {
      analysis: 'eine Analyse',
      architecture: 'eine Architektur',
      design: 'einen Entwurf',
      debugging: 'Fehlersuche',
      refactoring: 'Refactoring',
      'a review': 'eine Prüfung',
      strategy: 'eine Strategie',
      'a proof': 'einen Beweis',
      'a comparison': 'einen Vergleich',
      'trade-offs': 'eine Abwägung',
      optimisation: 'eine Optimierung',
      'step-by-step reasoning': 'schrittweises Überlegen',
    },
    notes: {
      selected: 'gewählt',
      'not capable enough for this request': 'nicht leistungsfähig genug für diese Anfrage',
      'conversation too long for its context window': 'Gespräch zu lang für das Kontextfenster',
      'more expensive than needed': 'teurer als nötig',
      'your choice': 'deine Wahl',
      'project default': 'Projektstandard',
    },
    manual: (model) => `Du hast ${model} gewählt.`,
    project: (model) => `${model} ist das Standardmodell dieses Projekts.`,
    automatic: (why, model) => `${why}: ${model} ist das günstigste geeignete Modell.`,
  },
};

function signalIn(words: Words, signal: string): string {
  if (signal.startsWith('asks for ')) {
    const what = signal.slice('asks for '.length);
    return `${words.asksFor} ${words.asks[what] ?? what}`;
  }
  return words.signals[signal] ?? signal;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function routingReason(
  routing: MessageRouting,
  language: Language,
  modelName: (id: string) => string,
): string {
  if (language === 'en') return routing.reason;
  const words = WORDS[language];
  const model = modelName(routing.model);
  if (routing.mode === 'manual') return words.manual(model);
  if (routing.mode === 'project') return words.project(model);
  const signals = routing.signals.map((s) => signalIn(words, s)).join(', ');
  return words.automatic(capitalize(signals), model);
}

export function candidateNote(note: string, language: Language): string {
  return language === 'en' ? note : (WORDS[language].notes[note] ?? note);
}
