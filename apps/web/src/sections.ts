import type { MessageKey } from './i18n/index.js';
import {
  Activity,
  Archive,
  Bell,
  BookOpen,
  Brain,
  FolderKanban,
  type LucideIcon,
  Megaphone,
  MessagesSquare,
  Plug,
  Settings,
  Sparkles,
  Telescope,
  Workflow,
} from 'lucide-react';

export interface Section {
  path: string;
  label: MessageKey;
  icon: LucideIcon;
  /** Present while the section is not built yet; shown on its Planned page. */
  planned?: { phase: string; description: MessageKey };
}

/** Sidebar sections in spec §5.2 order. */
export const SECTIONS: Section[] = [
  { path: '/', label: 'nav.commandCenter', icon: Sparkles },
  { path: '/chats', label: 'nav.chats', icon: MessagesSquare },
  { path: '/projects', label: 'nav.projects', icon: FolderKanban },
  { path: '/activity', label: 'nav.activity', icon: Activity },
  { path: '/notifications', label: 'nav.notifications', icon: Bell },
  { path: '/knowledge', label: 'nav.knowledge', icon: BookOpen },
  { path: '/research', label: 'nav.research', icon: Telescope },
  { path: '/results', label: 'nav.results', icon: Archive },
  { path: '/memory', label: 'nav.memory', icon: Brain },
  { path: '/workflows', label: 'nav.workflows', icon: Workflow },
  { path: '/marketing', label: 'nav.marketing', icon: Megaphone },
  { path: '/integrations', label: 'nav.integrations', icon: Plug },
  { path: '/settings', label: 'nav.settings', icon: Settings },
];

/** The section a page belongs to: its own page, or one below it such as /projects/123. */
export function sectionFor(pathname: string): Section | undefined {
  return SECTIONS.find((s) => s.path === pathname || pathname.startsWith(`${s.path}/`));
}
