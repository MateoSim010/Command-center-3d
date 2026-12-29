import type { ProjectPanelId, Workspace as WorkspaceShape } from '@acc/contracts';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  LayoutGrid,
  Pin,
  RectangleHorizontal,
  Trash2,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import { Link } from 'react-router';
import { useDecisions } from '../api/decisions.js';
import { useResources } from '../api/knowledge.js';
import { useResults } from '../api/results.js';
import {
  useDeleteWorkspaceLayout,
  useProjectResearch,
  useProjectRuns,
  useProjectWorkspace,
  useSaveWorkspaceLayout,
  useSetProjectWorkspace,
  useWorkspaceLayouts,
} from '../api/projectWorkspace.js';
import { formatUsd, relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';
import { KIND_LABEL } from '../pages/ResearchPage.js';
import { ResultItem } from '../pages/ResultsPage.js';
import {
  arrange,
  change,
  move,
  normalize,
  type PanelSignals,
  steady,
} from '../projectWorkspace.js';
import { RunStatusBadge } from './agents.js';
import { useProjectOverview } from './ProjectOverview.js';
import { Button, Card, FormError } from './ui.js';

const PANEL_LABEL: Record<ProjectPanelId, MessageKey> = {
  overview: 'workspace.panel.overview',
  chats: 'workspace.panel.chats',
  runs: 'workspace.panel.runs',
  research: 'workspace.panel.research',
  results: 'workspace.panel.results',
  resources: 'workspace.panel.resources',
  decisions: 'workspace.panel.decisions',
  settings: 'workspace.panel.settings',
};

/** What each panel has going on, from data the panels load anyway. Counted, not guessed. */
export function usePanelSignals(projectId: string): PanelSignals {
  const overview = useProjectOverview(projectId).data;
  const runs = useProjectRuns(projectId).data;
  const research = useProjectResearch(projectId).data;
  const decisions = useDecisions(projectId).data;
  const resources = useResources(projectId).data;
  const results = useResults({ projectId }).data;
  const kinds = new Set(overview?.attention.map((a) => a.kind));
  const signals: PanelSignals = {};

  if (kinds.has('approval') || kinds.has('failed_run') || kinds.has('failed_workflow')) {
    signals.runs = 'needs';
  } else if (
    runs?.some((r) => r.status === 'running') ||
    (overview && overview.work.runsRunning + overview.work.plansActive > 0)
  ) {
    signals.runs = 'active';
  } else if (runs?.length === 0) signals.runs = 'empty';

  if (kinds.has('proposed_decision')) signals.decisions = 'needs';
  else if (decisions?.length === 0) signals.decisions = 'empty';

  if (kinds.has('sync_error') || kinds.has('stale_knowledge')) signals.resources = 'needs';
  else if (resources?.length === 0) signals.resources = 'empty';

  if (research?.some((r) => r.run.status === 'running')) signals.research = 'active';
  else if (research?.length === 0) signals.research = 'empty';

  if (results?.length === 0) signals.results = 'empty';

  // Conversations are the project's main place: they never sink for being empty.
  return signals;
}

export function ProjectResultsPanel({ projectId }: { projectId: string }) {
  const t = useT();
  const results = useResults({ projectId });
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{t('workspace.panel.results')}</h2>
        <Link to={`/results?project=${projectId}`} className="text-xs text-accent hover:underline">
          {t('workspace.resultsAll')}
        </Link>
      </div>
      {results.data?.length === 0 && (
        <p className="mt-2 text-sm text-faint">{t('workspace.resultsNone')}</p>
      )}
      <ul className="mt-3 flex flex-col gap-2" aria-label={t('workspace.panel.results')}>
        {results.data?.slice(0, 8).map((r) => (
          <li key={r.id} className="min-w-0">
            <ResultItem r={r} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function ProjectRunsPanel({ projectId }: { projectId: string }) {
  const t = useT();
  const { language } = usePreferences();
  const runs = useProjectRuns(projectId);
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{t('workspace.panel.runs')}</h2>
        <Link to="/activity" className="text-xs text-accent hover:underline">
          {t('workspace.runsAll')}
        </Link>
      </div>
      {runs.data?.length === 0 && (
        <p className="mt-2 text-sm text-faint">{t('workspace.runsNone')}</p>
      )}
      <ul className="mt-3 flex flex-col gap-2" aria-label={t('workspace.panel.runs')}>
        {runs.data?.map((r) => (
          <li key={r.id} className="min-w-0">
            <Link
              to={`/activity/runs/${r.id}`}
              className="block rounded-xl border border-line p-3 hover:border-accent/60 hover:bg-raised"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="line-clamp-2 min-w-0 break-words text-sm">{r.task}</p>
                <RunStatusBadge status={r.status} />
              </div>
              <p className="mt-1 text-xs text-faint">
                {r.agentName} · {formatUsd(r.costUsd)} ·{' '}
                {relativeTime(r.createdAt, new Date(), language)}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function ProjectResearchPanel({ projectId }: { projectId: string }) {
  const t = useT();
  const { language } = usePreferences();
  const research = useProjectResearch(projectId);
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">{t('workspace.panel.research')}</h2>
        <Link to="/research" className="text-xs text-accent hover:underline">
          {t('workspace.researchAll')}
        </Link>
      </div>
      {research.data?.length === 0 && (
        <p className="mt-2 text-sm text-faint">{t('workspace.researchNone')}</p>
      )}
      <ul className="mt-3 flex flex-col gap-2" aria-label={t('workspace.panel.research')}>
        {research.data?.map((r) => (
          <li key={r.id} className="min-w-0">
            <Link
              to={`/research/${r.id}`}
              className="block rounded-xl border border-line p-3 hover:border-accent/60 hover:bg-raised"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="line-clamp-2 min-w-0 break-words text-sm">
                  {r.report?.title ?? r.question}
                </p>
                <RunStatusBadge status={r.run.status} />
              </div>
              <p className="mt-1 text-xs text-faint">
                {t(KIND_LABEL[r.kind])} · {t('research.sourceCount', { count: r.sourceCount })} ·{' '}
                {relativeTime(r.createdAt, new Date(), language)}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const iconButton = (on: boolean) =>
  `rounded-lg border p-1.5 disabled:opacity-30 ${on ? 'border-accent text-accent' : 'border-line text-muted hover:text-fg'}`;

function ArrangeCard({
  workspace,
  layoutId,
  custom,
  onChange,
  onReset,
}: {
  workspace: WorkspaceShape;
  layoutId: string | null;
  custom: boolean;
  onChange: (next: WorkspaceShape) => void;
  onReset: () => void;
}) {
  const t = useT();
  const errorText = useErrorText();
  const layouts = useWorkspaceLayouts();
  const save = useSaveWorkspaceLayout();
  const remove = useDeleteWorkspaceLayout();
  const nameId = useId();
  const current = layouts.data?.find((l) => l.id === layoutId);
  const [name, setName] = useState(current?.name ?? '');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await save.mutateAsync({ name, workspace });
  };

  return (
    <Card>
      <h2 className="font-medium">{t('workspace.arrangeTitle')}</h2>
      <p className="mt-1 text-xs text-faint">{t('workspace.arrangeHint')}</p>
      <label className="mt-4 flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={workspace.adaptive}
          onChange={(e) => onChange({ ...workspace, adaptive: e.target.checked })}
        />
        <span>
          {t('workspace.adaptive')}
          <span className="block text-xs text-faint">{t('workspace.adaptiveHint')}</span>
        </span>
      </label>
      <ol className="mt-4 flex flex-col gap-2" aria-label={t('workspace.arrangeTitle')}>
        {workspace.panels.map((p, i) => {
          const panel = t(PANEL_LABEL[p.id]);
          return (
            <li
              key={p.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-line px-3 py-2"
              data-testid="arrange-panel"
            >
              <span className={`min-w-0 truncate text-sm ${p.hidden ? 'text-faint' : ''}`}>
                {panel}
                {p.hidden && <span className="text-xs"> · {t('workspace.hidden')}</span>}
              </span>
              <span className="flex shrink-0 gap-1">
                <button
                  type="button"
                  className={iconButton(false)}
                  disabled={i === 0}
                  aria-label={t('workspace.up', { panel })}
                  onClick={() => onChange(move(workspace, p.id, -1))}
                >
                  <ArrowUp className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  className={iconButton(false)}
                  disabled={i === workspace.panels.length - 1}
                  aria-label={t('workspace.down', { panel })}
                  onClick={() => onChange(move(workspace, p.id, 1))}
                >
                  <ArrowDown className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  className={iconButton(p.pinned)}
                  aria-pressed={p.pinned}
                  aria-label={t('workspace.pin', { panel })}
                  onClick={() => onChange(change(workspace, p.id, { pinned: !p.pinned }))}
                >
                  <Pin className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  className={iconButton(p.size === 'full')}
                  aria-pressed={p.size === 'full'}
                  aria-label={t('workspace.wide', { panel })}
                  onClick={() =>
                    onChange(change(workspace, p.id, { size: p.size === 'full' ? 'half' : 'full' }))
                  }
                >
                  <RectangleHorizontal className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  className={iconButton(!p.hidden)}
                  aria-pressed={!p.hidden}
                  aria-label={t('workspace.show', { panel })}
                  onClick={() => onChange(change(workspace, p.id, { hidden: !p.hidden }))}
                >
                  <Eye className="size-4" aria-hidden />
                </button>
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-xs text-faint">{t('workspace.wideNote')}</p>

      <form
        onSubmit={(e) => void submit(e).catch(() => {})}
        className="mt-5 flex flex-col gap-2 border-t border-line pt-4"
      >
        <label htmlFor={nameId} className="text-sm">
          {t('workspace.saveAs')}
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id={nameId}
            required
            maxLength={60}
            placeholder={t('workspace.layoutName')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 py-2 text-sm focus:border-accent focus:outline-none"
          />
          <Button type="submit" disabled={save.isPending || !name.trim()}>
            {t('workspace.save')}
          </Button>
        </div>
        <p className="text-xs text-faint">{t('workspace.saveHint')}</p>
        <FormError message={errorText(save.error ?? remove.error)} />
      </form>
      <div className="mt-3 flex flex-wrap gap-2">
        {current && (
          <Button
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => remove.mutate(current.id)}
          >
            <Trash2 className="size-4" aria-hidden />
            {t('workspace.deleteLayout', { name: current.name })}
          </Button>
        )}
        {custom && (
          <Button variant="ghost" onClick={onReset}>
            {t('workspace.reset')}
          </Button>
        )}
      </div>
    </Card>
  );
}

/**
 * Adaptive project workspace (Phase 5 · M33, spec §5.3): the project's panels in the owner's
 * arrangement. Unpinned panels with something waiting or running move up, but nothing moves
 * while the pointer or keyboard focus is inside the workspace.
 */
export function ProjectWorkspace({
  projectId,
  panels,
}: {
  projectId: string;
  panels: Record<ProjectPanelId, ReactNode>;
}) {
  const t = useT();
  const errorText = useErrorText();
  const stored = useProjectWorkspace(projectId);
  const update = useSetProjectWorkspace(projectId);
  const layouts = useWorkspaceLayouts();
  const signals = usePanelSignals(projectId);
  const [arranging, setArranging] = useState(false);
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  const selectId = useId();

  const workspace = normalize(stored.data?.workspace ?? null);
  const layoutId = stored.data?.layoutId ?? null;
  const custom = stored.data?.workspace != null;
  const arranged = arrange(workspace, signals);
  const next = arranged.map((p) => p.id);
  const [shown, setShown] = useState(next);
  const order = steady(shown, next, pointer || focus);
  if (order.join() !== shown.join()) setShown(order);
  const byId = new Map(arranged.map((p) => [p.id, p]));

  const choose = (value: string) => {
    if (value === 'default') update.set({ workspace: null });
    else if (value !== 'custom') update.set({ layoutId: value });
  };
  const selected = layoutId ?? (custom ? 'custom' : 'default');

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <label htmlFor={selectId} className="text-xs text-faint">
          {t('workspace.layout')}
        </label>
        <select
          id={selectId}
          value={selected}
          disabled={update.isPending}
          onChange={(e) => choose(e.target.value)}
          className="max-w-[12rem] rounded-lg border border-line bg-bg px-2 py-1.5 text-sm text-muted focus:border-accent focus:outline-none"
        >
          <option value="default">{t('workspace.default')}</option>
          {custom && !layoutId && <option value="custom">{t('workspace.custom')}</option>}
          {layouts.data?.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <Button
          variant="ghost"
          className="px-3 py-1.5"
          aria-pressed={arranging}
          onClick={() => setArranging(!arranging)}
        >
          <LayoutGrid className="size-4" aria-hidden />
          {arranging ? t('workspace.done') : t('workspace.arrange')}
        </Button>
      </div>
      <FormError message={errorText(update.error)} />
      {arranging && (
        <ArrangeCard
          key={layoutId ?? 'none'}
          workspace={workspace}
          layoutId={layoutId}
          custom={custom}
          onChange={(w) => update.set({ workspace: w })}
          onReset={() => update.set({ workspace: null })}
        />
      )}
      <div
        className="grid items-start gap-6 lg:grid-flow-row-dense lg:grid-cols-2"
        data-testid="workspace"
        onPointerEnter={() => setPointer(true)}
        onPointerLeave={() => setPointer(false)}
        onFocus={() => setFocus(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false);
        }}
      >
        {order.map((id) => {
          const panel = byId.get(id);
          if (!panel) return null;
          const signal = signals[id];
          return (
            <div
              key={id}
              data-panel={id}
              className={`min-w-0 ${panel.size === 'full' ? 'lg:col-span-2' : ''}`}
            >
              {(signal === 'needs' || signal === 'active') && (
                <p
                  className={`mb-1 flex items-center gap-1.5 text-xs ${signal === 'needs' ? 'text-warn' : 'text-accent'}`}
                >
                  <span className="size-1.5 rounded-full bg-current" aria-hidden />
                  {t(signal === 'needs' ? 'workspace.signal.needs' : 'workspace.signal.active')}
                </p>
              )}
              {panels[id]}
            </div>
          );
        })}
      </div>
    </div>
  );
}
