import { TASK_PRIORITIES, type TaskEvent, type TaskPriority, taskIsDone } from '@acc/contracts';
import { ArrowLeft, RotateCcw, Square } from 'lucide-react';
import { useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useAgents } from '../api/agents.js';
import { useCancelTask, useRetryTask, useTask, useUpdateTask } from '../api/tasks.js';
import { useAgentText } from '../components/agents.js';
import { Markdown } from '../components/Markdown.js';
import { PRIORITY, TASK_STATUS, TaskStatusBadge } from '../components/tasks.js';
import { Button, Card, FormError } from '../components/ui.js';
import { formatUsd, relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const STEP_STATUS: Record<NonNullable<TaskEvent['step']>['status'], MessageKey> = {
  waiting: 'plans.step.waiting',
  running: 'plans.step.running',
  review: 'plans.step.review',
  succeeded: 'plans.step.succeeded',
  failed: 'plans.step.failed',
  skipped: 'plans.step.skipped',
  canceled: 'plans.step.canceled',
};

function EventLine({ event }: { event: TaskEvent }) {
  const t = useT();
  const { language } = usePreferences();
  const text =
    event.kind === 'auto_started'
      ? t('tasks.event.autoStarted')
      : event.kind === 'retry'
        ? t('tasks.event.retry')
        : event.kind === 'scheduled'
          ? t('tasks.event.scheduled')
          : event.kind === 'step' && event.step
            ? t('tasks.event.step', {
                number: event.step.number,
                title: event.step.title,
                agent: event.step.agent,
                status: t(STEP_STATUS[event.step.status]),
              })
            : t(TASK_STATUS[event.status]);
  return (
    <li className="flex gap-3 text-sm" data-testid="task-event">
      <span className="w-20 shrink-0 text-xs text-faint">
        {relativeTime(event.createdAt, new Date(), language)}
      </span>
      <div className="min-w-0">
        <p className={event.kind === 'status' ? 'font-medium' : 'text-muted'}>{text}</p>
        {event.reason && <p className="text-xs text-muted">{event.reason}</p>}
      </div>
    </li>
  );
}

/** One task (M54): where it stands, its priority, its result and everything that happened. */
export function TaskPage() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const { id = '' } = useParams();
  const detail = useTask(id);
  const update = useUpdateTask();
  const cancel = useCancelTask();
  const retry = useRetryTask();
  const navigate = useNavigate();
  const agents = useAgents();
  const agentText = useAgentText();
  const priorityId = useId();
  const retryId = useId();
  const [retryAgent, setRetryAgent] = useState('');

  if (detail.isError) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-10">
        <FormError message={errorText(detail.error)} />
      </div>
    );
  }
  const task = detail.data?.task;
  // A queued run (M56) may be cancelled before it starts.
  const cancellable =
    task &&
    !taskIsDone(task.status) &&
    (task.kind === 'plan' || task.status === 'running' || task.status === 'pending');
  const queued = task && task.kind === 'run' && task.status === 'pending' && !task.runId;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <Link to="/activity" className="flex items-center gap-2 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> {t('nav.activity')}
      </Link>
      {task && detail.data && (
        <>
          <div className="flex items-start justify-between gap-4">
            <h1 className="text-xl font-semibold">{task.title}</h1>
            <TaskStatusBadge status={task.status} />
          </div>
          <Card className="text-sm">
            {task.description !== task.title && (
              <p className="mb-3 whitespace-pre-wrap text-muted">{task.description}</p>
            )}
            {task.status === 'waiting_for_approval' && (
              <p className="mb-3 text-warn" role="status">
                {t(task.kind === 'plan' ? 'tasks.approvePlan' : 'tasks.approveChanges')}
              </p>
            )}
            {queued && (
              <p className="mb-3 text-muted" role="status" data-testid="task-queued">
                {task.notBefore
                  ? t('tasks.retryAt', {
                      time: new Date(task.notBefore).toLocaleTimeString(language, {
                        hour: '2-digit',
                        minute: '2-digit',
                      }),
                    })
                  : t('tasks.queued')}
              </p>
            )}
            {task.error && <p className="mb-3 whitespace-pre-wrap text-danger">{task.error}</p>}
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-faint">{t('runs.project')}</dt>
                <dd>{task.projectName ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('tasks.agents')}</dt>
                <dd>{task.agents.join(', ') || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('runs.started')}</dt>
                <dd>{relativeTime(task.createdAt, new Date(), language)}</dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('tasks.cost')}</dt>
                <dd>
                  {t('tasks.costOf', {
                    cost: formatUsd(task.costUsd),
                    budget: formatUsd(task.budgetUsd),
                  })}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('tasks.timeLimit')}</dt>
                <dd>{t('tasks.minutes', { minutes: task.timeoutMin })}</dd>
              </div>
              {task.kind === 'run' && (
                <div>
                  <dt className="text-xs text-faint">{t('tasks.tries')}</dt>
                  <dd data-testid="task-tries">
                    {t('tasks.tryOf', { attempt: task.attempt, max: task.maxAttempts })}
                    {task.earlierRuns.map((run, i) => (
                      <span key={run}>
                        {' · '}
                        <Link to={`/activity/runs/${run}`} className="underline hover:text-fg">
                          {t('tasks.earlierTry', { number: i + 1 })}
                        </Link>
                      </span>
                    ))}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-xs text-faint">
                  <label htmlFor={priorityId}>{t('tasks.priority')}</label>
                </dt>
                <dd>
                  <select
                    id={priorityId}
                    className="mt-1 rounded-lg border border-line bg-bg px-2 py-1.5 text-sm"
                    value={task.priority}
                    disabled={update.isPending}
                    onChange={(e) =>
                      update.mutate({
                        id: task.id,
                        body: { priority: e.target.value as TaskPriority },
                      })
                    }
                  >
                    {TASK_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {t(PRIORITY[p])}
                      </option>
                    ))}
                  </select>
                </dd>
              </div>
            </dl>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {(task.planId || task.runId) && (
                <Link
                  to={
                    task.planId ? `/activity/plans/${task.planId}` : `/activity/runs/${task.runId}`
                  }
                  className="rounded-lg border border-line px-3 py-2 text-sm hover:border-accent/60 hover:bg-raised"
                >
                  {t(task.planId ? 'tasks.openPlan' : 'tasks.openRun')}
                </Link>
              )}
              {cancellable && (
                <Button
                  variant="ghost"
                  disabled={cancel.isPending}
                  onClick={() => cancel.mutate({ id: task.id, body: null })}
                >
                  <Square className="size-4" aria-hidden /> {t('tasks.cancel')}
                </Button>
              )}
            </div>
            {(task.status === 'failed' || task.status === 'cancelled') && (
              <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4">
                {task.kind === 'run' && agents.data && (
                  <label htmlFor={retryId} className="flex flex-col gap-1 text-xs text-faint">
                    {t('tasks.retryWith')}
                    <select
                      id={retryId}
                      className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm text-fg"
                      value={retryAgent}
                      onChange={(e) => setRetryAgent(e.target.value)}
                    >
                      <option value="">{task.agents[0] ?? '—'}</option>
                      {agents.data
                        .filter((a) => !a.pausedAt && a.name !== task.agents[0])
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {agentText.name(a)}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                <Button
                  variant="ghost"
                  disabled={retry.isPending}
                  onClick={() =>
                    retry.mutate(
                      { id: task.id, body: retryAgent ? { agentId: retryAgent } : {} },
                      { onSuccess: (next) => void navigate(`/activity/tasks/${next.id}`) },
                    )
                  }
                >
                  <RotateCcw className="size-4" aria-hidden /> {t('tasks.retry')}
                </Button>
              </div>
            )}
            <FormError message={errorText(update.error ?? cancel.error ?? retry.error)} />
          </Card>
          {task.result && (
            <Card>
              <h2 className="font-medium">{t('tasks.result')}</h2>
              <Markdown text={task.result} className="mt-3 text-sm" />
            </Card>
          )}
          <Card>
            <h2 className="font-medium">{t('tasks.history')}</h2>
            <ol className="mt-3 flex flex-col gap-2" aria-label={t('tasks.history')}>
              {detail.data.events.map((e) => (
                <EventLine key={e.id} event={e} />
              ))}
            </ol>
          </Card>
        </>
      )}
    </div>
  );
}
