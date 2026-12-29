import { z } from 'zod';

/**
 * Screen tasks from a conversation (Phase 9 · M52, TDR 0058): a reply proposes a task for a
 * screen agent in a ```screen block. The owner approves it once with Start; the agent then
 * works while they watch, and asks first before anything that cannot be undone.
 */
export const screenTaskSchema = z.object({
  /** What to do, as clear steps, and what "done" looks like. */
  task: z.string().trim().min(1).max(4000),
  /** A saved screen agent to use, by the name the owner said. */
  agent: z.string().trim().min(1).max(80).optional(),
  /** A short name for the task, also offered as the name when saving it as an agent. */
  title: z.string().trim().min(1).max(80).optional(),
});
export type ScreenTask = z.infer<typeof screenTaskSchema>;

export function parseScreenBlock(text: string): ScreenTask | null {
  try {
    const parsed = screenTaskSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
