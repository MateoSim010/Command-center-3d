import { type AgentRun, type Task, taskIsDone } from '@acc/contracts';
import { ArrowLeft, Search } from 'lucide-react';
import { type FormEvent, type ReactNode, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useAgents, useRuns } from '../../api/agents.js';
import { useKnowledgeSearch } from '../../api/knowledge.js';
import { useProjects } from '../../api/projects.js';
import { useTask, useTasks } from '../../api/tasks.js';
import { useUsage } from '../../api/usage.js';
import { formatUsd, relativeTime } from '../../format.js';
import { usePreferences, useT } from '../../i18n/index.js';
import { notePath, Snippet } from '../../pages/KnowledgePage.js';
import { FLY, planeTransform } from '../../spatial/camera.js';
import {
  findAgent,
  findTask,
  matchByName,
  type SpaceSpec,
  withoutSpace,
} from '../../spatial/spaces.js';
import { Markdown } from '../Markdown.js';
import { ProjectOverview } from '../ProjectOverview.js';
import { PriorityBadge, TASK_STATUS, TaskStatusBadge } from '../tasks.js';
import { Chart } from '../visuals/Chart.js';
import type { ChartSpec } from '../visuals/specs.js';
import { ExplainSpace } from './ExplainSpace.js';
import { SPACE_ICON, SPACE_LABEL, useSpaceTitle } from './SpaceLink.js';

const linkClass = 'inline-flex min-h-11 items-center text-muted hover:text-fg';

const TOP = 6;

/** The largest rows by cost, the rest folded into one (charts get at most a few bars). */
function topRows(rows: { label: string; costUsd: number }[], other: string) {
  const sorted = rows.filter((r) => r.costUsd > 0).sort((a, b) => b.costUsd - a.costUsd);
  if (sorted.length <= TOP) return sorted;
  const rest = sorted.slice(TOP - 1).reduce((n, r) => n + r.costUsd, 0);
  return [...sorted.slice(0, TOP - 1), { label: other, costUsd: rest }];
}

function costChart(title: string, rows: { label: string; costUsd: number }[]): ChartSpec {
  return {
    type: 'bar',
    title,
    unit: '$',
    x: rows.map((r) => r.label.slice(0, 60)),
    series: [
      { name: title.slice(0, 60), values: rows.map((r) => Math.round(r.costUsd * 100) / 100) },
    ],
  };
}

/** Spending and use this month, from the Command Center's own records. */
function AnalyticsSpace() {
  const t = useT();
  const usage = useUsage().data;
  if (!usage) return <p className="text-sm text-faint">{t('app.loading')}</p>;
  const budget = usage.budgets.find((b) => b.projectId === null);
  const byProject = topRows(
    usage.byProject.map((r) => ({ label: r.projectName ?? t('space.inbox'), costUsd: r.costUsd })),
    t('space.other'),
  );
  const byModel = topRows(
    usage.byModel.map((r) => ({ label: r.model, costUsd: r.costUsd })),
    t('space.other'),
  );
  return (
    <div className="flex flex-col gap-6" data-testid="space-analytics">
      <dl className="grid grid-cols-3 gap-4">
        <div>
          <dt className="text-xs tracking-wide text-faint uppercase">{t('space.spentMonth')}</dt>
          <dd className="mt-1 text-3xl font-semibold tabular-nums">
            {formatUsd(usage.total.costUsd)}
          </dd>
        </div>
        <div>
          <dt className="text-xs tracking-wide text-faint uppercase">{t('space.budget')}</dt>
          <dd className="mt-1 text-3xl font-semibold tabular-nums">
            {budget ? formatUsd(budget.monthlyLimitUsd) : '—'}
          </dd>
        </div>
        <div>
          <dt className="text-xs tracking-wide text-faint uppercase">{t('space.replies')}</dt>
          <dd className="mt-1 text-3xl font-semibold tabular-nums">{usage.total.replies}</dd>
        </div>
      </dl>
      {usage.total.costUsd === 0 ? (
        <p className="text-sm text-muted">{t('space.nothingSpent')}</p>
      ) : (
        <div className="grid grid-cols-2 gap-6">
          {byProject.length > 0 && <Chart spec={costChart(t('space.byProject'), byProject)} />}
          {byModel.length > 0 && <Chart spec={costChart(t('space.byModel'), byModel)} />}
        </div>
      )}
      {usage.includesEstimates && <p className="text-xs text-faint">{t('space.estimates')}</p>}
    </div>
  );
}

