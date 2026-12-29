import {
  type Agent,
  MAX_PLAN_STEPS,
  type Plan,
  type PlanDetail,
  type PlanStep,
  type StepStatus,
  usesWorkspace,
} from '@acc/contracts';
import { ArrowDown, ArrowLeft, ArrowUp, Check, Plus, Square, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useAgents } from '../api/agents.js';
import {
  useApprovePlan,
  useCancelPlan,
  usePlan,
  useReassignStep,
  useUpdatePlanSteps,
} from '../api/plans.js';
import { RunStatusBadge, useAgentText } from '../components/agents.js';
import { Button, Card, FormError } from '../components/ui.js';
import { formatUsd, relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const fieldClass =
  'rounded-lg border border-line bg-bg px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none';

const PLAN_STATUS: Record<Plan['status'], MessageKey> = {
  planning: 'plans.status.planning',
  draft: 'plans.status.draft',
  running: 'plans.status.running',
  succeeded: 'plans.status.succeeded',
  failed: 'plans.status.failed',
  canceled: 'plans.status.canceled',
};
const PLAN_STYLE: Record<Plan['status'], string> = {
  planning: 'border-accent/50 text-accent',
  draft: 'border-warn/50 text-warn',
  running: 'border-accent/50 text-accent',
  succeeded: 'border-ok/40 text-ok',
  failed: 'border-danger/40 text-danger',
  canceled: 'border-line text-faint',
};

export function PlanStatusBadge({ status }: { status: Plan['status'] }) {
  const t = useT();
  return (
    <span
      data-testid="plan-status"
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${PLAN_STYLE[status]}`}
    >
      {t(PLAN_STATUS[status])}
    </span>
  );
}

const STEP_STATUS: Record<StepStatus, MessageKey> = {
  waiting: 'plans.step.waiting',
  running: 'plans.step.running',
  review: 'plans.step.review',
  succeeded: 'plans.step.succeeded',
  failed: 'plans.step.failed',
  skipped: 'plans.step.skipped',
  canceled: 'plans.step.canceled',
};
const STEP_STYLE: Record<StepStatus, string> = {
  waiting: 'border-line text-faint',
  running: 'border-accent/50 text-accent',
  review: 'border-warn/50 text-warn',
  succeeded: 'border-ok/40 text-ok',
  failed: 'border-danger/40 text-danger',
  skipped: 'border-line text-faint',
  canceled: 'border-line text-faint',
};

/** A step while editing: `key` stays put when steps move, dependencies point at keys. */
interface DraftStep {
  key: number;
  title: string;
  agentId: string;
  task: string;
  dependsOn: number[];
}

let nextKey = 1;
const toDraft = (steps: PlanStep[]): DraftStep[] => {
  const keys = steps.map(() => nextKey++);
  return steps.map((s, i) => ({
    key: keys[i] ?? 0,
    title: s.title,
    agentId: s.agentId ?? '',
    task: s.task,
    dependsOn: s.dependsOn.map((d) => keys[d] ?? 0),
  }));
};

/** Dependencies on steps that are gone, or that now come later, are dropped. */
const tidy = (steps: DraftStep[]) =>
  steps.map((s, i) => {
    const earlier = new Set(steps.slice(0, i).map((e) => e.key));
    return { ...s, dependsOn: s.dependsOn.filter((d) => earlier.has(d)) };
  });

function DraftEditor({ detail, agents }: { detail: PlanDetail; agents: Agent[] }) {
  const t = useT();
  const errorText = useErrorText();
  const agentName = useAgentText().name;
  const id = useId();
  const save = useUpdatePlanSteps();
  const approve = useApprovePlan();
  const cancel = useCancelPlan();
  const [steps, setSteps] = useState(() => toDraft(detail.steps));
  const [dirty, setDirty] = useState(false);
  const planId = detail.plan.id;
  const hasRepository = detail.plan.repositoryId !== null;

  const change = (next: DraftStep[]) => {
    setSteps(tidy(next));
    setDirty(true);
  };
  const edit = (key: number, patch: Partial<DraftStep>) =>
    change(steps.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const move = (index: number, by: -1 | 1) => {
    const next = [...steps];
    const [step] = next.splice(index, 1);
    if (step) next.splice(index + by, 0, step);
    change(next);
  };
  const add = () =>
    change([
      ...steps,
      { key: nextKey++, title: '', agentId: agents[0]?.id ?? '', task: '', dependsOn: [] },
    ]);

  const body = {
    steps: steps.map((s) => ({
      title: s.title.trim(),
      agentId: s.agentId,
      task: s.task.trim(),
      dependsOn: s.dependsOn.map((d) => steps.findIndex((e) => e.key === d)),
    })),
  };
  const complete = steps.length > 0 && body.steps.every((s) => s.title && s.task && s.agentId);
  const busy = save.isPending || approve.isPending || cancel.isPending;

  const saveAndApprove = () => {
    const run = () => approve.mutate({ id: planId, body: null });
    if (dirty) {
      save.mutate({ id: planId, body }, { onSuccess: () => (setDirty(false), run()) });
    } else run();
  };

  return (
    <Card>
      <h2 className="font-medium">{t('plans.steps')}</h2>
      <p className="mt-1 text-xs text-faint">{t('plans.editHint')}</p>
      <ol className="mt-3 flex flex-col gap-3" aria-label={t('plans.steps')}>
        {steps.map((s, i) => {
          const agent = agents.find((a) => a.id === s.agentId);
          return (
            <li
              key={s.key}
              className="flex flex-col gap-2 rounded-xl border border-line p-3"
              data-testid="plan-step-edit"
            >
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-faint">{i + 1}.</span>
                <input
                  aria-label={t('plans.stepTitle', { n: i + 1 })}
                  className={`${fieldClass} min-w-0 flex-1`}
                  value={s.title}
                  maxLength={120}
                  onChange={(e) => edit(s.key, { title: e.target.value })}
                />
                <button
                  type="button"
                  className="rounded p-1.5 text-muted hover:bg-raised disabled:opacity-30"
                  aria-label={t('plans.moveUp')}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  className="rounded p-1.5 text-muted hover:bg-raised disabled:opacity-30"
                  aria-label={t('plans.moveDown')}
                  disabled={i === steps.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  className="rounded p-1.5 text-muted hover:bg-raised hover:text-danger"
                  aria-label={t('plans.remove')}
                  onClick={() => change(steps.filter((e) => e.key !== s.key))}
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </div>
              <label className="flex flex-col gap-1 text-xs text-faint">
                {t('runs.agent')}
                <select
                  className={fieldClass}
                  value={s.agentId}
                  onChange={(e) => edit(s.key, { agentId: e.target.value })}
                >
                  {!agent && <option value="">{t('plans.noAgent')}</option>}
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {agentName(a)}
                      {usesWorkspace(a.tools) ? ` · ${t('plans.changesFiles')}` : ''}
                    </option>
                  ))}
                </select>
              </label>
              {agent && usesWorkspace(agent.tools) && !hasRepository && (
                <p className="text-xs text-danger">{t('plans.needsRepository')}</p>
              )}
              <label className="flex flex-col gap-1 text-xs text-faint">
                {t('runs.task')}
                <textarea
                  rows={3}
                  className={fieldClass}
                  value={s.task}
                  onChange={(e) => edit(s.key, { task: e.target.value })}
                />
              </label>
              {i > 0 && (
                <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                  <legend className="mb-1 text-faint">{t('plans.dependsOn')}</legend>
                  {steps.slice(0, i).map((e, j) => (
                    <label key={e.key} className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={s.dependsOn.includes(e.key)}
                        onChange={(ev) =>
                          edit(s.key, {
                            dependsOn: ev.target.checked
                              ? [...s.dependsOn, e.key]
                              : s.dependsOn.filter((d) => d !== e.key),
                          })
                        }
                      />
                      {t('plans.stepN', { n: j + 1 })}
                    </label>
                  ))}
                </fieldset>
              )}
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="ghost" onClick={add} disabled={steps.length >= MAX_PLAN_STEPS}>
          <Plus className="size-4" aria-hidden /> {t('plans.addStep')}
        </Button>
        {dirty && (
          <Button
            variant="ghost"
            disabled={!complete || busy}
            onClick={() => save.mutate({ id: planId, body }, { onSuccess: () => setDirty(false) })}
          >
            {t('plans.save')}
          </Button>
        )}
      </div>
      <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
        <Button disabled={!complete || busy} onClick={saveAndApprove} id={`${id}-approve`}>
          <Check className="size-4" aria-hidden /> {t('plans.approve')}
        </Button>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => cancel.mutate({ id: planId, body: null })}
        >
          {t('plans.discard')}
        </Button>
      </div>
      <p className="mt-2 text-xs text-faint">{t('plans.approveHint')}</p>
      <FormError message={errorText(save.error ?? approve.error ?? cancel.error)} />
    </Card>
  );
}

function StepsProgress({ detail }: { detail: PlanDetail }) {
  const t = useT();
  const errorText = useErrorText();
  const text = useAgentText();
  const agents = useAgents();
  const reassign = useReassignStep();
  const canMove = detail.plan.status === 'running';
  return (
    <Card>
      <h2 className="font-medium">{t('plans.steps')}</h2>
      <ol className="mt-3 flex flex-col gap-2" aria-label={t('plans.steps')}>
        {detail.steps.map((s) => (
          <li key={s.id} className="rounded-xl border border-line p-3" data-testid="plan-step">
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm font-medium">
                <span className="text-faint">{s.position + 1}.</span> {s.title}
              </p>
              <span
                data-testid="step-status"
                className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${STEP_STYLE[s.status]}`}
              >
                {t(STEP_STATUS[s.status])}
              </span>
            </div>
            <p className="mt-1 text-xs text-faint">
              {s.agentName}
              {s.dependsOn.length > 0 &&
                ` · ${t('plans.after', { steps: s.dependsOn.map((d) => d + 1).join(', ') })}`}
            </p>
            {s.note && <p className="mt-1 text-xs text-muted">{s.note}</p>}
            {canMove && s.status === 'waiting' && agents.data && (
              <label className="mt-2 flex items-center gap-2 text-xs text-muted">
                <span>{t('plans.reassign')}</span>
                <select
                  aria-label={t('plans.reassignLabel', { number: s.position + 1 })}
                  className="rounded-lg border border-line bg-bg px-2 py-1 text-xs text-fg"
                  value={s.agentId ?? ''}
                  disabled={reassign.isPending}
                  onChange={(e) =>
                    reassign.mutate({
                      id: detail.plan.id,
                      body: { stepId: s.id, agentId: e.target.value },
                    })
                  }
                >
                  {agents.data
                    .filter(
                      (a) =>
                        a.id === s.agentId ||
                        (!a.pausedAt && (detail.plan.repositoryId || !usesWorkspace(a.tools))),
                    )
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {text.name(a)}
                        {a.pausedAt ? ` (${t('agents.paused')})` : ''}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {s.status === 'review' && (
              <p className="mt-1 text-xs text-warn">{t('plans.reviewHint')}</p>
            )}
            {s.run && (
              <Link
                to={`/activity/runs/${s.run.id}`}
                className="mt-2 flex items-center justify-between gap-3 rounded-lg bg-raised px-3 py-2 text-xs hover:text-accent"
              >
                <span>
                  {t('plans.openRun')} · {formatUsd(s.run.costUsd)}
                </span>
                <RunStatusBadge status={s.run.status} />
              </Link>
            )}
          </li>
        ))}
      </ol>
      <FormError message={errorText(reassign.error)} />
    </Card>
  );
}

