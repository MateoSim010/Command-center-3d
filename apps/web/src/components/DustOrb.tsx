import { useEffect, useRef } from 'react';
import { useOrbMode, useReducedMotion } from '../orbPreference.js';
import { type DustOrbRenderer, MAX_SATELLITES, startDustOrb } from '../spatial/dustOrb.js';
import type { OrbState } from './Orb.js';

/**
 * The dust orb of the spatial Command Center (Phase 8 · M47). Moves unless the system asks
 * for less motion or the owner chose the simple orb on this device; then it is drawn still.
 * Decorative: hidden from assistive technology, as the page says in words what goes on.
 */
export function DustOrb({
  size,
  state,
  running,
  waiting,
}: {
  size: number;
  state: OrbState;
  running: number;
  waiting: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<DustOrbRenderer | null>(null);
  const mode = useOrbMode();
  const reduced = useReducedMotion();
  const still = mode === 'simple' || reduced;
  // The first values, for the renderer's start; later changes go through the effects below.
  const initial = useRef({ state, still });

  useEffect(() => {
    if (!ref.current) return;
    const r = startDustOrb(ref.current, { size, ...initial.current });
    renderer.current = r;
    return () => {
      r?.destroy();
      renderer.current = null;
    };
  }, [size]);

  useEffect(() => renderer.current?.setState(state), [state, size]);
  useEffect(() => renderer.current?.setStill(still), [still, size]);
  useEffect(() => renderer.current?.setSatellites(running, waiting), [running, waiting, size]);

  // The ring leans towards the pointer when it is near, without catching any clicks.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onMove = (e: PointerEvent) => {
      const box = el.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width - 0.5;
      const y = (e.clientY - box.top) / box.height - 0.5;
      const near = Math.abs(x) < 1 && Math.abs(y) < 1;
      renderer.current?.setPointer(
        near ? Math.max(-0.5, Math.min(0.5, x)) : 0,
        near ? Math.max(-0.5, Math.min(0.5, y)) : 0,
      );
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  const shown = Math.min(MAX_SATELLITES, running + waiting);
  return (
    <div
      className="pointer-events-none relative shrink-0"
      style={{ width: size, height: size }}
      data-orb-state={state}
      data-renderer={still ? 'still' : 'dust'}
      aria-hidden
    >
      <canvas ref={ref} className="block" style={{ width: size, height: size }} />
      {/* What the satellites stand for, for tests and tools; drawn on the canvas. */}
      <span hidden data-testid="orb-satellites">
        {Array.from({ length: shown }, (_, i) => (
          <span key={i} data-satellite={i < Math.min(running, shown) ? 'running' : 'waiting'} />
        ))}
      </span>
    </div>
  );
}
