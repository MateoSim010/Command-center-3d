import type { DesktopSession } from '@acc/contracts';
import { Check, Hand, MonitorPlay, Pause, Play, SkipForward, Square, Undo2 } from 'lucide-react';
import { Link } from 'react-router';
import { useStopRun } from '../api/agents.js';
import { desktopFrameUrl, useDesktopControl } from '../api/desktop.js';
import { useErrorText, useT } from '../i18n/index.js';
import { Button, FormError } from './ui.js';

const STATE_STYLE: Record<DesktopSession['state'], string> = {
  running: 'border-accent/50 text-accent',
  waiting: 'border-warn/50 text-warn',
  paused: 'border-line text-muted',
  takeover: 'border-ok/50 text-ok',
};

const small = 'px-2.5 py-1.5 text-xs';

/**
 * A run operating a computer (M26, spec §17): the latest screenshot with the pointer and where
 * the next or last action lands, what the agent says it is doing, and the owner's controls.
 */
export function DesktopPanel({
  session,
  link = true,
}: {
  session: DesktopSession;
  link?: boolean;
}) {
  const t = useT();
  const errorText = useErrorText();
  const control = useDesktopControl(session.runId);
  const stop = useStopRun();
  const busy = control.isPending || stop.isPending;
  const step = session.pending ?? session.last;
  const marker = session.pending?.target ?? session.last?.target ?? null;
  const send = (action: 'pause' | 'resume' | 'takeover' | 'giveback' | 'allow' | 'skip') =>
    control.mutate({ action });

  return (
    <div className="rounded-xl border border-line p-3" data-testid="desktop-session">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {link ? (
            <Link
              to={`/activity/runs/${session.runId}`}
              className="text-sm font-medium hover:text-accent"
            >
              {session.agentName}
            </Link>
          ) : (
            <p className="text-sm font-medium">{session.agentName}</p>
          )}
          <p className="truncate text-xs text-muted">
            {session.deviceName} · {session.task}
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${STATE_STYLE[session.state]}`}
          data-testid="desktop-state"
          data-state={session.state}
        >
          {t(`desktop.state.${session.state}`)}
        </span>
      </div>

      <div className="relative mt-3 overflow-hidden rounded-lg border border-line bg-bg">
        {session.frame ? (
          <img
            src={desktopFrameUrl(session.runId, session.frame.at)}
            alt={t('desktop.screenAlt', { device: session.deviceName })}
            className="block h-auto w-full"
            width={session.frame.width}
            height={session.frame.height}
          />
        ) : (
          <div className="flex aspect-video items-center justify-center text-xs text-faint">
            <MonitorPlay className="mr-2 size-4" aria-hidden /> {t('desktop.noScreen')}
          </div>
        )}
        {session.frame?.cursor && (
          <span
            aria-hidden
            className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg bg-fg"
            style={{
              left: `${session.frame.cursor.x * 100}%`,
              top: `${session.frame.cursor.y * 100}%`,
            }}
          />
        )}
        {marker && (
          <span
            aria-hidden
            data-testid="desktop-marker"
            className={`pointer-events-none absolute size-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 ${session.pending ? 'animate-pulse border-warn' : 'border-accent'}`}
            style={{ left: `${marker.x * 100}%`, top: `${marker.y * 100}%` }}
          />
        )}
      </div>

      {session.narration && <p className="mt-2 text-sm text-muted">{session.narration}</p>}
      {step && (
        <p className="mt-1 text-xs" data-testid="desktop-step">
          <span className="text-faint">
            {session.pending ? t('desktop.next') : t('desktop.last')}:{' '}
          </span>
          <span className={session.pending ? 'text-warn' : 'text-fg'}>{step.summary}</span>
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {session.state === 'waiting' && (
          <>
            <Button className={small} disabled={busy} onClick={() => send('allow')}>
              <Check className="size-3.5" aria-hidden /> {t('desktop.allow')}
            </Button>
            <Button variant="ghost" className={small} disabled={busy} onClick={() => send('skip')}>
              <SkipForward className="size-3.5" aria-hidden /> {t('desktop.skip')}
            </Button>
          </>
        )}
        {session.state === 'paused' ? (
          <Button variant="ghost" className={small} disabled={busy} onClick={() => send('resume')}>
            <Play className="size-3.5" aria-hidden /> {t('desktop.resume')}
          </Button>
        ) : (
          session.state !== 'takeover' && (
            <Button variant="ghost" className={small} disabled={busy} onClick={() => send('pause')}>
              <Pause className="size-3.5" aria-hidden /> {t('desktop.pause')}
            </Button>
          )
        )}
        {session.state === 'takeover' ? (
          <Button className={small} disabled={busy} onClick={() => send('giveback')}>
            <Undo2 className="size-3.5" aria-hidden /> {t('desktop.giveBack')}
          </Button>
        ) : (
          <Button
            variant="ghost"
            className={small}
            disabled={busy}
            onClick={() => send('takeover')}
          >
            <Hand className="size-3.5" aria-hidden /> {t('desktop.takeOver')}
          </Button>
        )}
        <Button
          variant="ghost"
          className={`${small} text-danger`}
          disabled={busy}
          onClick={() => stop.mutate(session.runId)}
        >
          <Square className="size-3.5" aria-hidden /> {t('desktop.stop')}
        </Button>
      </div>
      <label className="mt-3 flex items-center gap-2 text-xs text-muted">
        <input
          type="checkbox"
          checked={session.mode === 'step'}
          disabled={busy}
          onChange={(e) =>
            control.mutate({ action: 'mode', mode: e.target.checked ? 'step' : 'watch' })
          }
        />
        {t('desktop.askEachStep')}
      </label>
      {session.state === 'takeover' && (
        <p className="mt-2 text-xs text-ok">{t('desktop.takeoverHint')}</p>
      )}
      <FormError message={errorText(control.error ?? stop.error)} />
    </div>
  );
}
