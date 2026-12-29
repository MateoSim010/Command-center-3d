import { z } from 'zod';
import { MAX_WORKFLOW_INPUT_BYTES, WORKFLOW_FILE_PATTERN, WORKFLOW_TIMEOUT } from './workflows.js';

/**
 * Workflow triggers (Phase 4 · M17): schedules and webhooks that start a workflow, and the retry
 * policy for the runs they start. A trigger runs the file as it is at that moment; a version that
 * was never approved waits for the owner like a manual run.
 */

export const TRIGGER_KINDS = ['schedule', 'webhook'] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

export const RETRY_LIMITS = {
  /** Attempts in total, the first one included (1 = no retry). */
  maxAttempts: 5,
  defaultDelaySec: 60,
  minDelaySec: 10,
  maxDelaySec: 3600,
} as const;

/** The wait before attempt `next` (2, 3, …): the delay doubles each time, capped. */
export function retryDelayMs(delaySec: number, next: number): number {
  return Math.min(delaySec * 2 ** Math.max(0, next - 2), RETRY_LIMITS.maxDelaySec * 4) * 1000;
}

// ── Cron (five fields: minute hour day-of-month month day-of-week), in the server's time zone ──

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 7 },
] as const;

export interface Cron {
  minutes: Set<number>;
  hours: Set<number>;
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  /** Cron's rule: when both day fields are restricted, either one matching is enough. */
  daysRestricted: boolean;
  weekdaysRestricted: boolean;
}

function parseField(text: string, min: number, max: number, name: string): Set<number> {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m?.[1]) throw new Error(`Invalid ${name}: “${part}”`);
    const step = m[2] ? Number(m[2]) : 1;
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-').map(Number);
      lo = a ?? min;
      hi = b ?? (m[2] ? max : lo);
    }
    if (step < 1 || lo < min || hi > max || lo > hi) {
      throw new Error(`Invalid ${name}: “${part}” (allowed ${min}–${max})`);
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** Parses a five-field cron expression; throws a readable error when it is not one. */
export function parseCron(expression: string): Cron {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error('Use five fields: minute hour day-of-month month day-of-week');
  }
  const sets = FIELDS.map((f, i) => parseField(parts[i] ?? '', f.min, f.max, f.name));
  const weekdays = new Set([...(sets[4] ?? [])].map((d) => d % 7));
  return {
    minutes: sets[0] ?? new Set(),
    hours: sets[1] ?? new Set(),
    days: sets[2] ?? new Set(),
    months: sets[3] ?? new Set(),
    weekdays,
    daysRestricted: parts[2] !== '*',
    weekdaysRestricted: parts[4] !== '*',
  };
}

function dayMatches(c: Cron, d: Date): boolean {
  const dom = c.days.has(d.getDate());
  const dow = c.weekdays.has(d.getDay());
  if (c.daysRestricted && c.weekdaysRestricted) return dom || dow;
  return dom && dow;
}

/** The first minute after `after` that the expression matches (local time), within ~5 years. */
export function nextCronTime(expression: string | Cron, after: Date): Date | null {
  const c = typeof expression === 'string' ? parseCron(expression) : expression;
  const t = new Date(after.getTime());
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  const limit = after.getTime() + 5 * 366 * 24 * 60 * 60 * 1000;
  while (t.getTime() <= limit) {
    if (!c.months.has(t.getMonth() + 1)) {
      t.setMonth(t.getMonth() + 1, 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(c, t)) {
      t.setDate(t.getDate() + 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    if (!c.hours.has(t.getHours())) {
      t.setHours(t.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!c.minutes.has(t.getMinutes())) {
      t.setMinutes(t.getMinutes() + 1, 0, 0);
      continue;
    }
    return t;
  }
  return null;
}

/** A five-field cron expression, checked by parsing it. */
export const cronSchema = z
  .string()
  .trim()
  .max(100)
  .superRefine((value, ctx) => {
    try {
      parseCron(value);
    } catch (err) {
      ctx.addIssue({ code: 'custom', message: err instanceof Error ? err.message : 'Invalid' });
    }
  });

function utf8Length(text: string): number {
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

const inputSchema = z
  .unknown()
  .refine(
    (v) => utf8Length(JSON.stringify(v ?? null)) <= MAX_WORKFLOW_INPUT_BYTES,
    'The input is too large',
  );

const policy = {
  timeoutSec: z.number().int().min(1).max(WORKFLOW_TIMEOUT.maxSec).optional(),
  maxAttempts: z.number().int().min(1).max(RETRY_LIMITS.maxAttempts).optional(),
  retryDelaySec: z
    .number()
    .int()
    .min(RETRY_LIMITS.minDelaySec)
    .max(RETRY_LIMITS.maxDelaySec)
    .optional(),
};

export const createWorkflowTriggerRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('schedule'),
    file: z.string().regex(WORKFLOW_FILE_PATTERN),
    cron: cronSchema,
    input: inputSchema.optional(),
    ...policy,
  }),
  z.object({
    kind: z.literal('webhook'),
    file: z.string().regex(WORKFLOW_FILE_PATTERN),
    ...policy,
  }),
]);
export type CreateWorkflowTriggerRequest = z.input<typeof createWorkflowTriggerRequestSchema>;

export const updateWorkflowTriggerRequestSchema = z.object({
  enabled: z.boolean().optional(),
  cron: cronSchema.optional(),
  input: inputSchema.optional(),
  ...policy,
});
export type UpdateWorkflowTriggerRequest = z.input<typeof updateWorkflowTriggerRequestSchema>;

export const workflowTriggerSchema = z.object({
  id: z.uuid(),
  repositoryId: z.uuid(),
  repositoryLabel: z.string().nullable(),
  file: z.string(),
  kind: z.enum(TRIGGER_KINDS),
  cron: z.string().nullable(),
  input: z.unknown(),
  timeoutSec: z.number().int(),
  maxAttempts: z.number().int(),
  retryDelaySec: z.number().int(),
  enabled: z.boolean(),
  /** For a webhook: the path to POST to (the token goes in the Authorization header). */
  webhookPath: z.string().nullable(),
  lastFiredAt: z.iso.datetime().nullable(),
  nextRunAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type WorkflowTrigger = z.infer<typeof workflowTriggerSchema>;

export const workflowTriggerResponseSchema = z.object({
  trigger: workflowTriggerSchema,
  /** A new webhook's token: shown once, stored only as a hash. */
  token: z.string().optional(),
});
export const listWorkflowTriggersResponseSchema = z.object({
  triggers: z.array(workflowTriggerSchema),
});

export const WEBHOOK_PATH_PREFIX = '/api/v1/hooks/workflows/';
