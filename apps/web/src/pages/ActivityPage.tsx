import {
  RUN_LIMITS,
  TASK_LIMITS,
  TASK_PRIORITIES,
  type TaskPriority,
  taskTitle,
  usesDesktop,
  usesWorkspace,
} from '@acc/contracts';
import { Bot, CalendarClock, ListChecks, Play, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAgents, useRuns, useStartRun } from '../api/agents.js';
import { useDesktopStatus } from '../api/desktop.js';
import { useDevices } from '../api/devices.js';
import { useResources } from '../api/knowledge.js';
import { useCreatePlan, usePlans } from '../api/plans.js';
import { useProjects } from '../api/projects.js';
import {
  useCreateTask,
  useCreateTaskSchedule,
  useDeleteTaskSchedule,
  useTaskSchedules,
  useTasks,
  useUpdateTaskSchedule,
} from '../api/tasks.js';
import { RunStatusBadge, useAgentText } from '../components/agents.js';
import { PRIORITY, PriorityBadge, TaskStatusBadge } from '../components/tasks.js';
import { Button, Card, FormError } from '../components/ui.js';
import { formatUsd, relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { PlanStatusBadge } from './PlanPage.js';

const fieldClass =
  'rounded-lg border border-line bg-bg px-3 py-2.5 text-sm text-fg focus:border-accent focus:outline-none';

/** Give an agent a task in a project. */
function StartRunCard() {
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const agentName = useAgentText().name;
  const agents = useAgents();
  const projects = useProjects();
  const start = useStartRun();
  const id = useId();
  const [agentId, setAgentId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [task, setTask] = useState('');
  const [maxSteps, setMaxSteps] = useState(20);
  const [budgetUsd, setBudgetUsd] = useState(1);
  const [repositoryId, setRepositoryId] = useState('');
  const chosenAgent = agentId || agents.data?.[0]?.id || '';
  const chosenProject = projectId || projects.data?.[0]?.id || '';
  const agent = agents.data?.find((a) => a.id === chosenAgent);
  const changesFiles = agent ? usesWorkspace(agent.tools) : false;
  const repositories = (useResources(chosenProject).data ?? []).filter(
    (r) => r.kind === 'repository',
  );
  const chosenRepository = repositories.some((r) => r.id === repositoryId)
    ? repositoryId
    : (repositories[0]?.id ?? '');
  const missingRepository = changesFiles && !chosenRepository;
  // Desktop control (M26): which computer, and whether each step waits for a yes.
  const operatesDesktop = agent ? usesDesktop(agent.tools) : false;
  const computers = (useDevices().data ?? []).filter((d) => d.kind === 'agent');
  const [deviceId, setDeviceId] = useState('');
  const [askEachStep, setAskEachStep] = useState(true);
  const chosenDevice = computers.some((d) => d.id === deviceId)
    ? deviceId
    : (computers.find((d) => d.desktop)?.id ?? computers[0]?.id ?? '');
  const desktopStatus = useDesktopStatus(operatesDesktop ? chosenDevice : '');
  const desktopNotReady = operatesDesktop && desktopStatus.data?.ready !== true;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!chosenAgent || !chosenProject || !task.trim() || missingRepository || desktopNotReady)
      return;
    start.mutate(
      {
        agentId: chosenAgent,
        body: {
          projectId: chosenProject,
          task: task.trim(),
          maxSteps,
          budgetUsd,
          ...(changesFiles && { repositoryId: chosenRepository }),
          ...(operatesDesktop && {
            deviceId: chosenDevice,
            desktopMode: askEachStep ? ('step' as const) : ('watch' as const),
          }),
        },
      },
      { onSuccess: (run) => void navigate(`/activity/runs/${run.id}`) },
    );
  };

  if (projects.data?.length === 0) {
    return (
      <Card>
        <h2 className="font-medium">{t('runs.new')}</h2>
        <p className="mt-2 text-sm text-muted">{t('runs.needProject')}</p>
      </Card>
    );
  }

  return (
    <Card>
      <h2 className="font-medium">{t('runs.new')}</h2>
      <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-agent`} className="text-sm text-muted">
              {t('runs.agent')}
            </label>
            <select
              id={`${id}-agent`}
              className={fieldClass}
              value={chosenAgent}
              onChange={(e) => setAgentId(e.target.value)}
            >
              {agents.data?.map((a) => (
                <option key={a.id} value={a.id}>
                  {agentName(a)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-project`} className="text-sm text-muted">
              {t('runs.project')}
            </label>
            <select
              id={`${id}-project`}
              className={fieldClass}
              value={chosenProject}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {changesFiles && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-repo`} className="text-sm text-muted">
              {t('runs.repository')}
            </label>
            {repositories.length > 0 ? (
              <select
                id={`${id}-repo`}
                className={fieldClass}
                value={chosenRepository}
                onChange={(e) => setRepositoryId(e.target.value)}
              >
                {repositories.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-sm text-faint">{t('runs.needRepository')}</p>
            )}
            <p className="text-xs text-faint">{t('runs.repositoryHint')}</p>
          </div>
        )}
        {operatesDesktop && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-device`} className="text-sm text-muted">
              {t('runs.computer')}
            </label>
            {computers.length > 0 ? (
              <select
                id={`${id}-device`}
                className={fieldClass}
                value={chosenDevice}
                onChange={(e) => setDeviceId(e.target.value)}
              >
                {computers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-sm text-faint">{t('runs.needComputer')}</p>
            )}
            {desktopStatus.data && (
              <p
                className={`text-xs ${desktopStatus.data.ready ? 'text-ok' : 'text-warn'}`}
                data-testid="desktop-ready"
              >
                {desktopStatus.data.ready ? t('runs.desktopReady') : desktopStatus.data.reason}
              </p>
            )}
            <label className="flex items-center gap-2 text-sm text-muted">
              <input
                type="checkbox"
                checked={askEachStep}
                onChange={(e) => setAskEachStep(e.target.checked)}
              />
              {t('desktop.askEachStep')}
            </label>
            <p className="text-xs text-faint">{t('runs.desktopHint')}</p>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-task`} className="text-sm text-muted">
            {t('runs.task')}
          </label>
          <textarea
            id={`${id}-task`}
            rows={3}
            className={fieldClass}
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder={t('runs.taskPlaceholder')}
          />
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer text-muted">{t('runs.limits')}</summary>
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm text-muted">
              {t('runs.maxSteps')}
              <input
                type="number"
                min={1}
                max={RUN_LIMITS.maxSteps}
                className={fieldClass}
                value={maxSteps}
                onChange={(e) => setMaxSteps(Number(e.target.value))}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-sm text-muted">
              {t('runs.budget')}
              <input
                type="number"
                min={0.01}
                max={RUN_LIMITS.maxBudgetUsd}
                step={0.01}
                className={fieldClass}
                value={budgetUsd}
                onChange={(e) => setBudgetUsd(Number(e.target.value))}
              />
            </label>
          </div>
          <p className="mt-2 text-xs text-faint">{t('runs.limitsHint')}</p>
        </details>
        <div>
          <Button
            type="submit"
            disabled={
              !task.trim() ||
              !chosenAgent ||
              missingRepository ||
              desktopNotReady ||
              start.isPending
            }
          >
            <Play className="size-4" aria-hidden /> {t('runs.start')}
          </Button>
        </div>
        <FormError message={errorText(start.error)} />
      </form>
    </Card>
  );
}

/** Give the orchestrator a goal: it drafts a plan for several agents, which you approve. */
function NewPlanCard() {
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const projects = useProjects();
  const create = useCreatePlan();
  const id = useId();
  const [projectId, setProjectId] = useState('');
  const [goal, setGoal] = useState('');
  const [repositoryId, setRepositoryId] = useState('');
  const chosenProject = projectId || projects.data?.[0]?.id || '';
  const repositories = (useResources(chosenProject).data ?? []).filter(
    (r) => r.kind === 'repository',
  );
  const chosenRepository = repositories.some((r) => r.id === repositoryId) ? repositoryId : '';

  if (!projects.data?.length) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!chosenProject || !goal.trim()) return;
    create.mutate(
      {
        projectId: chosenProject,
        goal: goal.trim(),
        ...(chosenRepository && { repositoryId: chosenRepository }),
      },
      { onSuccess: (plan) => void navigate(`/activity/plans/${plan.id}`) },
    );
  };

  return (
    <Card>
      <h2 className="font-medium">{t('plans.new')}</h2>
      <p className="mt-1 text-xs text-faint">{t('plans.newHint')}</p>
      <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-project`} className="text-sm text-muted">
              {t('plans.project')}
            </label>
            <select
              id={`${id}-project`}
              className={fieldClass}
              value={chosenProject}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-repo`} className="text-sm text-muted">
              {t('plans.repository')}
            </label>
            <select
              id={`${id}-repo`}
              className={fieldClass}
              value={chosenRepository}
              onChange={(e) => setRepositoryId(e.target.value)}
            >
              <option value="">{t('plans.noRepository')}</option>
              {repositories.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-goal`} className="text-sm text-muted">
            {t('plans.goal')}
          </label>
          <textarea
            id={`${id}-goal`}
            rows={3}
            className={fieldClass}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder={t('plans.goalPlaceholder')}
          />
        </div>
        <div>
          <Button type="submit" disabled={!goal.trim() || create.isPending}>
            <ListChecks className="size-4" aria-hidden /> {t('plans.create')}
          </Button>
        </div>
        <FormError message={errorText(create.error)} />
      </form>
    </Card>
  );
}

