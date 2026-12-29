import {
  BarChart3,
  Bot,
  BookOpen,
  FolderKanban,
  ListChecks,
  type LucideIcon,
  Presentation,
} from 'lucide-react';
import { Link } from 'react-router';
import { useAgents } from '../../api/agents.js';
import { useProjects } from '../../api/projects.js';
import { useTasks } from '../../api/tasks.js';
import { type MessageKey, useT } from '../../i18n/index.js';
import {
  findAgent,
  findTask,
  matchByName,
  type SpaceKind,
  type SpaceSpec,
} from '../../spatial/spaces.js';

export const SPACE_LABEL: Record<SpaceKind, MessageKey> = {
  explain: 'space.kind.explain',
  analytics: 'space.kind.analytics',
  project: 'space.kind.project',
  knowledge: 'space.kind.knowledge',
  agent: 'space.kind.agent',
  task: 'space.kind.task',
};

export const SPACE_ICON: Record<SpaceKind, LucideIcon> = {
  explain: Presentation,
  analytics: BarChart3,
  project: FolderKanban,
  knowledge: BookOpen,
  agent: Bot,
  task: ListChecks,
};

/** The title a space shows: its own, or the name of its kind. */
export function useSpaceTitle(spec: SpaceSpec): string {
  const t = useT();
  return spec.title ?? spec.name ?? t(SPACE_LABEL[spec.kind]);
}

/** Where a space's contents live as a page, outside the world. */
function useSpacePath(spec: SpaceSpec): string | null {
  const projects = useProjects();
  const agents = useAgents();
  const tasks = useTasks();
  switch (spec.kind) {
    case 'explain':
      // The reply itself is the explanation.
      return null;
    case 'analytics':
      return '/settings';
    case 'knowledge':
      return spec.query
        ? `/knowledge?${new URLSearchParams({ q: spec.query }).toString()}`
        : '/knowledge';
    case 'project': {
      const p = spec.name ? matchByName(projects.data ?? [], spec.name) : null;
      return p ? `/projects/${p.id}` : '/projects';
    }
    case 'agent': {
      const a = findAgent(agents.data ?? [], spec);
      return a ? `/activity/agents/${a.id}` : '/activity';
    }
    case 'task': {
      const task = findTask(tasks.data ?? [], spec);
      return task ? `/activity/tasks/${task.id}` : '/activity';
    }
  }
}

/** A reply's space block in a chat (M48): a link to the page that holds the same. */
export function SpaceLink({ spec }: { spec: SpaceSpec }) {
  const t = useT();
  const title = useSpaceTitle(spec);
  const path = useSpacePath(spec);
  if (!path) return null;
  const Icon = SPACE_ICON[spec.kind];
  return (
    <p className="my-2">
      <Link
        to={path}
        className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line px-4 text-sm hover:border-accent/60 hover:bg-raised"
        data-space={spec.kind}
      >
        <Icon className="size-4" aria-hidden />
        {t('space.open', { place: title })}
      </Link>
    </p>
  );
}

/** A reply's space block in the world (M48): a button that flies the owner there again. */
export function SpaceButton({ spec, onGo }: { spec: SpaceSpec; onGo: (spec: SpaceSpec) => void }) {
  const t = useT();
  const title = useSpaceTitle(spec);
  const Icon = SPACE_ICON[spec.kind];
  return (
    <p className="my-2">
      <button
        type="button"
        onClick={() => onGo(spec)}
        className="inline-flex min-h-11 items-center gap-2 rounded-full border border-white/20 px-4 text-sm hover:border-white/50 hover:bg-white/5"
        data-space={spec.kind}
      >
        <Icon className="size-4" aria-hidden />
        {t('space.go', { place: title })}
      </button>
    </p>
  );
}
