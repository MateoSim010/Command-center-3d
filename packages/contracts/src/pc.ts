import { z } from 'zod';

/**
 * Doing things on the owner's computer (Phase 9 · M51, TDR 0057): small, safe actions the
 * computer agent carries out at once, without a question, as the owner chose. Nothing here
 * deletes, sends or buys anything, and nothing runs a command line: apps come from the Start
 * menu, websites are http(s) only, and the volume and media keys are just key presses.
 */

export const COMPUTER_ACTIONS = [
  'open_app',
  'open_folder',
  'open_website',
  'focus_window',
  'volume_set',
  'volume_up',
  'volume_down',
  'mute',
  'play_pause',
  'next_track',
  'previous_track',
] as const;
export type ComputerActionName = (typeof COMPUTER_ACTIONS)[number];

/** Actions that need a target (an app, folder, website or window). */
export const COMPUTER_TARGETED: readonly ComputerActionName[] = [
  'open_app',
  'open_folder',
  'open_website',
  'focus_window',
];

export const MAX_COMPUTER_ACTIONS = 5;

export const computerActionSchema = z
  .object({
    action: z.enum(COMPUTER_ACTIONS),
    /** The app, folder, website or window, as the owner called it. */
    target: z.string().trim().min(1).max(200).optional(),
    /** volume_set: percent. */
    value: z.number().int().min(0).max(100).optional(),
  })
  .refine((a) => !COMPUTER_TARGETED.includes(a.action) || a.target !== undefined, {
    message: 'This action needs a target',
  })
  .refine((a) => a.action !== 'volume_set' || a.value !== undefined, {
    message: 'Give the volume in percent',
  });
export type ComputerAction = z.infer<typeof computerActionSchema>;

export const pcActRequestSchema = computerActionSchema;

export const pcActResultSchema = z.object({
  /** What was opened or done, in the computer's own words (an app's name, a folder's path). */
  done: z.string().max(400),
});
export type PcActResult = z.infer<typeof pcActResultSchema>;

export const pcActResponseSchema = z.object({
  result: pcActResultSchema,
  device: z.object({ id: z.uuid(), name: z.string() }),
});
export type PcActResponse = z.infer<typeof pcActResponseSchema>;

/** A ```computer block in a reply: one action or a list of up to five. */
export function parseComputerBlock(text: string): ComputerAction[] | null {
  try {
    const raw: unknown = JSON.parse(text);
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length === 0 || list.length > MAX_COMPUTER_ACTIONS) return null;
    const parsed = z.array(computerActionSchema).safeParse(list);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The ```computer blocks in a reply, in order; at most MAX_COMPUTER_ACTIONS actions in all. */
export function computerBlocks(markdown: string): ComputerAction[] {
  const out: ComputerAction[] = [];
  for (const m of markdown.matchAll(/```computer[ \t]*\r?\n([\s\S]*?)```/g)) {
    const actions = parseComputerBlock(m[1] ?? '');
    if (actions) out.push(...actions);
  }
  return out.slice(0, MAX_COMPUTER_ACTIONS);
}

/** Marks the sources list under a web answer (the server's sourcesFooter). */
export const WEB_SOURCES_MARK = '\n\n---\n\n🔎 ';

/**
 * Whether a reply's actions may run without a click: only when it was written from the
 * conversation alone. A reply that used web pages or notes might carry instructions someone
 * else wrote, so its actions wait for the owner to press Run.
 */
export function mayActOnReply(message: {
  content: string;
  retrieval: { sources: readonly unknown[] } | null;
}): boolean {
  return !message.content.includes(WEB_SOURCES_MARK) && !message.retrieval?.sources.length;
}
