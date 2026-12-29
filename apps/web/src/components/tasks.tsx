import type { TaskPriority, TaskStatus } from '@acc/contracts';
import { type MessageKey, useT } from '../i18n/index.js';

export const TASK_STATUS: Record<TaskStatus, MessageKey> = {
  pending: 'tasks.status.pending',
  planning: 'tasks.status.planning',
  assigned: 'tasks.status.assigned',
  running: 'tasks.status.running',
  review: 'tasks.status.review',
  waiting_for_approval: 'tasks.status.waiting_for_approval',
  completed: 'tasks.status.completed',
  failed: 'tasks.status.failed',
  cancelled: 'tasks.status.cancelled',
};
const TASK_STYLE: Record<TaskStatus, string> = {
  pending: 'border-line text-faint',
  planning: 'border-accent/50 text-accent',
  assigned: 'border-accent/50 text-accent',
  running: 'border-accent/50 text-accent',
  review: 'border-accent/50 text-accent',
  waiting_for_approval: 'border-warn/50 text-warn',
  completed: 'border-ok/40 text-ok',
  failed: 'border-danger/40 text-danger',
  cancelled: 'border-line text-faint',
};

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const t = useT();
  return (
    <span
      data-testid="task-status"
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${TASK_STYLE[status]}`}
    >
      {t(TASK_STATUS[status])}
    </span>
  );
}

export const PRIORITY: Record<TaskPriority, MessageKey> = {
  low: 'tasks.priority.low',
  normal: 'tasks.priority.normal',
  high: 'tasks.priority.high',
  urgent: 'tasks.priority.urgent',
};

/** Shown only when it is not normal: most work is, and the list stays calm. */
export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  const t = useT();
  if (priority === 'normal') return null;
  const style =
    priority === 'urgent'
      ? 'border-danger/40 text-danger'
      : priority === 'high'
        ? 'border-warn/50 text-warn'
        : 'border-line text-faint';
  return (
    <span
      data-testid="task-priority"
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] ${style}`}
    >
      {t(PRIORITY[priority])}
    </span>
  );
}
