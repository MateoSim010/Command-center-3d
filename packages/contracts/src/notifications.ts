import { z } from 'zod';
import { TASK_PRIORITIES } from './tasks.js';
import { clockTimeSchema, timeZoneSchema } from './time.js';

/**
 * Notifications (Phase 10 · M58, TDR 0064): a stored inbox of what happened and what needs the
 * owner, with a priority and read/unread. Per kind, the owner chooses: off, only in the inbox,
 * or in the inbox and as a notification on their devices (while the app runs or is installed).
 */

export const NOTIFICATION_KINDS = [
  /** A plan to approve, or changes to merge. */
  'approval_needed',
  'task_failed',
  'task_completed',
  /** A schedule could not make its task. */
  'schedule_failed',
  /** An agent proposed a decision for a project. */
  'decision_proposed',
  /** An agent proposed something to remember. */
  'memory_proposed',
  /** The daily briefing at the owner's chosen time (M64); its body holds the counts. */
  'daily_briefing',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NOTIFY_LEVELS = [
  'off',
  /** Only in the inbox. */
  'inbox',
  /** In the inbox, and as a notification on the device. */
  'alert',
] as const;
export type NotifyLevel = (typeof NOTIFY_LEVELS)[number];

/** What happens to each kind until the owner chooses. */
export const NOTIFY_DEFAULTS: Record<NotificationKind, NotifyLevel> = {
  approval_needed: 'alert',
  task_failed: 'alert',
  task_completed: 'inbox',
  schedule_failed: 'alert',
  decision_proposed: 'inbox',
  memory_proposed: 'inbox',
  daily_briefing: 'alert',
};

export const notifySettingsSchema = z.object(
  Object.fromEntries(NOTIFICATION_KINDS.map((k) => [k, z.enum(NOTIFY_LEVELS)])) as Record<
    NotificationKind,
    z.ZodEnum<{ off: 'off'; inbox: 'inbox'; alert: 'alert' }>
  >,
);
export type NotifySettings = z.infer<typeof notifySettingsSchema>;

/** The owner's choices on top of the defaults (stored choices may miss newer kinds). */
export function notifySettings(stored: Partial<Record<string, string>> | null): NotifySettings {
  const out = { ...NOTIFY_DEFAULTS };
  for (const kind of NOTIFICATION_KINDS) {
    const level = stored?.[kind];
    if (level && (NOTIFY_LEVELS as readonly string[]).includes(level)) {
      out[kind] = level as NotifyLevel;
    }
  }
  return out;
}

/**
 * What the owner can do straight from a notification (Phase 11 · M63, TDR 0069): approve or
 * decline a plan that waits, or start a failed task again. The server checks again that the
 * action still fits before it does anything.
 */
export const NOTIFICATION_ACTIONS = ['approve', 'decline', 'retry'] as const;
export type NotificationAction = (typeof NOTIFICATION_ACTIONS)[number];

/** The actions a notification offers, from what it is about (none once it is read). */
export function notificationActions(n: {
  kind: NotificationKind;
  body: string;
  read?: boolean;
}): NotificationAction[] {
  if (n.read) return [];
  if (n.kind === 'approval_needed' && n.body === 'plan') return ['approve', 'decline'];
  if (n.kind === 'task_failed') return ['retry'];
  return [];
}

export const actOnNotificationRequestSchema = z.object({ action: z.enum(NOTIFICATION_ACTIONS) });
export const actOnNotificationResponseSchema = z.object({
  action: z.enum(NOTIFICATION_ACTIONS),
  /** The task it was done to (for a retry: the new task). */
  taskId: z.uuid(),
});

export const notificationSchema = z.object({
  id: z.uuid(),
  kind: z.enum(NOTIFICATION_KINDS),
  priority: z.enum(TASK_PRIORITIES),
  title: z.string(),
  body: z.string(),
  /** Where it leads in the app, e.g. /activity/tasks/… */
  link: z.string().nullable(),
  /** Shown on devices too (the owner's level for its kind was "alert" when it was made). */
  alert: z.boolean(),
  /** The alert waits (M65): it is quiet now, or it goes out together with others shortly. */
  held: z.boolean(),
  read: z.boolean(),
  /** What can be done from it (M63). */
  actions: z.array(z.enum(NOTIFICATION_ACTIONS)),
  createdAt: z.iso.datetime(),
});
export type Notification = z.infer<typeof notificationSchema>;

export const listNotificationsQuerySchema = z.object({
  unread: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const listNotificationsResponseSchema = z.object({
  notifications: z.array(notificationSchema),
  /** Unread, of all (not only those listed). */
  unread: z.number().int(),
});
export const updateNotificationRequestSchema = z.object({ read: z.boolean() });
export const notifySettingsResponseSchema = z.object({ settings: notifySettingsSchema });
export const updateNotifySettingsRequestSchema = notifySettingsSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

/*
 * Quiet hours and bundling (Phase 11 · M65, TDR 0073): during the owner's quiet hours only urgent
 * alerts go to devices; the others wait. Alerts that come close together arrive as one.
 */

/** After an alert, the next ones wait this long and go out together. */
export const ALERT_BUNDLE_MS = 60_000;
/** A bundle names at most this many notifications; the rest is a number. */
export const ALERT_BUNDLE_ITEMS = 3;

export const quietHoursSchema = z.object({
  /** "22:00" in the owner's time zone; null: no quiet hours. */
  from: clockTimeSchema.nullable(),
  /** The first moment that is not quiet any more; before `from` means the next morning. */
  until: clockTimeSchema,
  timeZone: timeZoneSchema,
});
export type QuietHours = z.infer<typeof quietHoursSchema>;

export const updateQuietHoursRequestSchema = quietHoursSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export const quietHoursResponseSchema = z.object({ quiet: quietHoursSchema });
