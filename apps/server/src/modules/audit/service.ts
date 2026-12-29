import type { AuditEvent } from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, desc, eq, like, lt, or, type SQL } from 'drizzle-orm';

const { auditEvents } = schema;

export interface AuditInput {
  actorType: 'user' | 'system' | 'agent';
  actorId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  /** Whose audit log shows the event. Defaults to the actor for user actions. */
  ownerId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditQuery {
  limit: number;
  /** Only events older than this (cursor for "load more"). */
  before?: string | undefined;
  /** Action prefix, e.g. "auth" matches auth.login, auth.logout, … */
  category?: string | undefined;
}

export type AuditService = ReturnType<typeof createAuditService>;

/**
 * Append-only audit log (spec §9.4). There is deliberately no update or delete function.
 * Metadata must never contain secrets, passwords, or tokens.
 */
export function createAuditService(db: Database) {
  return {
    record: async (event: AuditInput): Promise<void> => {
      await db.insert(auditEvents).values({
        actorType: event.actorType,
        actorId: event.actorId ?? null,
        action: event.action,
        targetType: event.targetType ?? null,
        targetId: event.targetId ?? null,
        ownerId:
          event.ownerId !== undefined
            ? event.ownerId
            : event.actorType === 'user'
              ? (event.actorId ?? null)
              : null,
        metadata: event.metadata ?? {},
      });
    },

    /** The user's audit log (events they own, performed or were targeted by), newest first. */
    listForUser: async (userId: string, q: AuditQuery): Promise<AuditEvent[]> => {
      const filters: SQL[] = [
        or(
          eq(auditEvents.ownerId, userId),
          eq(auditEvents.actorId, userId),
          eq(auditEvents.targetId, userId),
        )!,
      ];
      if (q.before) filters.push(lt(auditEvents.createdAt, new Date(q.before)));
      if (q.category) filters.push(like(auditEvents.action, `${q.category}.%`));
      const rows = await db
        .select()
        .from(auditEvents)
        .where(and(...filters))
        .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
        .limit(q.limit);
      return rows.map(({ ownerId: _owner, ...r }) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
      }));
    },
  };
}