/** All work in one list (M54): plans and runs as tasks, open and most urgent first. */
function TasksCard() {
  const t = useT();
  const { language } = usePreferences();
  const tasks = useTasks();
  if (!tasks.data?.length) return null;
  return (
    <Card>
      <h2 className="font-medium">{t('tasks.title')}</h2>
      <p className="mt-1 text-xs text-faint">{t('tasks.intro')}</p>
      <ul className="mt-3 flex flex-col gap-2" aria-label={t('tasks.title')}>
        {tasks.data.map((task) => (
          <li key={task.id}>
            <Link
              to={`/activity/tasks/${task.id}`}
              className="block rounded-xl border border-line p-3 hover:border-accent/60 hover:bg-raised"
              data-testid="task-item"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="line-clamp-2 text-sm">{task.title}</p>
                <div className="flex shrink-0 items-center gap-1.5">
                  <PriorityBadge priority={task.priority} />
                  <TaskStatusBadge status={task.status} />
                </div>
              </div>
              <p className="mt-1 text-xs text-faint">
                {t(task.kind === 'plan' ? 'tasks.kind.plan' : 'tasks.kind.run')} ·{' '}
                {task.agents.join(', ') || '—'} · {task.projectName ?? '—'} ·{' '}
                {formatUsd(task.costUsd)} · {relativeTime(task.createdAt, new Date(), language)}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * New work (M56): one agent (queued until a run slot is free) or a plan by the orchestrator,
 * with a budget and a time limit; with a cron line it comes back on that schedule instead.
 */
function NewTaskCard() {
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const agentName = useAgentText().name;
  const agents = useAgents();
  const projects = useProjects();
  const create = useCreateTask();
  const schedule = useCreateTaskSchedule();
  const id = useId();
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [budgetUsd, setBudgetUsd] = useState(5);
  const [timeoutMin, setTimeoutMin] = useState(120);
  const [cron, setCron] = useState('');
  const [saved, setSaved] = useState(false);
  if (!projects.data?.length) return null;
  const chosenProject = projectId || projects.data[0]?.id || '';
  const busy = create.isPending || schedule.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const work = {
      description,
      projectId: chosenProject,
      priority,
      budgetUsd,
      ...(agentId && { agentId }),
    };
    if (cron.trim()) {
      schedule.mutate(
        { ...work, title: taskTitle(description), cron: cron.trim() },
        {
          onSuccess: () => {
            setDescription('');
            setCron('');
            setSaved(true);
          },
        },
      );
      return;
    }
    create.mutate(
      { ...work, timeoutMin },
      { onSuccess: (task) => void navigate(`/activity/tasks/${task.id}`) },
    );
  }

  return (
    <Card>
      <h2 className="font-medium">{t('tasks.new')}</h2>
      <p className="mt-1 text-xs text-faint">{t('tasks.newHint')}</p>
      <form onSubmit={submit} className="mt-3 flex flex-col gap-3" aria-label={t('tasks.new')}>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-work`} className="text-sm text-muted">
            {t('tasks.what')}
          </label>
          <textarea
            id={`${id}-work`}
            rows={2}
            className={fieldClass}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-project`} className="text-sm text-muted">
              {t('tasks.project')}
            </label>
            <select
              id={`${id}-project`}
              className={fieldClass}
              value={chosenProject}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-agent`} className="text-sm text-muted">
              {t('tasks.who')}
            </label>
            <select
              id={`${id}-agent`}
              className={fieldClass}
              value={agentId}
              onChange={(e) => setAgentId(e.target.value)}
            >
              <option value="">{t('tasks.byPlan')}</option>
              {agents.data
                ?.filter((a) => !a.pausedAt && !usesWorkspace(a.tools) && !usesDesktop(a.tools))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {agentName(a)}
                  </option>
                ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-priority`} className="text-sm text-muted">
              {t('tasks.priority')}
            </label>
            <select
              id={`${id}-priority`}
              className={fieldClass}
              value={priority}
              onChange={(e) => setPriority(e.target.value as TaskPriority)}
            >
              {TASK_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {t(PRIORITY[p])}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-budget`} className="text-sm text-muted">
              {t('tasks.budget')}
            </label>
            <input
              id={`${id}-budget`}
              type="number"
              min={0.01}
              max={TASK_LIMITS.maxBudgetUsd}
              step={0.01}
              className={fieldClass}
              value={budgetUsd}
              onChange={(e) => setBudgetUsd(Number(e.target.value))}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-time`} className="text-sm text-muted">
              {t('tasks.timeLimitMinutes')}
            </label>
            <input
              id={`${id}-time`}
              type="number"
              min={1}
              max={TASK_LIMITS.maxTimeoutMin}
              className={fieldClass}
              value={timeoutMin}
              disabled={Boolean(cron.trim())}
              onChange={(e) => setTimeoutMin(Number(e.target.value))}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-cron`} className="text-sm text-muted">
              {t('tasks.repeat')}
            </label>
            <input
              id={`${id}-cron`}
              className={fieldClass}
              value={cron}
              placeholder="0 7 * * 1-5"
              onChange={(e) => setCron(e.target.value)}
            />
          </div>
        </div>
        <p className="text-xs text-faint">{t('tasks.repeatHint')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={!description.trim() || busy}>
            {cron.trim() ? (
              <>
                <CalendarClock className="size-4" aria-hidden /> {t('tasks.saveSchedule')}
              </>
            ) : (
              <>
                <Play className="size-4" aria-hidden /> {t('tasks.start')}
              </>
            )}
          </Button>
          {saved && (
            <p className="text-sm text-muted" role="status">
              {t('tasks.scheduleSaved')}
            </p>
          )}
        </div>
        <FormError message={errorText(create.error ?? schedule.error)} />
      </form>
    </Card>
  );
}

/** Schedules (M56): each makes its task when it is due. */
function SchedulesCard() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const schedules = useTaskSchedules();
  const update = useUpdateTaskSchedule();
  const remove = useDeleteTaskSchedule();
  if (!schedules.data?.length) return null;
  const when = (iso: string) =>
    new Date(iso).toLocaleString(language, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  return (
    <Card>
      <h2 className="font-medium">{t('tasks.schedules')}</h2>
      <ul className="mt-3 flex flex-col gap-2" aria-label={t('tasks.schedules')}>
        {schedules.data.map((s) => (
          <li
            key={s.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-3"
            data-testid="schedule-item"
          >
            <div className="min-w-0">
              <p className="text-sm">{s.title}</p>
              <p className="mt-1 text-xs text-faint">
                <code>{s.cron}</code> · {s.agentName ?? t('tasks.byPlan')} · {s.projectName ?? '—'}{' '}
                ·{' '}
                {s.enabled && s.nextRunAt
                  ? t('tasks.nextRun', { time: when(s.nextRunAt) })
                  : t('tasks.scheduleOff')}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-2 text-sm text-muted">
                <input
                  type="checkbox"
                  checked={s.enabled}
                  disabled={update.isPending}
                  onChange={(e) => update.mutate({ id: s.id, body: { enabled: e.target.checked } })}
                />
                {t('tasks.scheduleOn')}
              </label>
              <Button
                variant="ghost"
                aria-label={t('tasks.deleteSchedule', { title: s.title })}
                disabled={remove.isPending}
                onClick={() => remove.mutate(s.id)}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <FormError message={errorText(update.error ?? remove.error)} />
    </Card>
  );
}

function PlansCard() {
  const t = useT();
  const { language } = usePreferences();
  const plans = usePlans();
  if (!plans.data?.length) return null;
  return (
    <Card>
      <h2 className="font-medium">{t('plans.title')}</h2>
      <ul className="mt-3 flex flex-col gap-2" aria-label={t('plans.title')}>
        {plans.data.map((p) => (
          <li key={p.id}>
            <Link
              to={`/activity/plans/${p.id}`}
              className="block rounded-xl border border-line p-3 hover:border-accent/60 hover:bg-raised"
              data-testid="plan-item"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="line-clamp-2 text-sm">{p.goal}</p>
                <PlanStatusBadge status={p.status} />
              </div>
              <p className="mt-1 text-xs text-faint">
                {p.projectName ?? '—'} · {relativeTime(p.createdAt, new Date(), language)}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function RunsCard() {
  const t = useT();
  const { language } = usePreferences();
  const runs = useRuns();
  return (
    <Card>
      <h2 className="font-medium">{t('runs.title')}</h2>
      {runs.data?.length === 0 && <p className="mt-2 text-sm text-faint">{t('runs.none')}</p>}
      <ul className="mt-3 flex flex-col gap-2" aria-label={t('runs.title')}>
        {runs.data?.map((r) => (
          <li key={r.id}>
            <Link
              to={`/activity/runs/${r.id}`}
              className="block rounded-xl border border-line p-3 hover:border-accent/60 hover:bg-raised"
              data-testid="run-item"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="line-clamp-2 text-sm">{r.task}</p>
                <RunStatusBadge status={r.status} />
              </div>
              <p className="mt-1 text-xs text-faint">
                {r.agentName} · {r.projectName ?? '—'} ·{' '}
                {t('runs.stepsOf', { steps: r.steps, max: r.maxSteps })} · {formatUsd(r.costUsd)} ·{' '}
                {relativeTime(r.createdAt, new Date(), language)}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function AgentsCard() {
  const t = useT();
  const text = useAgentText();
  const agents = useAgents();
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{t('agents.title')}</h2>
        <Link
          to="/activity/agents/new"
          className="flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-raised"
        >
          <Plus className="size-4" aria-hidden /> {t('agents.new')}
        </Link>
      </div>
      <ul className="mt-3 flex flex-col gap-2" aria-label={t('agents.title')}>
        {agents.data?.map((a) => (
          <li key={a.id}>
            <Link
              to={`/activity/agents/${a.id}`}
              className="flex items-start gap-3 rounded-xl border border-line p-3 hover:border-accent/60 hover:bg-raised"
            >
              <Bot className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {text.name(a)}
                  {a.pausedAt && (
                    <span className="ml-2 rounded-full border border-warn/50 px-2 py-0.5 text-[11px] text-warn">
                      {t('agents.paused')}
                    </span>
                  )}
                </p>
                <p className="text-xs text-muted">{text.description(a)}</p>
                <p className="mt-1 text-xs text-faint">
                  {a.model ?? t('agents.modelAuto')} ·{' '}
                  {t('agents.toolCount', { count: a.tools.length })} ·{' '}
                  {t('agents.stats', { runs: a.stats.runs, succeeded: a.stats.succeeded })} ·{' '}
                  {formatUsd(a.stats.costUsd)}
                </p>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Activity Center (spec §5.2, Phase 3): give agents tasks and follow what they actually do. */
export function ActivityPage() {
  const t = useT();
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{t('nav.activity')}</h1>
          <p className="mt-1 text-sm text-muted">{t('runs.intro')}</p>
        </div>
        <Link
          to="/activity/live"
          className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-sm text-muted hover:border-accent/60 hover:text-fg"
        >
          {t('live.open')}
        </Link>
      </div>
      <TasksCard />
      <NewTaskCard />
      <SchedulesCard />
      <NewPlanCard />
      <PlansCard />
      <StartRunCard />
      <RunsCard />
      <AgentsCard />
    </div>
  );
}
