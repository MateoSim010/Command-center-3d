import type { Language, MessageRouting } from '@acc/contracts';

/**
 * Localizes routing explanations. The server stores them in English (also used in the audit
 * log); for other languages the text is rebuilt from the structured fields, whose vocabulary
 * is fixed by the router in packages/ai. Unknown phrases are shown as they are.
 */

const NL_SIGNALS: Record<string, string> = {
  'contains code': 'bevat code',
  'long request': 'lang verzoek',
  'long conversation': 'lang gesprek',
  'large context': 'grote context',
  'short, simple request': 'kort, eenvoudig verzoek',
  'everyday request': 'alledaags verzoek',
};

const NL_ASKS_FOR: Record<string, string> = {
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
};

const NL_NOTES: Record<string, string> = {
  selected: 'gekozen',
  'not capable enough for this request': 'niet capabel genoeg voor dit verzoek',
  'conversation too long for its context window': 'gesprek te lang voor het contextvenster',
  'more expensive than needed': 'duurder dan nodig',
  'your choice': 'jouw keuze',
  'project default': 'projectstandaard',
};

function nlSignal(signal: string): string {
  if (signal.startsWith('asks for ')) {
    const what = signal.slice('asks for '.length);
    return `vraagt om ${NL_ASKS_FOR[what] ?? what}`;
  }
  return NL_SIGNALS[signal] ?? signal;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function routingReason(
  routing: MessageRouting,
  language: Language,
  modelName: (id: string) => string,
): string {
  if (language === 'en') return routing.reason;
  const model = modelName(routing.model);
  if (routing.mode === 'manual') return `Je koos ${model}.`;
  if (routing.mode === 'project') return `${model} is het standaardmodel van dit project.`;
  const signals = routing.signals.map(nlSignal).join(', ');
  return `${capitalize(signals)}: ${model} is het goedkoopste geschikte model.`;
}

export function candidateNote(note: string, language: Language): string {
  return language === 'en' ? note : (NL_NOTES[note] ?? note);
}
