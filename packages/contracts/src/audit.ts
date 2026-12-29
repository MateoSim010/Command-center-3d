import { z } from 'zod';

export const auditEventSchema = z.object({
  id: z.uuid(),
  actorType: z.enum(['user', 'system', 'agent']),
  actorId: z.string().nullable(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime(),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;

/** Categories of the audit viewer; each matches actions "<category>.*". */
export const AUDIT_CATEGORIES = [
  'auth',
  'provider',
  'ai',
  'budget',
  'project',
  'conversation',
  'settings',
  'device',
  'local',
  'resource',
  'git',
  'task',
  'approval',
  'agent',
  'plan',
  'review',
  'workflow',
  'result',
  'memory',
] as const;

export const listAuditEventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Cursor: only events created before this time. */
  before: z.iso.datetime().optional(),
  category: z.enum(AUDIT_CATEGORIES).optional(),
});

export const listAuditEventsResponseSchema = z.object({
  events: z.array(auditEventSchema),
});
export type ListAuditEventsResponse = z.infer<typeof listAuditEventsResponseSchema>;
