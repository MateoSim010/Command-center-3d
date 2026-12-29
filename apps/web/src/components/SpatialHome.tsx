import { taskIsDone, type User } from '@acc/contracts';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  type LucideIcon,
} from 'lucide-react';
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { useBriefing } from '../api/briefing.js';
import { useConversations, useStartConversation } from '../api/conversations.js';
import { useDevices } from '../api/devices.js';
import { useProjects } from '../api/projects.js';
import { useTasks } from '../api/tasks.js';
import { useUsage } from '../api/usage.js';
import { formatUsd } from '../format.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';
import { useReducedMotion } from '../orbPreference.js';
import { SECTIONS } from '../sections.js';
import {
  EASE_CSS,
  DWELL_MS,
  moveMs,
  planeTransform,
  SIDES,
  type Side,
  type View,
  viewForEdge,
  viewForKey,
  worldTransform,
  zoneAt,
} from '../spatial/camera.js';
import type { SpaceSpec } from '../spatial/spaces.js';
import { startWorld, type WorldRenderer } from '../spatial/world.js';
import { usePresenceRuns, useOrbActivity } from './AiPresence.js';
import { PendingApprovalsCard } from './Approvals.js';
import { BriefingCard, hasNews } from './BriefingCard.js';
import { Composer } from './Composer.js';
import { ConversationList } from './ConversationList.js';
import { DustOrb } from './DustOrb.js';
import { HealthIndicator } from './HealthIndicator.js';
import { SPACE_LABEL } from './spaces/SpaceLink.js';
import { SpaceView } from './spaces/Spaces.js';
import { TaskStatusBadge } from './tasks.js';
import { FormError } from './ui.js';
import { WorldConversation } from './WorldConversation.js';

/** The conversation held in the world, kept for this browser tab (M48). */
const CONVERSATION_KEY = 'acc.spatial.conversation';
function storedConversation(): string | null {
  try {
    return sessionStorage.getItem(CONVERSATION_KEY);
  } catch {
    return null;
  }
}
function storeConversation(id: string | null) {
  try {
    if (id) sessionStorage.setItem(CONVERSATION_KEY, id);
    else sessionStorage.removeItem(CONVERSATION_KEY);
  } catch {
    // Private mode: the conversation is kept only while the page is open.
  }
}

/** What each direction holds (spec §5.2: a clean landing; the rest one look away). */
const PLACE: Record<View, MessageKey> = {
  center: 'spatial.center',
  left: 'spatial.places',
  right: 'spatial.activity',
  top: 'spatial.system',
  bottom: 'spatial.chats',
  space: 'spatial.space',
};
const INTRO: Record<Side, MessageKey> = {
  left: 'spatial.placesIntro',
  right: 'spatial.activityIntro',
  top: 'spatial.systemIntro',
  bottom: 'spatial.chatsIntro',
};

/** The size of an element, kept up to date. */
function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** Typing in a field must never turn the world. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.closest('input, textarea, select, [role="dialog"], [role="textbox"]') !== null
  );
}

