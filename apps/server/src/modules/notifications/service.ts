import {
  ALERT_BUNDLE_ITEMS,
  ALERT_BUNDLE_MS,
  listNotificationsQuerySchema,
  type Notification,
  type NotificationKind,
  type NotifySettings,
  notificationActions,
  notifySettings,
  type QuietHours,
  quietHoursSchema,
  TASK_PRIORITIES,
  type TaskPriority,
  updateNotificationRequestSchema,
  updateNotifySettingsRequestSchema,
  updateQuietHoursRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { PushNotice } from '../push/service.js';
import { inQuietHours } from './quiet.js';

const { notifications, userSettings } = schema;

const notFound = () => new AppError(404, 'not_found', 'Notification not found');
/** Titles and bodies are what the event is about (a task's title, an error); kept short. */
const MAX_TITLE = 200;
const MAX_BODY = 500;
/** How often waiting alerts are looked at. */
export const ALERTS_MS = 10_000;
/** Quiet hours the app suggests; off until the owner turns them on. */
const QUIET_UNTIL = '07:00';

export interface NewNotification {
  kind: NotificationKind;
  priority?: TaskPriority;
  /** What it is about, in the owner's or the work's own words (the app adds "Failed:" etc.). */
  title: string;
  body?: string | null;
  link?: string | null;
  source?: { type: string; id: string };
  /** One notification per event: the same key twice makes one. */
  dedupeKey?: string;
  /** Goes to devices at once, also in quiet hours (the owner chose this moment). */
  now?: boolean;
}

/** What producers call; it never throws (a notification must not break the work). */
export type Notify = (ownerId: string, n: NewNotification) => Promise<void>;
/** Marks the notifications about something read once it is dealt with. */
export type Resolve = (
  ownerId: string,
  source: { type: string; id: string },
  kind?: NotificationKind,
) => Promise<void>;

export type NotificationService = ReturnType<typeof createNotificationService>;

/**
 * Notifications (Phase 10 · M58, TDR 0064): the owner's inbox. Producers (tasks, schedules,
 * decisions, memory) call `notify`; the owner's level for the kind decides whether it is
 * stored, and whether devices show it. Something dealt with elsewhere (a plan approved) marks
 * its notification read.
 *
 * Alerts (M65, TDR 0071) are stored as waiting first. An urgent one goes out at once. Another one
 * goes out unless it is quiet for the owner or an alert went out in the last minute; then it
 * waits, and what waits goes out together. Waiting is stored, so a restart loses nothing.
 */
export function createNotificationService(deps: {
  db: Database;
  audit: AuditService;
  log: FastifyBaseLogger;
  /**
   * Sends an alert to the owner's devices while the app is closed (Web Push, M62). False: there
   * was no connection, try again later.
   */
  push?: (ownerId: string, notice: PushNotice) => Promise<boolean>;
}) {
  const { db, audit } = deps;

  async function levels(ownerId: string): Promise<NotifySettings> {
    const [row] = await db
      .select({ notify: userSettings.notify })
      .from(userSettings)
      .where(eq(userSettings.userId, ownerId))
      .limit(1);
    return notifySettings(row?.notify ?? null);
  }

  async function quietHours(ownerId: string): Promise<QuietHours> {
    const [row] = await db
      .select({
        from: userSettings.quietFrom,
        until: userSettings.quietUntil,
        timeZone: userSettings.quietTimeZone,
      })
      .from(userSettings)
      .where(eq(userSettings.userId, ownerId))
      .limit(1);
    return {
      from: row?.from ?? null,
      until: row?.until ?? QUIET_UNTIL,
      timeZone: row?.timeZone ?? 'UTC',
    };
  }

  type Row = typeof notifications.$inferSelect;

  /** Takes alerts that wait (one, the urgent ones, or all of the owner), so each goes out once. */
  const take = (ownerId: string, only: { id?: string; urgent?: boolean } = {}): Promise<Row[]> =>
    db
      .update(notifications)
      .set({ alertWaiting: false })
      .where(
        and(
          eq(notifications.ownerId, ownerId),
          eq(notifications.alertWaiting, true),
          ...(only.id ? [eq(notifications.id, only.id)] : []),
          ...(only.urgent ? [eq(notifications.priority, 'urgent')] : []),
        ),
      )
      .returning();

  async function toDevices(ownerId: string, rows: Row[]) {
    if (!rows.length || !deps.push) return;
    // Most important first, then newest.
    const weight = (r: Row) => TASK_PRIORITIES.indexOf(r.priority);
    const sorted = [...rows].sort(
      (a, b) => weight(b) - weight(a) || b.createdAt.getTime() - a.createdAt.getTime(),
    );
    const top = sorted[0]!;
    const reached = await deps.push(
      ownerId,
      sorted.length === 1
        ? {
            id: top.id,
            kind: top.kind,
            priority: top.priority,
            title: top.title,
            body: top.body,
            link: top.link,
          }
        : {
            id: top.id,
            kind: 'bundle',
            priority: top.priority,
            title: '',
            body: '',
            link: '/notifications',
            bundle: {
              count: sorted.length,
              items: sorted
                .slice(0, ALERT_BUNDLE_ITEMS)
                .map((r) => ({ kind: r.kind, title: r.title })),
            },
          },
    );
    if (reached) return;
    // No connection (a computer that just woke up, for example): they wait for the next look.
    await db
      .update(notifications)
      .set({ alertWaiting: true })
      .where(
        and(
          inArray(
            notifications.id,
            rows.map((r) => r.id),
          ),
          isNull(notifications.readAt),
        ),
      );
  }

  /** Sending goes on by itself: the work that made the alert does not wait for it. */
  const send = (ownerId: string, rows: Row[]) =>
    void toDevices(ownerId, rows).catch((err: unknown) =>
      deps.log.warn({ err }, 'could not send an alert'),
    );

  /** Sends what waits, unless it is quiet or an alert just went out; true when it sent. */
  async function sendWaiting(ownerId: string, now: Date): Promise<boolean> {
    if (inQuietHours(now, await quietHours(ownerId))) {
      // Urgent ones only wait here when there was no connection before.
      const urgent = await take(ownerId, { urgent: true });
      send(ownerId, urgent);
      return urgent.length > 0;
    }
    // Claimed in the database, so of many alerts at once one goes out and the others wait.
    const [claimed] = await db
      .insert(userSettings)
      .values({ userId: ownerId, alertsSentAt: now })
      .onConflictDoUpdate({
        target: userSettings.userId,
        set: { alertsSentAt: now },
        setWhere: sql`${userSettings.alertsSentAt} is null or ${userSettings.alertsSentAt} <= ${new Date(now.getTime() - ALERT_BUNDLE_MS).toISOString()}::timestamptz`,
      })
      .returning({ userId: userSettings.userId });
    if (!claimed) return false;
    const rows = await take(ownerId);
    send(ownerId, rows);
    return rows.length > 0;
  }

  const notify: Notify = async (ownerId, n) => {
    try {
      const level = (await levels(ownerId))[n.kind];
      if (level === 'off') return;
      const [row] = await db
        .insert(notifications)
        .values({
          ownerId,
          kind: n.kind,
          priority: n.priority ?? 'normal',
          title: n.title.trim().slice(0, MAX_TITLE) || '—',
          body: (n.body ?? '').trim().slice(0, MAX_BODY),
          link: n.link ?? null,
          sourceType: n.source?.type ?? null,
          sourceId: n.source?.id ?? null,
          dedupeKey: n.dedupeKey ?? null,
          alert: level === 'alert',
          alertWaiting: level === 'alert',
        })
        .onConflictDoNothing()
        .returning();
      // Only a new alert goes to devices: the same event twice (dedupe key) is sent once.
      if (!row?.alert) return;
      if (n.now || row.priority === 'urgent') send(ownerId, await take(ownerId, { id: row.id }));
      else await sendWaiting(ownerId, new Date());
    } catch (err) {
      deps.log.warn({ err, kind: n.kind }, 'could not store a notification');
    }
  };

  const resolve: Resolve = async (ownerId, source, kind) => {
    try {
      await db
        .update(notifications)
        .set({ readAt: new Date(), alertWaiting: false })
        .where(
          and(
            eq(notifications.ownerId, ownerId),
            eq(notifications.sourceType, source.type),
            eq(notifications.sourceId, source.id),
            isNull(notifications.readAt),
            ...(kind ? [eq(notifications.kind, kind)] : []),
          ),
        );
    } catch (err) {
      deps.log.warn({ err }, 'could not mark notifications read');
    }
  };

  const toNotification = (r: typeof notifications.$inferSelect): Notification => ({
    id: r.id,
    kind: r.kind,
    priority: r.priority,
    title: r.title,
    body: r.body,
    link: r.link,
    alert: r.alert,
    held: r.alertWaiting,
    read: r.readAt !== null,
    actions: notificationActions({ kind: r.kind, body: r.body, read: r.readAt !== null }),
    createdAt: r.createdAt.toISOString(),
  });

  async function unreadCount(ownerId: string): Promise<number> {
    const [row] = await db
      .select({ n: count() })
      .from(notifications)
      .where(and(eq(notifications.ownerId, ownerId), isNull(notifications.readAt)));
    return row?.n ?? 0;
  }

  return {
    notify,
    resolve,

    async list(ownerId: string, query: unknown) {
      const q = listNotificationsQuerySchema.parse(query);
      const rows = await db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.ownerId, ownerId),
            ...(q.unread === 'true' ? [isNull(notifications.readAt)] : []),
          ),
        )
        .orderBy(desc(notifications.createdAt))
        .limit(q.limit);
      return { notifications: rows.map(toNotification), unread: await unreadCount(ownerId) };
    },

    async setRead(ownerId: string, id: string, input: unknown): Promise<Notification> {
      const { read } = updateNotificationRequestSchema.parse(input);
      const [row] = await db
        .update(notifications)
        .set({ readAt: read ? new Date() : null, alertWaiting: false })
        .where(and(eq(notifications.id, id), eq(notifications.ownerId, ownerId)))
        .returning();
      if (!row) throw notFound();
      return toNotification(row);
    },

    async readAll(ownerId: string): Promise<number> {
      const rows = await db
        .update(notifications)
        .set({ readAt: new Date(), alertWaiting: false })
        .where(and(eq(notifications.ownerId, ownerId), isNull(notifications.readAt)))
        .returning({ id: notifications.id });
      return rows.length;
    },

    async remove(ownerId: string, id: string): Promise<void> {
      const rows = await db
        .delete(notifications)
        .where(and(eq(notifications.id, id), eq(notifications.ownerId, ownerId)))
        .returning({ id: notifications.id });
      if (!rows.length) throw notFound();
    },

    settings: levels,
    quietHours,

    /** Sends every alert that waited long enough; how many owners got one. */
    async runWaiting(now = new Date()): Promise<number> {
      const owners = await db
        .selectDistinct({ ownerId: notifications.ownerId })
        .from(notifications)
        .where(eq(notifications.alertWaiting, true));
      let sent = 0;
      for (const { ownerId } of owners) {
        try {
          if (await sendWaiting(ownerId, now)) sent++;
        } catch (err) {
          deps.log.warn({ err, ownerId }, 'could not send waiting alerts');
        }
      }
      return sent;
    },

    async updateQuietHours(ownerId: string, input: unknown): Promise<QuietHours> {
      const changes = updateQuietHoursRequestSchema.parse(input);
      const current = await quietHours(ownerId);
      const next = quietHoursSchema.parse({
        from: changes.from !== undefined ? changes.from : current.from,
        until: changes.until ?? current.until,
        timeZone: changes.timeZone ?? current.timeZone,
      });
      if (next.from === next.until) {
        throw new AppError(400, 'quiet_hours_empty', 'Quiet hours need a different start and end');
      }
      const values = {
        quietFrom: next.from,
        quietUntil: next.until,
        quietTimeZone: next.timeZone,
      };
      await db
        .insert(userSettings)
        .values({ userId: ownerId, ...values })
        .onConflictDoUpdate({
          target: userSettings.userId,
          set: { ...values, updatedAt: new Date() },
        });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'settings.quiet_hours',
        targetType: 'user',
        targetId: ownerId,
        metadata: changes,
      });
      return next;
    },

    async updateSettings(ownerId: string, input: unknown): Promise<NotifySettings> {
      const changes = updateNotifySettingsRequestSchema.parse(input);
      const chosen = Object.fromEntries(
        Object.entries(changes).filter(([, level]) => level !== undefined),
      );
      const next: NotifySettings = notifySettings({
        ...(await levels(ownerId)),
        ...(chosen as Record<string, string>),
      });
      await db
        .insert(userSettings)
        .values({ userId: ownerId, notify: next })
        .onConflictDoUpdate({
          target: userSettings.userId,
          set: { notify: next, updatedAt: new Date() },
        });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'settings.notifications',
        targetType: 'user',
        targetId: ownerId,
        metadata: changes,
      });
      return next;
    },
  };
}
