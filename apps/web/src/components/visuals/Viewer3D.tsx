import { Pause, Play, RotateCcw } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type MessageKey, useT } from '../../i18n/index.js';
import type { LabelSpot, ModelInfo, Viewer } from './engine.js';
import { describeScene, type ModelKind, type SceneSpec } from './scene.js';

/**
 * A 3D view (M44): drag to turn, scroll or pinch to zoom, arrow keys when focused. The engine
 * (three.js) loads only when a view is shown. Without WebGL the parts are listed in words.
 */

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

type Content =
  | { kind: 'scene'; spec: SceneSpec }
  | { kind: 'model'; load: () => Promise<ArrayBuffer>; model: ModelKind; name: string };

const MODEL_ERRORS: Record<string, MessageKey> = {
  external: 'viewer.error.external',
  unsupported: 'viewer.error.unsupported',
  empty: 'viewer.error.empty',
  unreadable: 'viewer.error.unreadable',
};

export function Viewer3D({
  content,
  label,
  footer,
  onInfo,
}: {
  content: Content;
  label: string;
  footer?: ReactNode;
  onInfo?: (info: ModelInfo) => void;
}) {
  const t = useT();
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labelBox = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'no-webgl' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [turning, setTurning] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let observer: ResizeObserver | undefined;
    void (async () => {
      const engine = await import('./engine.js');
      if (cancelled) return;
      if (!engine.hasWebGL() || !canvas.current) {
        setState('no-webgl');
        return;
      }
      const v = engine.createViewer(canvas.current, {
        onFrame: (spots: LabelSpot[]) => {
          const box = labelBox.current;
          if (!box) return;
          // Labels are set as text, positioned over the canvas.
          while (box.children.length > spots.length) box.lastChild?.remove();
          spots.forEach((s, i) => {
            let el = box.children[i] as HTMLSpanElement | undefined;
            if (!el) {
              el = document.createElement('span');
              el.className =
                'pointer-events-none absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded bg-surface/85 px-1.5 py-0.5 text-[11px] text-fg';
              box.appendChild(el);
            }
            if (el.textContent !== s.text) el.textContent = s.text;
            el.style.left = `${s.x}px`;
            el.style.top = `${s.y - 4}px`;
            el.style.display = s.visible ? '' : 'none';
          });
        },
      });
      viewer.current = v;
      const fit = () => {
        const el = frame.current;
        if (el) v.resize(el.clientWidth, el.clientHeight);
      };
      fit();
      if (typeof ResizeObserver !== 'undefined' && frame.current) {
        observer = new ResizeObserver(fit);
        observer.observe(frame.current);
      }
      try {
        if (content.kind === 'scene') v.showScene(content.spec);
        else {
          const bytes = await content.load();
          if (cancelled) return;
          onInfo?.(await v.showModel(bytes, content.model));
        }
        if (!cancelled) setState('ready');
      } catch (err) {
        if (cancelled) return;
        const code = (err as { code?: string }).code;
        setError(
          code && MODEL_ERRORS[code]
            ? t(MODEL_ERRORS[code])
            : err instanceof Error && err.message
              ? err.message
              : t('viewer.error.unreadable'),
        );
        setState('error');
      }
    })();
    return () => {
      cancelled = true;
      observer?.disconnect();
      viewer.current?.dispose();
      viewer.current = null;
    };
    // The content is fixed for a view's life; a new one gets a new key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const parts = content.kind === 'scene' ? describeScene(content.spec) : [];

  return (
    <figure
      className="my-2 overflow-hidden rounded-lg border border-line bg-bg"
      data-testid="viewer-3d"
      data-state={state}
    >
      <div ref={frame} className="relative aspect-[4/3] max-h-[60vh] w-full touch-none select-none">
        <canvas
          ref={canvas}
          tabIndex={0}
          role="img"
          aria-label={`${label}. ${t('viewer.howTo')}${parts.length ? ` ${parts.join('; ')}` : ''}`}
          className="block size-full outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
        />
        <div
          ref={labelBox}
          className="pointer-events-none absolute inset-0 overflow-hidden"
          aria-hidden
        />
        {state === 'loading' && (
          <p className="absolute inset-0 flex items-center justify-center text-xs text-faint">
            {t('viewer.loading')}
          </p>
        )}
        {state === 'no-webgl' && (
          <div className="absolute inset-0 overflow-auto p-3 text-xs text-muted">
            <p>{t('viewer.noWebgl')}</p>
            {parts.length > 0 && (
              <ul className="mt-2 list-disc pl-4">
                {parts.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {state === 'error' && (
          <p
            role="alert"
            className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-danger"
          >
            {error}
          </p>
        )}
      </div>
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-1.5 text-xs text-faint">
        <span className="min-w-0 truncate">{label}</span>
        <span className="flex items-center gap-3">
          {footer}
          {state === 'ready' && (
            <>
              {!reducedMotion() && (
                <button
                  type="button"
                  className="flex items-center gap-1 hover:text-muted"
                  aria-pressed={turning}
                  onClick={() => {
                    viewer.current?.setTurning(!turning);
                    setTurning(!turning);
                  }}
                >
                  {turning ? (
                    <Pause className="size-3.5" aria-hidden />
                  ) : (
                    <Play className="size-3.5" aria-hidden />
                  )}
                  {t(turning ? 'viewer.stop' : 'viewer.turn')}
                </button>
              )}
              <button
                type="button"
                className="flex items-center gap-1 hover:text-muted"
                onClick={() => viewer.current?.resetView()}
              >
                <RotateCcw className="size-3.5" aria-hidden />
                {t('viewer.reset')}
              </button>
            </>
          )}
        </span>
      </figcaption>
    </figure>
  );
}
