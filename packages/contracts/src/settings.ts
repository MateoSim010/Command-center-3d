import { z } from 'zod';

export const THEMES = ['dark', 'light', 'system'] as const;
export const LANGUAGES = ['en', 'nl', 'de'] as const;
export type Theme = (typeof THEMES)[number];
export type Language = (typeof LANGUAGES)[number];

/**
 * How the assistant comes across (Phase 9 · M49, TDR 0055): butler is calm and polite with a
 * dry humour, friendly is warm and casual, plain is short and neutral.
 */
export const PERSONALITIES = ['butler', 'friendly', 'plain'] as const;
export type Personality = (typeof PERSONALITIES)[number];
export const MAX_PERSONA_NOTES = 600;

export const userSettingsSchema = z.object({
  theme: z.enum(THEMES),
  language: z.enum(LANGUAGES),
  /** What the assistant is called, in replies and by voice. */
  assistantName: z.string().trim().min(1).max(40),
  personality: z.enum(PERSONALITIES),
  /** The owner's own words on how it should talk; empty for none. */
  personaNotes: z.string().trim().max(MAX_PERSONA_NOTES),
  /** Plans whose steps only read (analyse, research, summarise) start without approval (M54). */
  autoStartPlans: z.boolean(),
  /** Replies and agents get the owner's memories that fit the question (M57). */
  useMemory: z.boolean(),
});
export type UserSettings = z.infer<typeof userSettingsSchema>;

export const updateSettingsRequestSchema = userSettingsSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateSettingsRequest = z.input<typeof updateSettingsRequestSchema>;

export const settingsResponseSchema = z.object({ settings: userSettingsSchema });