/** One plan (spec §8.2): edit and approve the draft, then follow its steps. */
export function PlanPage() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const { id = '' } = useParams();
  const detail = usePlan(id);
  const agents = useAgents();
  const cancel = useCancelPlan();

  if (detail.isError) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-10">
        <FormError message={errorText(detail.error)} />
      </div>
    );
  }
  const plan = detail.data?.plan;
  const runCost = (detail.data?.steps ?? []).reduce((sum, s) => sum + (s.run?.costUsd ?? 0), 0);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <Link to="/activity" className="flex items-center gap-2 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> {t('nav.activity')}
      </Link>
      {plan && detail.data && (
        <>
          <div className="flex items-start justify-between gap-4">
            <h1 className="whitespace-pre-wrap text-xl font-semibold">{plan.goal}</h1>
            <PlanStatusBadge status={plan.status} />
          </div>
          <Card className="text-sm">
            {plan.summary && <p className="mb-3 text-muted">{plan.summary}</p>}
            {plan.status === 'planning' && (
              <p className="mb-3 text-muted" role="status">
                {t('plans.drafting')}
              </p>
            )}
            {plan.error && <p className="mb-3 text-danger">{plan.error}</p>}
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-faint">{t('runs.project')}</dt>
                <dd>
                  {plan.projectId ? (
                    <Link to={`/projects/${plan.projectId}`} className="hover:text-accent">
                      {plan.projectName}
                    </Link>
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('runs.started')}</dt>
                <dd>{relativeTime(plan.createdAt, new Date(), language)}</dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('plans.planner')}</dt>
                <dd>
                  <span className="font-mono text-xs">{plan.model ?? '—'}</span> ·{' '}
                  {formatUsd(plan.planningCostUsd)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('plans.stepsCost')}</dt>
                <dd>{formatUsd(runCost)}</dd>
              </div>
            </dl>
            {(plan.status === 'planning' || plan.status === 'running') && (
              <div className="mt-4">
                <Button
                  variant="ghost"
                  disabled={cancel.isPending}
                  onClick={() => cancel.mutate({ id: plan.id, body: null })}
                >
                  <Square className="size-4" aria-hidden /> {t('plans.cancel')}
                </Button>
                <FormError message={errorText(cancel.error)} />
              </div>
            )}
          </Card>
          {plan.status === 'draft' && agents.data ? (
            <DraftEditor key={plan.id} detail={detail.data} agents={agents.data} />
          ) : (
            detail.data.steps.length > 0 && <StepsProgress detail={detail.data} />
          )}
        </>
      )}
    </div>
  );
}
