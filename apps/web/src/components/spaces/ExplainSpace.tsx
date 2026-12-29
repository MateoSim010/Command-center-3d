import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useT } from '../../i18n/index.js';
import { explanation, type ExplainWindow } from '../../spatial/spaces.js';
import { Markdown } from '../Markdown.js';

/** Typing in a field must never step through an explanation. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.closest('input, textarea, select, [role="dialog"], [role="textbox"]') !== null
  );
}

const glass =
  'rounded-2xl border bg-[rgb(8_8_10/0.86)] shadow-[0_30px_90px_rgb(0_0_0/0.7)] transition-[border-color,opacity] duration-300';

/** The columns stand around the owner: the outer ones are turned a little towards them. */
const TURN = { left: 'rotateY(9deg)', middle: 'none', right: 'rotateY(-9deg)' } as const;

function Column({ side, children }: { side: keyof typeof TURN; children: ReactNode }) {
  return (
    <div className="min-h-0 min-w-0" style={{ perspective: '1400px' }}>
      <div
        className="flex h-full min-h-0 flex-col justify-center gap-4"
        style={{ transform: TURN[side] }}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * An explanation in windows (M48, TDR 0071): each part of the reply floats in its own window,
 * around its picture (a 3D model, a diagram or a chart) when it has one. All are in view; the
 * chosen one is brighter and gets more room. Click, or step with the arrow keys.
 */
export function ExplainSpace({
  text,
  here,
  onChoose,
}: {
  text: string;
  here: boolean;
  onChoose?: ((option: string) => void) | undefined;
}) {
  const t = useT();
  const { windows, pictures, choices } = useMemo(() => explanation(text), [text]);
  const [active, setActive] = useState(0);
  const [picture, setPicture] = useState(0);
  const n = windows.length;

  // A window brings its own picture along; without one, the picture in view stays.
  const show = (i: number) => {
    setActive(i);
    const own = pictures.findIndex((p) => p.window === i);
    if (own >= 0 && pictures[picture]?.window !== i) setPicture(own);
  };
  const step = (by: number) => show(Math.min(n - 1, Math.max(0, active + by)));

  useEffect(() => {
    if (!here || n < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (isTyping(e.target)) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') step(1);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') step(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (n === 0 && pictures.length === 0) {
    return <p className="text-sm text-faint">{t('space.explainEmpty')}</p>;
  }

  const view = (w: ExplainWindow, i: number) => (
    <section
      key={i}
      aria-label={w.title ?? t('space.inShort')}
      aria-current={i === active ? 'step' : undefined}
      data-testid="explain-window"
      onPointerDown={() => show(i)}
      onFocus={() => i !== active && show(i)}
      className={`flex min-h-16 flex-col ${glass} ${
        i === active ? 'border-white/45' : 'border-white/12 opacity-75 hover:opacity-100'
      }`}
      // As tall as its text; when a column is full, the chosen window gives up the least.
      style={{ flex: `0 ${i === active ? 0.25 : 1} auto` }}
    >
      <h3 className="px-5 pt-4 pb-1 text-sm font-semibold tracking-tight">
        {w.title ?? t('space.inShort')}
      </h3>
      {/* Focusable, so the keyboard can scroll a long window. */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 text-sm leading-relaxed"
        tabIndex={0}
        role="group"
        aria-label={w.title ?? t('space.inShort')}
      >
        <Markdown text={w.text} />
      </div>
    </section>
  );

  // Around the picture: the first half on the left, the rest on the right. Without a picture:
  // up to three columns, read from left to right.
  const count = pictures.length > 0 ? Math.min(2, n) : Math.min(3, n);
  const size = Math.ceil(n / Math.max(1, count));
  const columns = Array.from({ length: count }, (_, c) =>
    windows.map(view).slice(c * size, (c + 1) * size),
  ).filter((c) => c.length > 0);
  const shown = pictures[picture];
  const template = shown
    ? ['minmax(0,1fr)', 'minmax(0,1.7fr)', 'minmax(0,1fr)'].slice(
        columns.length === 0 ? 1 : 0,
        columns.length === 2 ? 3 : 2,
      )
    : columns.map(() => 'minmax(0,1fr)');

  return (
    <div className="flex h-full min-h-0 flex-col gap-4" data-testid="space-windows">
      <div
        className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-5"
        style={{ gridTemplateColumns: template.join(' ') }}
      >
        {shown ? (
          <>
            {columns[0] && <Column side="left">{columns[0]}</Column>}
            <Column side="middle">
              <section
                aria-label={shown.title ?? t('space.picture')}
                className={`flex min-h-0 flex-1 flex-col p-3 border-white/20 ${glass}`}
                data-testid="explain-picture"
              >
                {pictures.length > 1 && (
                  <div className="flex flex-wrap gap-1 pb-1">
                    {pictures.map((p, i) => (
                      <button
                        key={i}
                        type="button"
                        aria-pressed={i === picture}
                        onClick={() => setPicture(i)}
                        className={`min-h-9 max-w-full truncate rounded-full px-3 text-xs ${
                          i === picture ? 'bg-white/12 text-fg' : 'text-muted hover:text-fg'
                        }`}
                      >
                        {p.title ?? `${t('space.picture')} ${i + 1}`}
                      </button>
                    ))}
                  </div>
                )}
                <div className="space-picture min-h-0 flex-1 overflow-auto">
                  <Markdown key={picture} text={shown.text} />
                </div>
              </section>
            </Column>
            {columns[1] && <Column side="right">{columns[1]}</Column>}
          </>
        ) : (
          columns.map((c, i) => (
            <Column
              key={i}
              side={
                columns.length === 1
                  ? 'middle'
                  : i === 0
                    ? 'left'
                    : i === columns.length - 1
                      ? 'right'
                      : 'middle'
              }
            >
              {c}
            </Column>
          ))
        )}
      </div>
      {(choices || n > 1) && (
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-6 gap-y-2">
          {choices && (
            <div
              className={`max-h-40 overflow-y-auto border-white/20 px-5 py-1 ${glass}`}
              data-testid="explain-choices"
            >
              <Markdown text={choices} onChoose={onChoose} />
            </div>
          )}
          {n > 1 && (
            <div className="flex items-center gap-2 text-sm text-muted">
              <button
                type="button"
                onClick={() => step(-1)}
                disabled={active === 0}
                aria-label={t('space.previous')}
                className="flex size-11 items-center justify-center rounded-full hover:text-fg disabled:opacity-30"
              >
                <ChevronLeft className="size-4" aria-hidden />
              </button>
              <p className="text-xs" aria-live="polite" data-testid="space-step">
                {t('space.window', { n: active + 1, total: n })}
              </p>
              <button
                type="button"
                onClick={() => step(1)}
                disabled={active === n - 1}
                aria-label={t('space.next')}
                className="flex size-11 items-center justify-center rounded-full hover:text-fg disabled:opacity-30"
              >
                <ChevronRight className="size-4" aria-hidden />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