/** A project: the one the AI named, or a choice when the name fits none. */
function ProjectSpace({ name }: { name: string | undefined }) {
  const t = useT();
  const projects = useProjects();
  const list = projects.data ?? [];
  const matched = name ? matchByName(list, name) : null;
  const [picked, setPicked] = useState<string | null>(null);
  const id = picked ?? matched?.id ?? null;
  const project = list.find((p) => p.id === id);
  if (!projects.data) return <p className="text-sm text-faint">{t('app.loading')}</p>;
  if (!project) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          {name ? t('space.projectUnknown', { name }) : t('space.projectPick')}
        </p>
        {list.length === 0 ? (
          <p className="text-sm text-faint">{t('space.projectsNone')}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {list.slice(0, 12).map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setPicked(p.id)}
                  className="flex min-h-11 w-full items-center rounded-xl border border-white/10 px-4 text-left text-sm hover:border-white/30 hover:bg-white/5"
                >
                  <span className="truncate">{p.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="space-project" data-project={project.id}>
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="truncate text-2xl font-semibold tracking-tight">{project.name}</h3>
        <Link to={`/projects/${project.id}`} className={`${linkClass} shrink-0 text-sm`}>
          {t('space.openProject')}
        </Link>
      </div>
      {project.description && <p className="text-sm text-muted">{project.description}</p>}
      <ProjectOverview projectId={project.id} />
    </div>
  );
}

/** Notes that match what the AI looked for; the owner can search again here. */
function KnowledgeSpace({ query }: { query: string | undefined }) {
  const t = useT();
  const [q, setQ] = useState(query ?? '');
  const [draft, setDraft] = useState(query ?? '');
  const search = useKnowledgeSearch(q, null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setQ(draft.trim());
  };
  const hits = search.data ?? [];
  return (
    <div className="flex flex-col gap-4" data-testid="space-knowledge">
      <form onSubmit={submit} className="flex items-center gap-2" role="search">
        <label htmlFor="space-search" className="sr-only">
          {t('space.searchNotes')}
        </label>
        <input
          id="space-search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t('space.searchNotes')}
          className="min-h-11 flex-1 rounded-full border border-white/15 bg-black/40 px-4 text-sm outline-none focus:border-white/40"
        />
        <button
          type="submit"
          aria-label={t('space.search')}
          className="flex size-11 items-center justify-center rounded-full border border-white/15 hover:border-white/40"
        >
          <Search className="size-4" aria-hidden />
        </button>
      </form>
      {!q ? (
        <p className="text-sm text-faint">{t('space.searchHint')}</p>
      ) : search.isPending ? (
        <p className="text-sm text-faint">{t('app.loading')}</p>
      ) : hits.length === 0 ? (
        <p className="text-sm text-muted">{t('space.noNotes', { query: q })}</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3">
          {hits.slice(0, 8).map((hit) => (
            <li key={`${hit.resourceId}:${hit.path}`}>
              <Link
                to={notePath(hit.resourceId, hit.path)}
                className="block h-full rounded-xl border border-white/10 p-4 hover:border-white/30 hover:bg-white/5"
              >
                <p className="truncate text-sm font-medium">{hit.title}</p>
                <p className="mt-0.5 truncate text-xs text-faint">{hit.projectName}</p>
                <p className="mt-2 line-clamp-3 text-sm text-muted">
                  <Snippet text={hit.snippet} />
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RunRow({ run }: { run: AgentRun }) {
  const t = useT();
  return (
    <li className="border-t border-white/5 first:border-t-0">
      <Link
        to={`/activity/runs/${run.id}`}
        className="flex min-h-11 items-center gap-3 py-1.5 text-sm hover:text-fg"
      >
        <span
          className={`size-2 shrink-0 rounded-full ${
            run.status === 'running'
              ? 'bg-warn'
              : run.status === 'succeeded'
                ? 'bg-ok'
                : run.status === 'failed'
                  ? 'bg-danger'
                  : 'bg-faint'
          }`}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">{run.agentName}</span>
          <span className="text-muted"> · {run.task}</span>
        </span>
        <span className="shrink-0 text-xs text-faint">{t(`runs.status.${run.status}`)}</span>
      </Link>
    </li>
  );
}

/** An agent and its work, or every agent at work when none is named. */
function AgentSpace({ spec }: { spec: SpaceSpec }) {
  const t = useT();
  const agents = useAgents();
  const runs = useRuns().data ?? [];
  const { name } = spec;
  const agent = findAgent(agents.data ?? [], spec);
  if (!agents.data) return <p className="text-sm text-faint">{t('app.loading')}</p>;
  const mine = agent ? runs.filter((r) => r.agentId === agent.id) : runs;
  const running = mine.filter((r) => r.status === 'running');
  const recent = mine.filter((r) => r.status !== 'running').slice(0, agent ? 8 : 6);
  return (
    <div className="flex flex-col gap-5" data-testid="space-agent" data-agent={agent?.id}>
      {agent ? (
        <div className="flex items-baseline justify-between gap-4">
          <div className="min-w-0">
            <h3 className="truncate text-2xl font-semibold tracking-tight">{agent.name}</h3>
            {agent.description && (
              <p className="mt-1 line-clamp-2 text-sm text-muted">{agent.description}</p>
            )}
          </div>
          <Link to={`/activity/agents/${agent.id}`} className={`${linkClass} shrink-0 text-sm`}>
            {t('space.openAgent')}
          </Link>
        </div>
      ) : (
        name && <p className="text-sm text-muted">{t('space.agentUnknown', { name })}</p>
      )}
      <div>
        <h3 className="mb-1 text-xs font-medium tracking-wide text-faint uppercase">
          {t('space.atWork', { count: running.length })}
        </h3>
        {running.length === 0 ? (
          <p className="text-sm text-faint">{t('space.noneRunning')}</p>
        ) : (
          <ul className="flex flex-col">
            {running.map((r) => (
              <RunRow key={r.id} run={r} />
            ))}
          </ul>
        )}
      </div>
      {recent.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-medium tracking-wide text-faint uppercase">
            {t('space.recentRuns')}
          </h3>
          <ul className="flex flex-col">
            {recent.map((r) => (
              <RunRow key={r.id} run={r} />
            ))}
          </ul>
        </div>
      )}
      {!agent && (
        <Link to="/activity" className={`${linkClass} text-sm`}>
          {t('spatial.openActivity')}
        </Link>
      )}
    </div>
  );
}

/** One task as a row; in the world it opens the task's space, elsewhere its page. */
function TaskRow({
  task,
  onOpen,
}: {
  task: Task;
  onOpen?: ((spec: SpaceSpec) => void) | undefined;
}) {
  const inner = (
    <>
      <span className="min-w-0 flex-1 truncate">{task.title}</span>
      <TaskStatusBadge status={task.status} />
    </>
  );
  const className =
    'flex min-h-11 w-full items-center gap-3 py-1.5 text-left text-sm hover:text-fg';
  return (
    <li className="border-t border-white/5 first:border-t-0" data-testid="space-task-row">
      {onOpen ? (
        <button
          type="button"
          className={className}
          onClick={() => onOpen({ kind: 'task', id: task.id, title: task.title })}
        >
          {inner}
        </button>
      ) : (
        <Link to={`/activity/tasks/${task.id}`} className={className}>
          {inner}
        </Link>
      )}
    </li>
  );
}

/** One task: its state, cost and history, with the way to its page. */
function TaskDetailView({ id }: { id: string }) {
  const t = useT();
  const { language } = usePreferences();
  const detail = useTask(id);
  if (detail.isError) return <p className="text-sm text-muted">{t('space.taskGone')}</p>;
  if (!detail.data) return <p className="text-sm text-faint">{t('app.loading')}</p>;
  const { task, events } = detail.data;
  const outcome = task.status === 'failed' ? task.error : task.result;
  return (
    <div className="flex flex-col gap-5" data-testid="space-task" data-task={task.id}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <TaskStatusBadge status={task.status} />
            <PriorityBadge priority={task.priority} />
          </div>
          <p className="mt-2 text-sm text-muted">
            {[task.projectName, task.agents.join(', ')].filter(Boolean).join(' · ')}
          </p>
          <p className="mt-1 text-xs text-faint">
            {t('space.taskCost', {
              cost: formatUsd(task.costUsd),
              budget: formatUsd(task.budgetUsd),
            })}
            {task.maxAttempts > 1 &&
              ` · ${t('space.taskTry', { attempt: task.attempt, max: task.maxAttempts })}`}
          </p>
        </div>
        <Link to={`/activity/tasks/${task.id}`} className={`${linkClass} shrink-0 text-sm`}>
          {t('space.openTask')}
        </Link>
      </div>
      {outcome && (
        <p
          className={`line-clamp-4 text-sm whitespace-pre-wrap ${task.status === 'failed' ? 'text-danger' : ''}`}
        >
          {outcome}
        </p>
      )}
      {events.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-medium tracking-wide text-faint uppercase">
            {t('space.taskHistory')}
          </h3>
          <ol className="flex flex-col gap-1 text-sm">
            {events.slice(-6).map((e) => (
              <li key={e.id} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate">
                  {e.step ? `${e.step.number}. ${e.step.title}` : t(TASK_STATUS[e.status])}
                  {e.reason && <span className="text-muted"> · {e.reason}</span>}
                </span>
                <span className="shrink-0 text-xs text-faint">
                  {relativeTime(e.createdAt, new Date(), language)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

/** A task, by id or by the name the owner said; without one, the open and recent tasks. */
function TaskSpace({
  spec,
  onOpen,
}: {
  spec: SpaceSpec;
  onOpen?: ((spec: SpaceSpec) => void) | undefined;
}) {
  const t = useT();
  const tasks = useTasks();
  if (spec.id) return <TaskDetailView id={spec.id} />;
  if (!tasks.data) return <p className="text-sm text-faint">{t('app.loading')}</p>;
  const task = findTask(tasks.data, spec);
  if (task) return <TaskDetailView id={task.id} />;
  const open = tasks.data.filter((x) => !taskIsDone(x.status));
  const done = tasks.data.filter((x) => taskIsDone(x.status)).slice(0, 6);
  return (
    <div className="flex flex-col gap-5" data-testid="space-task-list">
      {spec.name && (
        <p className="text-sm text-muted">{t('space.taskUnknown', { name: spec.name })}</p>
      )}
      {tasks.data.length === 0 && <p className="text-sm text-faint">{t('space.noTasks')}</p>}
      {open.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-medium tracking-wide text-faint uppercase">
            {t('space.tasksOpen', { count: open.length })}
          </h3>
          <ul className="flex flex-col">
            {open.map((x) => (
              <TaskRow key={x.id} task={x} onOpen={onOpen} />
            ))}
          </ul>
        </div>
      )}
      {done.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-medium tracking-wide text-faint uppercase">
            {t('space.recentRuns')}
          </h3>
          <ul className="flex flex-col">
            {done.map((x) => (
              <TaskRow key={x.id} task={x} onOpen={onOpen} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * A space (Phase 8 · M48): where a reply takes the owner, straight ahead behind the orb. What
 * the AI said stays beside it; Back, Escape or the compass fly back to the centre.
 */
export function SpaceView({
  spec,
  reply,
  here,
  width,
  height,
  headingRef,
  onBack,
  reduced,
  onOpen,
  onChoose,
}: {
  spec: SpaceSpec;
  /** The reply that opened the space. */
  reply: string;
  here: boolean;
  width: number;
  height: number;
  headingRef: (el: HTMLHeadingElement | null) => void;
  onBack: () => void;
  reduced: boolean;
  /** Opens another space in the world: a task from the list of tasks. */
  onOpen?: (spec: SpaceSpec) => void;
  /** Sends a choice in the reply as the next message; without it the choices only show. */
  onChoose?: ((option: string) => void) | undefined;
}) {
  const t = useT();
  const title = useSpaceTitle(spec);
  const Icon = SPACE_ICON[spec.kind];
  const said = useMemo(() => withoutSpace(reply), [reply]);
  let body: ReactNode;
  switch (spec.kind) {
    case 'explain':
      body = <ExplainSpace text={reply} here={here} onChoose={onChoose} />;
      break;
    case 'analytics':
      body = <AnalyticsSpace />;
      break;
    case 'project':
      body = <ProjectSpace name={spec.name} />;
      break;
    case 'knowledge':
      body = <KnowledgeSpace query={spec.query} />;
      break;
    case 'agent':
      body = <AgentSpace spec={spec} />;
      break;
    case 'task':
      body = <TaskSpace spec={spec} onOpen={onOpen} />;
      break;
  }
  // An explanation is made of windows of its own, loose in the world: no frame around them.
  const loose = spec.kind === 'explain';
  const aside = !loose && said.length > 0;
  return (
    <section
      className={`spatial-panel absolute top-1/2 left-1/2 flex flex-col ${
        loose
          ? ''
          : 'rounded-2xl border border-white/15 bg-[rgb(8_8_10/0.82)] shadow-[0_40px_120px_rgb(0_0_0/0.7)]'
      }`}
      style={{
        width,
        height,
        marginLeft: -width / 2,
        marginTop: -height / 2,
        transform: planeTransform('space'),
        opacity: here ? 1 : 0,
        visibility: here ? 'visible' : 'hidden',
        pointerEvents: here ? 'auto' : 'none',
        // Fade in as the owner arrives; vanish at once when leaving, before the flight.
        transition: reduced
          ? 'none'
          : here
            ? 'opacity 700ms ease 900ms, visibility 0s linear 0s'
            : 'opacity 300ms ease, visibility 0s linear 300ms',
      }}
      inert={!here}
      aria-labelledby="spatial-space"
      data-place="space"
      data-space={spec.kind}
      data-fly={FLY}
    >
      <header className="flex items-start justify-between gap-6 px-8 pt-6 pb-4">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[11px] font-medium tracking-[0.18em] text-faint uppercase">
            <Icon className="size-3.5" aria-hidden />
            {t('space.kicker', { kind: t(SPACE_LABEL[spec.kind]) })}
          </p>
          <h2
            id="spatial-space"
            ref={headingRef}
            tabIndex={-1}
            className="mt-1 truncate text-2xl font-semibold tracking-tight outline-none"
          >
            {title}
          </h2>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border border-white/15 px-4 text-sm text-muted hover:border-white/40 hover:text-fg"
        >
          <ArrowLeft className="size-4" aria-hidden />
          {t('space.back')}
          <kbd className="text-[10px] text-faint">Esc</kbd>
        </button>
      </header>
      <div
        className={`grid min-h-0 flex-1 gap-8 px-8 pb-6 ${aside ? 'grid-cols-[minmax(0,1fr)_minmax(0,2fr)]' : 'grid-cols-1'}`}
      >
        {aside && (
          <aside
            className="min-h-0 overflow-y-auto border-r border-white/10 pr-6 text-sm text-muted"
            aria-label={t('space.said')}
          >
            <Markdown text={said} />
          </aside>
        )}
        <div className={loose ? 'min-h-0' : 'min-h-0 overflow-y-auto'}>{body}</div>
      </div>
    </section>
  );
}