function Panel({
  side,
  view,
  width,
  height,
  mounted,
  headingRef,
  children,
  footer,
}: {
  side: Side;
  view: View;
  width: number;
  height: number;
  mounted: boolean;
  headingRef: (el: HTMLHeadingElement | null) => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const t = useT();
  const here = view === side;
  return (
    <section
      className="spatial-panel absolute top-1/2 left-1/2 flex flex-col rounded-2xl border border-white/10 bg-[rgb(10_10_12/0.78)] shadow-[0_30px_80px_rgb(0_0_0/0.6)]"
      style={{
        width,
        height,
        marginLeft: -width / 2,
        marginTop: -height / 2,
        transform: planeTransform(side),
        // In a space the owner has flown past the places around the centre.
        opacity: here ? 1 : view === 'space' ? 0 : 0.28,
        visibility: view === 'space' ? 'hidden' : 'visible',
        pointerEvents: here ? 'auto' : 'none',
        transition: 'opacity 500ms ease, visibility 0s linear 500ms',
      }}
      inert={!here}
      aria-labelledby={`spatial-${side}`}
      data-place={side}
    >
      <header className="px-7 pt-6 pb-4">
        <h2
          id={`spatial-${side}`}
          ref={headingRef}
          tabIndex={-1}
          className="text-xl font-semibold tracking-tight outline-none"
        >
          {t(PLACE[side])}
        </h2>
        <p className="mt-1 text-sm text-muted">{t(INTRO[side])}</p>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-4">{mounted && children}</div>
      {footer && <footer className="border-t border-white/10 px-7 py-3 text-sm">{footer}</footer>}
    </section>
  );
}

const linkClass = 'inline-flex min-h-11 items-center text-muted hover:text-fg';

function Places() {
  const t = useT();
  const projects = useProjects();
  return (
    <div className="flex flex-col gap-6">
      <nav aria-label={t('spatial.places')}>
        <ul className="grid grid-cols-3 gap-2">
          {SECTIONS.filter((s) => s.path !== '/').map(({ path, label, icon: Icon }) => (
            <li key={path}>
              <Link
                to={path}
                className="flex min-h-16 flex-col justify-center gap-1.5 rounded-xl border border-white/10 px-4 py-3 text-sm text-muted transition-colors hover:border-white/30 hover:bg-white/5 hover:text-fg"
              >
                <Icon className="size-4" aria-hidden />
                <span className="truncate">{t(label)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {projects.data && projects.data.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-medium tracking-wide text-faint uppercase">
            {t('spatial.projects')}
          </h3>
          <ul className="flex flex-col">
            {projects.data.slice(0, 6).map((p) => (
              <li key={p.id} className="border-t border-white/5 first:border-t-0">
                <Link to={`/projects/${p.id}`} className={`${linkClass} w-full truncate`}>
                  {p.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Activity({
  waiting,
  onOpen,
}: {
  waiting: number;
  /** Opens an agent or a task as a space, here in the world (M60). */
  onOpen: (spec: SpaceSpec) => void;
}) {
  const t = useT();
  const runs = usePresenceRuns().data ?? [];
  const tasks = useTasks().data ?? [];
  const running = runs.filter((r) => r.status === 'running');
  const recent = runs.filter((r) => r.status !== 'running').slice(0, 3);
  const openTasks = tasks.filter((x) => !taskIsDone(x.status)).slice(0, 5);
  const row = 'flex min-h-11 w-full items-center gap-3 py-1.5 text-left text-sm hover:text-fg';
  const dot = (status: string) =>
    status === 'running'
      ? 'bg-warn'
      : status === 'succeeded'
        ? 'bg-ok'
        : status === 'failed'
          ? 'bg-danger'
          : 'bg-faint';
  const runLabel = (r: (typeof runs)[number]) => (
    <>
      <span className={`size-2 shrink-0 rounded-full ${dot(r.status)}`} aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">{r.agentName}</span>
        <span className="text-muted"> · {r.task}</span>
      </span>
      <span className="shrink-0 text-xs text-faint">{t(`runs.status.${r.status}`)}</span>
    </>
  );
  return (
    <div className="flex flex-col gap-5">
      {/* What waits for the owner first: it cannot go on without them. */}
      <PendingApprovalsCard />
      {/* Then what happened while they were away (M59). */}
      <BriefingCard />
      {running.length === 0 && waiting === 0 && openTasks.length === 0 && (
        <p className="text-sm text-faint">{t('spatial.activityNone')}</p>
      )}
      {/* Open tasks and agents at work open as a space, without leaving the world (M60). */}
      {openTasks.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-medium tracking-wide text-faint uppercase">
            {t('space.tasksOpen', { count: openTasks.length })}
          </h3>
          <ul className="flex flex-col" data-testid="world-tasks">
            {openTasks.map((x) => (
              <li key={x.id} className="border-t border-white/5 first:border-t-0">
                <button
                  type="button"
                  className={row}
                  onClick={() => onOpen({ kind: 'task', id: x.id, title: x.title })}
                >
                  <span className="min-w-0 flex-1 truncate">{x.title}</span>
                  <TaskStatusBadge status={x.status} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {(running.length > 0 || recent.length > 0) && (
        <ul className="flex flex-col" data-testid="world-runs">
          {running.map((r) => {
            const agentId = r.agentId;
            return (
              <li key={r.id} className="border-t border-white/5 first:border-t-0">
                {agentId ? (
                  <button
                    type="button"
                    className={row}
                    onClick={() => onOpen({ kind: 'agent', id: agentId, title: r.agentName })}
                  >
                    {runLabel(r)}
                  </button>
                ) : (
                  <Link to={`/activity/runs/${r.id}`} className={row}>
                    {runLabel(r)}
                  </Link>
                )}
              </li>
            );
          })}
          {recent.map((r) => (
            <li key={r.id} className="border-t border-white/5 first:border-t-0">
              <Link to={`/activity/runs/${r.id}`} className={row}>
                {runLabel(r)}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {tasks.length > 0 && (
        <button
          type="button"
          className="inline-flex min-h-11 items-center self-start text-sm text-muted hover:text-fg"
          onClick={() => onOpen({ kind: 'task' })}
        >
          {t('spatial.allTasks')}
        </button>
      )}
    </div>
  );
}

function System() {
  const t = useT();
  const devices = useDevices().data;
  const usage = useUsage().data;
  const budget = usage?.budgets.find((b) => b.projectId === null);
  return (
    <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-6 gap-y-4 text-sm">
      <dt className="text-faint">{t('spatial.health')}</dt>
      <dd>
        <HealthIndicator />
      </dd>
      <dt className="text-faint">{t('spatial.spend')}</dt>
      <dd data-testid="spatial-spend">
        {usage
          ? budget
            ? t('spatial.spendOf', {
                spent: formatUsd(usage.total.costUsd),
                limit: formatUsd(budget.monthlyLimitUsd),
              })
            : t('spatial.spendMonth', { spent: formatUsd(usage.total.costUsd) })
          : t('app.loading')}
      </dd>
      <dt className="text-faint">{t('spatial.devices')}</dt>
      <dd>
        {!devices ? (
          t('app.loading')
        ) : devices.length === 0 ? (
          <span className="text-muted">{t('spatial.devicesNone')}</span>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {devices.map((d) => (
              <li key={d.id} className="flex items-center gap-2">
                <span
                  className={`size-2 shrink-0 rounded-full ${d.online ? 'bg-ok' : 'bg-faint'}`}
                  aria-hidden
                />
                <span className="truncate">{d.name}</span>
                <span className="text-xs text-faint">
                  {t(d.online ? 'devices.online' : 'devices.offline')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </dd>
    </dl>
  );
}

function Chats() {
  const t = useT();
  const recent = useConversations();
  return <ConversationList conversations={recent.data?.slice(0, 8)} empty={t('chats.empty')} />;
}

const ARROW_ICON: Record<Exclude<View, 'space'>, LucideIcon> = {
  center: Circle,
  left: ChevronLeft,
  right: ChevronRight,
  top: ChevronUp,
  bottom: ChevronDown,
};
const COMPASS_CELL: Record<Exclude<View, 'space'>, string> = {
  top: 'col-start-2 row-start-1',
  left: 'col-start-1 row-start-2',
  center: 'col-start-2 row-start-2',
  right: 'col-start-3 row-start-2',
  bottom: 'col-start-2 row-start-3',
};
const EDGE_POSITION: Record<Side, string> = {
  left: 'left-0 top-1/2 -translate-y-1/2 flex-row',
  right: 'right-0 top-1/2 -translate-y-1/2 flex-row-reverse',
  top: 'top-0 left-1/2 -translate-x-1/2 flex-col',
  bottom: 'bottom-0 left-1/2 -translate-x-1/2 flex-col-reverse',
};

/**
 * The spatial Command Center (Phase 8 · M47): the orb in a quiet, dark world, with a place in
 * each direction. Resting the pointer on an edge, the arrow keys or the compass turn the view;
 * Escape comes back. Only the place in view can be used; the others stay faintly visible.
 */
export function SpatialHome({ user, greeting }: { user: User; greeting: string }) {
  const t = useT();
  const errorText = useErrorText();
  const start = useStartConversation();
  // The conversation in the world, and whether its first message still needs a reply.
  const [conversation, setConversation] = useState<{ id: string; auto: boolean } | null>(() => {
    const id = storedConversation();
    return id ? { id, auto: false } : null;
  });
  // Where the newest reply took the owner (M48).
  const [space, setSpace] = useState<{
    spec: SpaceSpec;
    reply: string;
    onChoose: ((option: string) => void) | undefined;
  } | null>(null);
  const [moveDuration, setMoveDuration] = useState(0);
  const reduced = useReducedMotion();
  const { state, running, waiting } = useOrbActivity();
  const briefing = useBriefing().data;
  const news = briefing ? hasNews(briefing) : false;
  const [view, setView] = useState<View>('center');
  const [armed, setArmed] = useState<Side | null>(null);
  const [visited, setVisited] = useState<ReadonlySet<View>>(() => new Set(['center']));
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const centerRef = useRef<HTMLDivElement>(null);
  const orbRef = useRef<HTMLDivElement>(null);
  const world = useRef<WorldRenderer | null>(null);
  const headings = useRef<Partial<Record<Side | 'space', HTMLHeadingElement | null>>>({});
  const viewRef = useRef<View>('center');
  const zone = useRef<Side | null>(null);
  const dwell = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const focusNext = useRef(false);
  const reducedRef = useRef(reduced);
  const { w, h } = useSize(stageRef);

  useEffect(() => {
    reducedRef.current = reduced;
  }, [reduced]);

  const go = useCallback((next: View, how: 'pointer' | 'key' | 'button') => {
    clearTimeout(dwell.current);
    setArmed(null);
    if (next === viewRef.current) return;
    setMoveDuration(moveMs(viewRef.current, next));
    viewRef.current = next;
    focusNext.current = how !== 'pointer';
    setView(next);
    setVisited((v) => (v.has(next) ? v : new Set([...v, next])));
    world.current?.setView(next);
  }, []);

  // Keyboard and the compass move the focus with the view, so the next Tab is in the new place.
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    if (view === 'center') {
      centerRef.current?.querySelector('textarea')?.focus({ preventScroll: true });
    } else {
      headings.current[view]?.focus({ preventScroll: true });
    }
  }, [view]);

  const onSpace = useCallback(
    (spec: SpaceSpec, reply: string, onChoose?: (option: string) => void) => {
      setSpace({ spec, reply, onChoose });
      go('space', 'button');
    },
    [go],
  );
  const onStart = async (content: string) => {
    const c = await start.mutateAsync(content);
    storeConversation(c.id);
    setConversation({ id: c.id, auto: true });
  };
  const onNew = useCallback(() => {
    storeConversation(null);
    setConversation(null);
    setSpace(null);
    // Back to the empty message box.
    requestAnimationFrame(() =>
      centerRef.current?.querySelector('textarea')?.focus({ preventScroll: true }),
    );
  }, []);

  // The world behind it all.
  useEffect(() => {
    if (!canvasRef.current) return;
    const r = startWorld(canvasRef.current, {
      view: viewRef.current,
      state: 'idle',
      reducedMotion: () => reducedRef.current,
    });
    world.current = r;
    return () => {
      r?.destroy();
      world.current = null;
      clearTimeout(dwell.current);
    };
  }, []);
  useEffect(() => world.current?.setState(state), [state]);

  // The orb's light on the water follows where the orb is drawn.
  // Smaller while a conversation is shown under it.
  const orbSize = Math.round(
    conversation ? Math.max(150, Math.min(260, h * 0.28)) : Math.max(200, Math.min(400, h * 0.44)),
  );
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const orb = orbRef.current;
    if (!stage || !orb || viewRef.current !== 'center') return;
    const s = stage.getBoundingClientRect();
    const o = orb.getBoundingClientRect();
    world.current?.setOrbOffset(o.top + o.height / 2 - (s.top + s.height / 2));
  }, [w, h, orbSize]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (isTyping(e.target)) return;
      const next = viewForKey(viewRef.current, e.key);
      if (!next) return;
      e.preventDefault();
      go(next, 'key');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.buttons !== 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    const overControl = e.target instanceof Element && e.target.closest('[data-no-dwell]') !== null;
    const edge = overControl
      ? null
      : zoneAt((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
    if (edge === zone.current) return;
    zone.current = edge;
    clearTimeout(dwell.current);
    const next = edge ? viewForEdge(viewRef.current, edge) : null;
    if (!edge || !next) {
      setArmed(null);
      return;
    }
    setArmed(edge);
    setVisited((v) => (v.has(next) ? v : new Set([...v, next])));
    dwell.current = setTimeout(() => go(next, 'pointer'), DWELL_MS);
  };
  const onPointerLeave = () => {
    zone.current = null;
    clearTimeout(dwell.current);
    setArmed(null);
  };

  const panelW = Math.round(Math.min(880, w * 0.72));
  const panelH = Math.round(Math.min(600, h * 0.78));
  const transition = reduced ? 'none' : `transform ${moveDuration}ms ${EASE_CSS}`;
  // The windows of an explanation use the room there is; the other spaces are one panel.
  const wide = space?.spec.kind === 'explain';
  const spaceW = Math.round(Math.min(wide ? 1640 : 1180, w * (wide ? 0.92 : 0.86)));
  const spaceH = Math.round(Math.min(wide ? 940 : 700, h * (wide ? 0.86 : 0.8)));
  const placeName = t(PLACE[view]);
  const heading = (side: Side) => (el: HTMLHeadingElement | null) => {
    headings.current[side] = el;
  };
  const panelProps = (side: Side) => ({
    side,
    view,
    width: panelW,
    height: panelH,
    mounted: visited.has(side),
    headingRef: heading(side),
  });

  return (
    <div
      ref={stageRef}
      className="spatial relative h-full min-h-[560px] overflow-clip bg-black text-fg"
      data-testid="spatial-home"
      data-view={view}
      data-space={view === 'space' ? space?.spec.kind : undefined}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      // The world is turned, never scrolled: overflow clip keeps focus and scripts from
      // scrolling the stage (a scrolled stage moved the compass from under the pointer).
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" aria-hidden />
      {/* The stage and the world only hold the planes: they never catch a click themselves,
          or a turned world would lie over the place in view. */}
      <div className="pointer-events-none absolute inset-0" style={{ perspective: '1000px' }}>
        <div
          className="pointer-events-none absolute inset-0"
          style={{ transformStyle: 'preserve-3d', transform: worldTransform(view), transition }}
        >
          {/* The centre: the orb, a greeting and the message box. */}
          <div
            ref={centerRef}
            className="absolute inset-0 flex flex-col items-center justify-center gap-5 px-8"
            style={{
              transform: planeTransform('center'),
              // Flying into a space, the owner passes the orb: it fades before it is reached.
              opacity: view === 'center' ? 1 : view === 'space' ? 0 : 0.28,
              visibility: view === 'space' ? 'hidden' : 'visible',
              pointerEvents: view === 'center' ? 'auto' : 'none',
              transition: reduced
                ? 'none'
                : view === 'space'
                  ? 'opacity 450ms ease, visibility 0s linear 450ms'
                  : 'opacity 600ms ease 300ms',
            }}
            inert={view !== 'center'}
            data-place="center"
          >
            <div ref={orbRef} className="pointer-events-none -my-10">
              <DustOrb size={orbSize} state={state} running={running} waiting={waiting} />
            </div>
            <p className="sr-only" data-testid="orb-summary">
              {t(`orb.state.${state}`)}
              {running > 0 && ` · ${t('orb.running', { count: running })}`}
              {waiting > 0 && ` · ${t('orb.waiting', { count: waiting })}`}
            </p>
            {conversation ? (
              <>
                <h1 className="sr-only">
                  {t('home.greeting', { greeting, name: user.displayName })}
                </h1>
                <WorldConversation
                  key={conversation.id}
                  id={conversation.id}
                  autoStart={conversation.auto}
                  maxHeight={Math.round(h * 0.34)}
                  onSpace={onSpace}
                  onNew={onNew}
                />
              </>
            ) : (
              <>
                <h1 className="text-center text-3xl font-semibold tracking-tight">
                  {t('home.greeting', { greeting, name: user.displayName })}
                </h1>
                <div className="w-full max-w-2xl">
                  <FormError message={errorText(start.error)} />
                  <Composer
                    autoFocus
                    placeholder={t('home.placeholder')}
                    onSend={onStart}
                    footer={t('home.footer')}
                  />
                </div>
              </>
            )}
            <div className="flex min-h-11 flex-wrap items-center justify-center gap-3 text-sm">
              {news && (
                <button
                  type="button"
                  onClick={() => go('right', 'button')}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full border border-accent/40 px-4 text-accent hover:bg-accent/10"
                >
                  <span className="size-2 rounded-full bg-accent" aria-hidden />
                  {t('briefing.title')}
                </button>
              )}
              {waiting > 0 && (
                <button
                  type="button"
                  onClick={() => go('right', 'button')}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full border border-warn/40 px-4 text-warn hover:bg-warn/10"
                >
                  <span className="size-2 rounded-full bg-warn" aria-hidden />
                  {t('orb.waiting', { count: waiting })}
                </button>
              )}
              <p className="text-faint">{t('spatial.hint')}</p>
            </div>
          </div>

          <Panel
            {...panelProps('left')}
            footer={
              <Link to="/projects" className={linkClass}>
                {t('spatial.allProjects')}
              </Link>
            }
          >
            <Places />
          </Panel>
          <Panel
            {...panelProps('right')}
            footer={
              <Link to="/activity" className={linkClass}>
                {t('spatial.openActivity')}
              </Link>
            }
          >
            <Activity waiting={waiting} onOpen={(spec) => onSpace(spec, '')} />
          </Panel>
          <Panel
            {...panelProps('top')}
            footer={
              <Link to="/settings/system" className={linkClass}>
                {t('spatial.openSystem')}
              </Link>
            }
          >
            <System />
          </Panel>
          <Panel
            {...panelProps('bottom')}
            footer={
              <Link to="/chats" className={linkClass}>
                {t('spatial.allChats')}
              </Link>
            }
          >
            <Chats />
          </Panel>

          {space && (
            <SpaceView
              key={`${space.spec.kind}:${space.reply.length}:${space.spec.name ?? ''}:${space.spec.query ?? ''}:${space.spec.id ?? ''}`}
              spec={space.spec}
              reply={space.reply}
              here={view === 'space'}
              width={spaceW}
              height={spaceH}
              headingRef={(el) => {
                headings.current.space = el;
              }}
              onBack={() => go('center', 'button')}
              reduced={reduced}
              onOpen={(spec) => onSpace(spec, '')}
              onChoose={
                space.onChoose &&
                ((option) => {
                  // The answer to a choice is written at the centre, then opens its own space.
                  go('center', 'button');
                  space.onChoose?.(option);
                })
              }
            />
          )}
        </div>
      </div>

      {/* Edge hints, for the mouse: the compass and the arrow keys do the same. */}
      <div aria-hidden>
        {SIDES.map((side) => {
          const next = viewForEdge(view, side);
          if (!next) return null;
          return (
            <button
              key={side}
              type="button"
              tabIndex={-1}
              onClick={() => go(next, 'pointer')}
              data-armed={armed === side || undefined}
              className={`spatial-edge absolute flex min-h-11 min-w-11 items-center justify-center gap-2 p-3 text-[11px] font-medium tracking-[0.18em] text-white/40 uppercase transition-colors hover:text-white ${EDGE_POSITION[side]}`}
            >
              <span className="spatial-edge-line" data-side={side} />
              <span
                className={side === 'left' || side === 'right' ? '[writing-mode:vertical-rl]' : ''}
              >
                {next === 'center' ? t('spatial.back') : t(PLACE[next])}
              </span>
            </button>
          );
        })}
      </div>

      <div
        className="pointer-events-none absolute bottom-5 left-5 flex items-end gap-3"
        data-no-dwell
        data-testid="spatial-compass"
      >
        <div
          role="group"
          aria-label={t('spatial.compass')}
          className="grid grid-cols-3 grid-rows-3"
        >
          {/* In a space only the way back is shown: the edges and arrows do nothing there,
              and the space reaches down to the compass. */}
          {(view === 'space'
            ? (['center'] as const)
            : (['top', 'left', 'center', 'right', 'bottom'] as const)
          ).map((v) => {
            const Icon = ARROW_ICON[v];
            return (
              <button
                key={v}
                type="button"
                onClick={() => go(v, 'button')}
                aria-pressed={view === v}
                aria-label={view === 'space' && v === 'center' ? t('spatial.back') : t(PLACE[v])}
                title={view === 'space' && v === 'center' ? t('spatial.back') : t(PLACE[v])}
                className={`pointer-events-auto flex size-11 items-center justify-center rounded-full transition-colors ${COMPASS_CELL[v]} ${
                  view === v ? 'text-fg' : 'text-white/35 hover:text-fg'
                }`}
              >
                <Icon className={v === 'center' ? 'size-3' : 'size-4'} aria-hidden />
              </button>
            );
          })}
        </div>
        <p className="pb-3 text-xs text-faint" aria-live="polite">
          {t('spatial.youSee', {
            place:
              view === 'space' && space
                ? `${placeName} · ${t(SPACE_LABEL[space.spec.kind])}`
                : placeName,
          })}
        </p>
      </div>
    </div>
  );
}
