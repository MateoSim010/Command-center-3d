import { z } from 'zod';
import { TASK_PRIORITIES, TASK_STATUSES } from './tasks.js';
import { clockTimeSchema, timeZoneSchema } from './time.js';

/** The briefing looks back at most this far (M59). */
export const BRIEFING_MAX_DAYS = 30;
/** Without a moment to look back from, the briefing covers the last day. */
export const BRIEFING_DEFAULT_HOURS = 24;
/** At most this many tasks are listed; the counts cover them all. */
export const BRIEFING_MAX_ITEMS = 20;

export const briefingQuerySchema = z.object({
  /** From this moment on; the last time the owner marked the briefing seen, or a day. */
  since: z.iso.datetime({ offset: true }).optional(),
});

/** One task in the briefing: finished in the window, or still going or waiting now. */
export const briefingItemSchema = z.object({
  taskId: z.uuid(),
  title: z.string(),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  costUsd: z.number(),
  /** When it finished, or its last change while it is still open. */
  at: z.string(),
  error: z.string().nullable(),
});
export type BriefingItem = z.infer<typeof briefingItemSchema>;

/**
 * What happened while the owner was away (Phase 10 · M59, TDR 0065): only counted from the
 * stored history (tasks, runs, decisions, memories), never written by a model.
 */
export const briefingSchema = z.object({
  since: z.string(),
  until: z.string(),
  /** The last time the owner marked it seen; null before the first time. */
  seenAt: z.string().nullable(),
  tasks: z.object({
    completed: z.number().int(),
    failed: z.number().int(),
    cancelled: z.number().int(),
    /** Now, not only in the window. */
    running: z.number().int(),
    queued: z.number().int(),
    waiting: z.number().int(),
  }),
  runs: z.object({
    total: z.number().int(),
    succeeded: z.number().int(),
    failed: z.number().int(),
    costUsd: z.number(),
  }),
  /** Waiting for the owner now: proposed decisions and proposed memories. */
  proposals: z.object({ decisions: z.number().int(), memories: z.number().int() }),
  items: z.array(briefingItemSchema),
});
export type Briefing = z.infer<typeof briefingSchema>;

/** One agent run that is going now, with how far it is and what it costs. */
export const monitorRunSchema = z.object({
  runId: z.uuid(),
  taskId: z.uuid().nullable(),
  task: z.string(),
  steps: z.number().int(),
  maxSteps: z.number().int(),
  costUsd: z.number(),
  budgetUsd: z.number(),
  startedAt: z.string(),
  /** What it did last: a note, the tool it used, its answer or an error. */
  lastEvent: z
    .object({ kind: z.enum(['note', 'tool', 'answer', 'error']), text: z.string() })
    .nullable(),
});
export type MonitorRun = z.infer<typeof monitorRunSchema>;

export const monitorAgentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  paused: z.boolean(),
  running: z.array(monitorRunSchema),
  /** Run tasks waiting for this agent in the queue. */
  queued: z.number().int(),
  /** The last 24 hours. */
  day: z.object({
    runs: z.number().int(),
    succeeded: z.number().int(),
    failed: z.number().int(),
    costUsd: z.number(),
  }),
});
export type MonitorAgent = z.infer<typeof monitorAgentSchema>;

/** Agent monitoring (M59): every agent, what it does now and what it did in the last day. */
export const agentMonitorSchema = z.object({
  agents: z.array(monitorAgentSchema),
  totals: z.object({
    running: z.number().int(),
    queued: z.number().int(),
    dayCostUsd: z.number(),
  }),
});
export type AgentMonitor = z.infer<typeof agentMonitorSchema>;

/*
 * The daily briefing (Phase 11 · M64, TDR 0070): at a time the owner chooses, in their own time
 * zone, a notification with what happened since the day before, counted from the history. When a
 * voice satellite runs, it says it too.
 */

export const dailyBriefingSchema = z.object({
  /** "07:30" in the owner's time zone; null: off. */
  time: clockTimeSchema.nullable(),
  /** An IANA time zone such as Europe/Amsterdam. */
  timeZone: timeZoneSchema,
  /** A voice satellite that is running says it out loud. */
  speak: z.boolean(),
});
export type DailyBriefing = z.infer<typeof dailyBriefingSchema>;

export const updateDailyBriefingRequestSchema = dailyBriefingSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export const dailyBriefingResponseSchema = z.object({ daily: dailyBriefingSchema });

/** What the daily notification counts; stored as its body, the app puts it in words. */
export const dailySummarySchema = z.object({
  completed: z.number().int(),
  failed: z.number().int(),
  waiting: z.number().int(),
  running: z.number().int(),
  queued: z.number().int(),
});
export type DailySummary = z.infer<typeof dailySummarySchema>;

/** The body of a daily briefing notification, read back; null when it is not one. */
export function parseDailySummary(body: string): DailySummary | null {
  try {
    const parsed = dailySummarySchema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
