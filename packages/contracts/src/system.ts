import { z } from 'zod';

/**
 * System health and maintenance (Phase 6 · M38, spec §13.6 and §21): checks of the parts the
 * Command Center depends on, with advice when one needs the owner, and low-risk maintenance
 * that runs on its own.
 */

export const SYSTEM_CHECK_IDS = [
  'server',
  'database',
  'disk',
  'backups',
  'computers',
  'providers',
  'failures',
  'budget',
] as const;
export type SystemCheckId = (typeof SYSTEM_CHECK_IDS)[number];

export const SYSTEM_STATUSES = ['ok', 'warning', 'error'] as const;
export type SystemStatus = (typeof SYSTEM_STATUSES)[number];

export const systemCheckSchema = z.object({
  id: z.enum(SYSTEM_CHECK_IDS),
  status: z.enum(SYSTEM_STATUSES),
  /** Measured values; the app words them per check (no prose from the server). */
  facts: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});
export type SystemCheck = z.infer<typeof systemCheckSchema>;

/** What the low-risk maintenance removes or does, by name. */
export const MAINTENANCE_TASKS = ['expired_sessions', 'old_pairing_codes', 'analyze'] as const;
export type MaintenanceTask = (typeof MAINTENANCE_TASKS)[number];

export const maintenanceRunSchema = z.object({
  at: z.iso.datetime(),
  actor: z.enum(['user', 'system']),
  /** Rows removed per task; analyze counts the tables it refreshed. */
  done: z.record(z.string(), z.number().int()),
});
export type MaintenanceRun = z.infer<typeof maintenanceRunSchema>;

export const systemHealthResponseSchema = z.object({
  checkedAt: z.iso.datetime(),
  overall: z.enum(SYSTEM_STATUSES),
  checks: z.array(systemCheckSchema),
  maintenance: z.object({ last: maintenanceRunSchema.nullable() }),
});
export type SystemHealthResponse = z.infer<typeof systemHealthResponseSchema>;

export const maintenanceResponseSchema = z.object({ run: maintenanceRunSchema });
