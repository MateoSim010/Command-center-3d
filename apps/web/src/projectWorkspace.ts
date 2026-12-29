import {
  DEFAULT_WORKSPACE,
  PROJECT_PANELS,
  type ProjectPanelId,
  type Workspace,
  type WorkspacePanel,
} from '@acc/contracts';

/**
 * Adaptive project workspace (Phase 5 · M33, spec §5.3): pure rules for the order of panels.
 * The owner's order and pins always win; adapting only reorders unpinned panels, and the page
 * holds the order still while the owner is working in it.
 */

/** What a panel has going on: something waits for the owner, something runs, or nothing yet. */
export type PanelSignal = 'needs' | 'active' | 'empty';
export type PanelSignals = Partial<Record<ProjectPanelId, PanelSignal>>;

const SCORE: Record<PanelSignal, number> = { needs: 2, active: 1, empty: -1 };
const score = (s: PanelSignal | undefined) => (s ? SCORE[s] : 0);

/** Every panel exactly once: the stored order first, panels it lacks (new ones) at the end. */
export function normalize(workspace: Workspace | null): Workspace {
  const base = workspace ?? DEFAULT_WORKSPACE;
  const seen = new Set(base.panels.map((p) => p.id));
  const missing = DEFAULT_WORKSPACE.panels.filter((p) => !seen.has(p.id));
  return { ...base, panels: [...base.panels, ...missing] };
}

/** The visible panels in display order. */
export function arrange(workspace: Workspace, signals: PanelSignals): WorkspacePanel[] {
  const visible = workspace.panels.filter((p) => !p.hidden);
  const pinned = visible.filter((p) => p.pinned);
  const rest = visible.filter((p) => !p.pinned);
  if (!workspace.adaptive) return [...pinned, ...rest];
  // Array.prototype.sort is stable: equal scores keep the owner's order.
  const adapted = [...rest].sort((a, b) => score(signals[b.id]) - score(signals[a.id]));
  return [...pinned, ...adapted];
}

/** Move a panel one place up (-1) or down (1) in the owner's order. */
export function move(workspace: Workspace, id: ProjectPanelId, dir: -1 | 1): Workspace {
  const panels = [...workspace.panels];
  const i = panels.findIndex((p) => p.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= panels.length) return workspace;
  [panels[i], panels[j]] = [panels[j]!, panels[i]!];
  return { ...workspace, panels };
}

export function change(
  workspace: Workspace,
  id: ProjectPanelId,
  patch: Partial<Omit<WorkspacePanel, 'id'>>,
): Workspace {
  return {
    ...workspace,
    panels: workspace.panels.map((p) => (p.id === id ? { ...p, ...patch } : p)),
  };
}

/**
 * The order to show: the new one, unless the owner is working in the workspace and the same
 * panels are shown, in which case nothing moves until they leave it.
 */
export function steady(previous: ProjectPanelId[], next: ProjectPanelId[], hold: boolean) {
  if (!hold || previous.length !== next.length) return next;
  const same = new Set(previous);
  return next.every((id) => same.has(id)) ? previous : next;
}

export const isPanelId = (v: string): v is ProjectPanelId =>
  (PROJECT_PANELS as readonly string[]).includes(v);
