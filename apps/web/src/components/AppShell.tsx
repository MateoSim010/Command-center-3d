import type { User } from '@acc/contracts';
import {
  Activity,
  FolderKanban,
  LogOut,
  Menu,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useLogout } from '../api/auth.js';
import { usePreferences, useT } from '../i18n/index.js';
import { useLiveUpdates } from '../live.js';
import { useNeedsYou } from '../needsYou.js';
import { useNotifications } from '../api/notifications.js';
import { useInboxAlerts } from '../notify.js';
import { ACTION_LABEL, bundleText, useNotificationText } from './notifications.js';
import { SECTIONS, sectionFor } from '../sections.js';
import { HealthIndicator } from './HealthIndicator.js';
import { ShellOrb } from './AiPresence.js';

const COLLAPSE_KEY = 'acc.sidebar.collapsed';

/** Phone width (below Tailwind's md). Only one layout is rendered, never a hidden second one. */
const PHONE = '(max-width: 767px)';
function useIsPhone(): boolean {
  return useSyncExternalStore(
    (fn) => {
      const mq = window.matchMedia(PHONE);
      mq.addEventListener('change', fn);
      return () => mq.removeEventListener('change', fn);
    },
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}

/** A small count, for what waits for the owner. */
function Badge({ count, label }: { count: number; label: string }) {
  if (count <= 0) return null;
  return (
    <span
      className="min-w-5 rounded-full bg-accent px-1.5 text-center text-[11px] leading-5 font-semibold text-white tabular-nums"
      aria-label={label}
      data-testid="needs-you-badge"
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

function NavItems({
  collapsed,
  needsYou,
  unread,
  onNavigate,
}: {
  collapsed: boolean;
  needsYou: number;
  /** Unread notifications (M58). */
  unread: number;
  onNavigate?: () => void;
}) {
  const t = useT();
  return (
    <>
      {SECTIONS.map(({ path, label, icon: Icon, planned }) => (
        <NavLink
          key={path}
          to={path}
          end={path === '/'}
          onClick={onNavigate}
          title={collapsed ? t(label) : undefined}
          className={({ isActive }) =>
            `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${
              isActive ? 'bg-raised text-fg' : 'text-muted hover:bg-raised/60 hover:text-fg'
            }`
          }
        >
          <Icon className="size-4 shrink-0" aria-hidden />
          {!collapsed && <span className="flex-1 truncate">{t(label)}</span>}
          {!collapsed && path === '/activity' && (
            <Badge count={needsYou} label={t('nav.needsYou', { count: needsYou })} />
          )}
          {!collapsed && path === '/notifications' && (
            <Badge count={unread} label={t('nav.unread', { count: unread })} />
          )}
          {!collapsed && planned && (
            <span className="text-[10px] uppercase tracking-wide text-faint">
              {t('nav.planned')}
            </span>
          )}
          {collapsed && <span className="sr-only">{t(label)}</span>}
        </NavLink>
      ))}
    </>
  );
}

function Account({ user, compact }: { user: User; compact: boolean }) {
  const logout = useLogout();
  const t = useT();
  return (
    <div className="flex items-center gap-2">
      {!compact && (
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">{user.displayName}</p>
          <p className="truncate text-xs text-faint">{user.email}</p>
        </div>
      )}
      <button
        type="button"
        onClick={() => logout.mutate()}
        disabled={logout.isPending}
        className="rounded-lg p-2 text-muted hover:bg-raised hover:text-fg"
        aria-label={t('nav.signOut')}
        title={t('nav.signOut')}
      >
        <LogOut className="size-4" aria-hidden />
      </button>
    </div>
  );
}

/** The page's section in the browser tab, for example "Projects · AI Command Center". */
function usePageTitle() {
  const t = useT();
  const { pathname } = useLocation();
  const section = sectionFor(pathname);
  const app = t('app.name');
  const title = section && section.path !== '/' ? `${t(section.label)} · ${app}` : app;
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = app;
    };
  }, [title, app]);
}

