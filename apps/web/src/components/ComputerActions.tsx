import type { ComputerAction } from '@acc/contracts';
import {
  AppWindow,
  Check,
  FolderOpen,
  Globe,
  LoaderCircle,
  Monitor,
  Music,
  Play,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiRequestError } from '../api/client.js';
import { runComputerAction } from '../api/pc.js';
import { useT } from '../i18n/index.js';
import type { MessageKey } from '../i18n/en.js';

type State =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'done'; device: string }
  | { phase: 'failed'; message: string };

const ICON: Record<ComputerAction['action'], typeof Monitor> = {
  open_app: AppWindow,
  open_folder: FolderOpen,
  open_website: Globe,
  focus_window: Monitor,
  volume_set: Volume2,
  volume_up: Volume2,
  volume_down: Volume2,
  mute: Volume2,
  play_pause: Music,
  next_track: Music,
  previous_track: Music,
};

/** Blocks that already ran in this tab, so a remount or a second view does not run them again. */
const ran = new Set<string>();

/**
 * A reply's ```computer block (M51): what it does on the owner's computer. A reply that was
 * just written for the owner runs at once, as they chose; any other (an older reply, one that
 * used web pages or notes) waits for Run.
 */
export function ComputerActions({
  actions,
  runKey,
  auto,
}: {
  actions: ComputerAction[];
  /** The message and block this is, for running it once. */
  runKey: string;
  auto: boolean;
}) {
  const t = useT();
  const [states, setStates] = useState<State[]>(() => actions.map(() => ({ phase: 'idle' })));
  const busy = useRef(false);

  const set = (i: number, s: State) => setStates((prev) => prev.map((p, j) => (j === i ? s : p)));

  async function runAll(source: 'chat' | 'button') {
    if (busy.current) return;
    busy.current = true;
    ran.add(runKey);
    for (const [i, action] of actions.entries()) {
      set(i, { phase: 'running' });
      try {
        const res = await runComputerAction(action, source);
        set(i, { phase: 'done', device: res.device.name });
      } catch (err) {
        set(i, { phase: 'failed', message: failure(t, err) });
        // The rest may depend on this one (open an app, then play): stop here.
        break;
      }
    }
    busy.current = false;
  }

  useEffect(() => {
    if (!auto || ran.has(runKey)) return;
    // Started after this render; a remount in between does not start it twice.
    const timer = setTimeout(() => void runAll('chat'), 0);
    return () => clearTimeout(timer);
    // Runs once per block; runAll only reads stable values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, runKey]);

  const anyRunning = states.some((s) => s.phase === 'running');
  const allDone = states.every((s) => s.phase === 'done');
  return (
    <div
      className="my-2 rounded-xl border border-line bg-raised/40 px-3 py-2"
      role="group"
      aria-label={t('pc.title')}
    >
      <ul className="flex flex-col gap-1.5">
        {actions.map((a, i) => {
          const Icon = ICON[a.action];
          const s = states[i] ?? { phase: 'idle' };
          return (
            <li key={i} className="flex min-w-0 items-center gap-2 text-sm">
              <Icon className="size-4 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{describe(t, a)}</span>
              {s.phase === 'running' && (
                <LoaderCircle className="size-4 shrink-0 animate-spin text-faint" aria-hidden />
              )}
              {s.phase === 'done' && (
                <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
                  <Check className="size-3.5" aria-hidden />
                  {t('pc.doneOn', { device: s.device })}
                </span>
              )}
              {s.phase === 'failed' && (
                <span className="flex min-w-0 items-center gap-1 text-xs text-danger" role="note">
                  <X className="size-3.5 shrink-0" aria-hidden />
                  <span className="min-w-0 break-words">{s.message}</span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {!allDone && !anyRunning && (
        <button
          type="button"
          className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-xs text-fg hover:bg-raised"
          onClick={() => void runAll('button')}
        >
          <Play className="size-3.5" aria-hidden />
          {states.some((s) => s.phase !== 'idle') ? t('pc.retry') : t('pc.run')}
        </button>
      )}
    </div>
  );
}

/** Our own words for the errors the owner can fix; the computer's words for the rest. */
function failure(t: (k: MessageKey) => string, err: unknown): string {
  if (err instanceof ApiRequestError) {
    if (err.code === 'no_computer') return t('pc.error.noComputer');
    if (err.code === 'pc_off') return t('pc.error.off');
    if (err.code === 'unsupported') return t('pc.error.unsupported');
    if (err.code === 'device_offline' || err.code === 'device_timeout')
      return t('pc.error.offline');
    return err.message;
  }
  return t('error.unknown');
}

function describe(
  t: (k: MessageKey, v?: Record<string, string | number>) => string,
  a: ComputerAction,
) {
  const target = a.target ?? '';
  switch (a.action) {
    case 'open_app':
      return t('pc.openApp', { target });
    case 'open_folder':
      return t('pc.openFolder', { target });
    case 'open_website':
      return t('pc.openWebsite', { target });
    case 'focus_window':
      return t('pc.focusWindow', { target });
    case 'volume_set':
      return t('pc.volumeSet', { value: a.value ?? 0 });
    default:
      return t(`pc.${a.action}` as MessageKey);
  }
}
