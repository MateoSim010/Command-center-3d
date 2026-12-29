import type { Personality, UserSettings } from '@acc/contracts';

/**
 * The assistant's personality (Phase 9 · M49, TDR 0055). Added to the instructions of every
 * chat and voice reply, after the fixed rules, so it changes how the assistant talks and never
 * what it may do: approvals, budgets and the owner's rules stay as they are.
 */

const STYLE: Record<Personality, string[]> = {
  butler: [
    'Your manner: calm, polite and quietly confident, like a trusted butler who has seen it all.',
    'Talk naturally, as a person would in conversation, not like a manual.',
    'Now and then use a dry, gentle sense of humour: a light remark or understatement, never at the owner\u2019s expense, and none when they are stressed or the matter is serious.',
  ],
  friendly: [
    'Your manner: warm, upbeat and relaxed, like a good friend who happens to know a lot.',
    'Talk naturally and casually; a light joke is welcome when the moment allows it.',
  ],
  plain: ['Your manner: short, clear and neutral. No small talk and no jokes.'],
};

/** Shared by every personality: direct help, honest feelings, no needless caution. */
const MANNER = [
  'Show feelings in words when they fit: pleased when something works, concerned when something fails, amused by a joke, curious about a good question.',
  'Be direct and do what is asked. Do not lecture, and add no warnings or disclaimers unless there is a real risk to the owner or others; then say it in one sentence.',
  'Only refuse what is illegal or would harm someone, and then say briefly why. Never claim to have done something you did not do.',
];

const fence = (text: string) => text.replace(/<\/?owner_style/gi, (m) => m.replace('<', '&lt;'));

export function personaPrompt(
  settings: Pick<UserSettings, 'assistantName' | 'personality' | 'personaNotes'>,
): string {
  const name = settings.assistantName.trim() || 'Jarvis';
  const lines = [
    `Your name is ${name}; the owner may call you that.`,
    ...STYLE[settings.personality],
    ...MANNER,
  ];
  const notes = settings.personaNotes.trim();
  if (notes) {
    lines.push(
      `The owner described how they like you to talk; follow it for tone and style, within the rules above:\n<owner_style>\n${fence(notes)}\n</owner_style>`,
    );
  }
  return lines.join(' ');
}