const FOCUSABLE = 'a[href], button:not([disabled])';

/** The four places a phone needs most (spec §22 Mobile): home, chats, approvals, projects. */
const TABS = [
  { path: '/', label: 'nav.tabHome', icon: Sparkles },
  { path: '/chats', label: 'nav.chats', icon: MessagesSquare },
  { path: '/activity', label: 'nav.tabActivity', icon: Activity },
  { path: '/projects', label: 'nav.projects', icon: FolderKanban },
] as const;

/**
 * Persistent, collapsible sidebar + content area (spec §5.2). On a phone (Phase 5 · M28): a top
 * bar with a menu, and a tab bar with the four main places; what needs the owner shows as a badge.
 */
export function AppShell({ user }: { user: User }) {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1');
  const [menuOpen, setMenuOpen] = useState(false);
  const t = useT();
  const phone = useIsPhone();
  const main = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  usePageTitle();
  useLiveUpdates();
  const needsYou = useNeedsYou();
  // The inbox (M58): its unread count in the menu, and its alerts on this device.
  const inbox = useNotifications();
  const inboxText = useNotificationText();
  const items = inbox.data?.notifications;
  const alertText = useCallback(
    (id: string): [string, string] => {
      const n = items?.find((x) => x.id === id);
      return n ? inboxText(n) : [t('notify.title'), ''];
    },
    [items, inboxText, t],
  );
  const alertBundle = useCallback(
    (ids: string[]) => {
      const news = ids.flatMap((id) => items?.find((x) => x.id === id) ?? []);
      return bundleText(news, ids.length, inboxText, t);
    },
    [items, inboxText, t],
  );
  const { language } = usePreferences();
  const alertActions = useCallback(
    (id: string) => {
      const n = items?.find((x) => x.id === id);
      if (!n?.actions.length) return undefined;
      return {
        actions: n.actions.map((a) => ({ action: a, title: t(ACTION_LABEL[a]) })),
        data: { id: n.id, title: n.title, lang: language },
      };
    },
    [items, t, language],
  );
  useInboxAlerts(items, alertText, alertBundle, alertActions);
  const unread = inbox.data?.unread ?? 0;

  useEffect(() => {
    if (!menuOpen || !phone) return;
    const button = menuButton.current;
    const items = () => [...(menu.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    items()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
      if (e.key !== 'Tab') return;
      // The focus goes round inside the menu, never to the page behind it.
      const all = items();
      const at = all.indexOf(document.activeElement as HTMLElement);
      const leaves = e.shiftKey ? at <= 0 : at === -1 || at === all.length - 1;
      if (!leaves) return;
      e.preventDefault();
      all[e.shiftKey ? all.length - 1 : 0]?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      button?.focus();
    };
  }, [menuOpen, phone]);

  const toggle = () => {
    setCollapsed((c) => {
      localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1');
      return !c;
    });
  };

  return (
    <div className={`flex h-full ${phone ? 'flex-col' : 'flex-row'}`}>
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          main.current?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:border focus:border-accent focus:bg-surface focus:px-4 focus:py-2 focus:text-sm"
      >
        {t('nav.skip')}
      </a>

      {/* Phone: top bar */}
      {phone && (
        <header
          className="flex shrink-0 items-center gap-3 border-b border-line bg-surface px-3"
          style={{ paddingTop: 'env(safe-area-inset-top)' }}
        >
          <div className="flex h-12 flex-1 items-center gap-2">
            <ShellOrb size={22} />
            <span className="truncate text-sm font-semibold">{t('app.name')}</span>
          </div>
          <HealthIndicator compact />
          <button
            ref={menuButton}
            type="button"
            onClick={() => setMenuOpen(true)}
            className="rounded-lg p-2 text-muted hover:bg-raised hover:text-fg"
            aria-label={t('nav.openMenu')}
            aria-expanded={menuOpen}
            aria-controls="mobile-menu"
            data-testid="mobile-menu-button"
          >
            <Menu className="size-5" aria-hidden />
          </button>
        </header>
      )}

      {/* Phone: menu with every section */}
      {phone && menuOpen && (
        <div
          className="fixed inset-0 z-40"
          role="dialog"
          aria-modal="true"
          aria-label={t('nav.label')}
        >
          <button
            type="button"
            tabIndex={-1}
            className="absolute inset-0 bg-black/50"
            aria-label={t('nav.closeMenu')}
            onClick={() => setMenuOpen(false)}
          />
          <div
            ref={menu}
            id="mobile-menu"
            className="absolute inset-y-0 right-0 flex w-72 max-w-[85vw] flex-col border-l border-line bg-surface"
            style={{
              paddingTop: 'env(safe-area-inset-top)',
              paddingBottom: 'env(safe-area-inset-bottom)',
            }}
          >
            <div className="flex h-12 items-center justify-between px-4">
              <span className="text-sm font-semibold">{t('nav.label')}</span>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                className="rounded-lg p-2 text-muted hover:bg-raised hover:text-fg"
                aria-label={t('nav.closeMenu')}
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>
            <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2">
              <NavItems
                collapsed={false}
                needsYou={needsYou.total}
                unread={unread}
                onNavigate={() => setMenuOpen(false)}
              />
            </nav>
            <div className="border-t border-line p-3">
              <Account user={user} compact={false} />
            </div>
          </div>
        </div>
      )}

      {/* Laptop and desktop: sidebar */}
      {!phone && (
        <aside
          className={`flex shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-200 ${collapsed ? 'w-16' : 'w-60'}`}
          aria-label={t('nav.label')}
        >
          <div className="flex h-14 items-center gap-3 px-4">
            <ShellOrb size={24} />
            {!collapsed && <span className="truncate text-sm font-semibold">{t('app.name')}</span>}
          </div>

          <nav className="flex flex-1 flex-col gap-0.5 px-2 py-2">
            <NavItems collapsed={collapsed} needsYou={needsYou.total} unread={unread} />
          </nav>

          <div className="flex flex-col gap-3 border-t border-line p-3">
            <HealthIndicator compact={collapsed} />
            <Account user={user} compact={collapsed} />
            <button
              type="button"
              onClick={toggle}
              className="flex items-center gap-2 rounded-lg p-2 text-xs text-faint hover:bg-raised hover:text-fg"
              aria-label={collapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
              aria-expanded={!collapsed}
            >
              {collapsed ? (
                <PanelLeftOpen className="size-4" aria-hidden />
              ) : (
                <PanelLeftClose className="size-4" aria-hidden />
              )}
              {!collapsed && t('nav.collapse')}
            </button>
          </div>
        </aside>
      )}

      <main
        ref={main}
        id="main"
        tabIndex={-1}
        className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto outline-none"
      >
        <Outlet />
      </main>

      {/* Phone: tab bar */}
      {phone && (
        <nav
          className="grid shrink-0 grid-cols-4 border-t border-line bg-surface"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          aria-label={t('nav.tabs')}
          data-testid="mobile-tabs"
        >
          {TABS.map(({ path, label, icon: Icon }) => (
            <NavLink
              key={path}
              to={path}
              end={path === '/'}
              className={({ isActive }) =>
                `relative flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] ${
                  isActive ? 'text-fg' : 'text-muted'
                }`
              }
            >
              <span className="relative">
                <Icon className="size-5" aria-hidden />
                {path === '/activity' && needsYou.total > 0 && (
                  <span className="absolute -top-1.5 -right-3">
                    <Badge
                      count={needsYou.total}
                      label={t('nav.needsYou', { count: needsYou.total })}
                    />
                  </span>
                )}
              </span>
              <span className="max-w-full truncate px-1">{t(label)}</span>
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  );
}
