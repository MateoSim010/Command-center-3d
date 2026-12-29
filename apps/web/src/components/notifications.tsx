import {
  ALERT_BUNDLE_ITEMS,
  type DailySummary,
  type Notification,
  type NotificationAction,
  type NotificationKind,
  parseDailySummary,
  type TaskPriority,
} from '@acc/contracts';
import { type MessageKey, useT } from '../i18n/index.js';

export const KIND_HEADING: Record<NotificationKind, MessageKey> = {
  approval_needed: 'inbox.kind.approval_needed',
  task_failed: 'inbox.kind.task_failed',
  task_completed: 'inbox.kind.task_completed',
  schedule_failed: 'inbox.kind.schedule_failed',
  decision_proposed: 'inbox.kind.decision_proposed',
  memory_proposed: 'inbox.kind.memory_proposed',
  daily_briefing: 'inbox.kind.daily_briefing',
};

export const KIND_SETTING: Record<NotificationKind, MessageKey> = {
  approval_needed: 'inbox.setting.approval_needed',
  task_failed: 'inbox.setting.task_failed',
  task_completed: 'inbox.setting.task_completed',
  schedule_failed: 'inbox.setting.schedule_failed',
  decision_proposed: 'inbox.setting.decision_proposed',
  memory_proposed: 'inbox.setting.memory_proposed',
  daily_briefing: 'inbox.setting.daily_briefing',
};

const DAILY_PART: [keyof DailySummary, MessageKey][] = [
  ['completed', 'daily.completed'],
  ['failed', 'daily.failed'],
  ['waiting', 'daily.waiting'],
  ['running', 'daily.running'],
  ['queued', 'daily.queued'],
];

/** The counts of a daily briefing in words: "9 done · 2 waiting for you" (M64). */
export function dailyText(s: DailySummary, t: ReturnType<typeof useT>): string {
  const parts = DAILY_PART.filter(([k]) => s[k] > 0).map(([k, key]) => t(key, { count: s[k] }));
  return parts.length ? parts.join(' · ') : t('daily.none');
}

/** The buttons of a notification (M63). */
export const ACTION_LABEL: Record<NotificationAction, MessageKey> = {
  approve: 'inbox.action.approve',
  decline: 'inbox.action.decline',
  retry: 'inbox.action.retry',
};

export const PRIORITY_CLASS: Record<TaskPriority, string> = {
  low: 'text-faint',
  normal: 'text-muted',
  high: 'text-warn',
  urgent: 'text-danger',
};

/** The heading and text of a notification in the owner's language: "Failed: <task>". */
export function useNotificationText() {
  const t = useT();
  return (n: Pick<Notification, 'kind' | 'title' | 'body'>): [string, string] => {
    const heading = t(KIND_HEADING[n.kind], { title: n.title });
    const daily = n.kind === 'daily_briefing' ? parseDailySummary(n.body) : null;
    const body =
      n.kind === 'approval_needed'
        ? t(n.body === 'plan' ? 'inbox.approvePlan' : 'inbox.approveChanges')
        : daily
          ? dailyText(daily, t)
          : n.body;
    return [heading, body];
  };
}

/** Several alerts as one (M65): how many, and the first few by name, as the service worker does. */
export function bundleText(
  news: readonly Pick<Notification, 'kind' | 'title' | 'body'>[],
  count: number,
  text: ReturnType<typeof useNotificationText>,
  t: ReturnType<typeof useT>,
): [string, string] {
  const lines = news.slice(0, ALERT_BUNDLE_ITEMS).map((n) => text(n)[0]);
  if (count > lines.length) lines.push(t('inbox.bundleMore', { count: count - lines.length }));
  return [t('inbox.bundle', { count }), lines.join('\n')];
}
