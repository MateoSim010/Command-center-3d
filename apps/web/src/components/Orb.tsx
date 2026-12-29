import { useEffect, useRef, useState } from 'react';
import { useOrbMode, useReducedMotion } from '../orbPreference.js';
import { type OrbRenderer, startOrbRenderer, webglSupported } from './orbRenderer.js';

export type OrbState =
  'idle' | 'listening' | 'thinking' | 'speaking' | 'executing' | 'waiting' | 'completed' | 'error';

/** Work around the orb: an agent running, or something waiting for the owner. */
export type OrbSatellite = 'running' | 'waiting';

/** Below this size a small ring is drawn: the 3D detail would not show. */
const MIN_3D_SIZE = 48;
/** At most this many satellites are drawn; more work still shows as a full ring. */
const MAX_SATELLITES = 8;

function OrbCanvas({
  size,
  state,
  onFail,
}: {
  size: number;
  state: OrbState;
  /** A state setter, so it stays the same between renders. */
  onFail: (failed: boolean) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<OrbRenderer | null>(null);
  const initial = useRef(state);

  useEffect(() => {
    if (!ref.current) return;
    const r = startOrbRenderer(ref.current, initial.current, () => onFail(true));
    if (!r) {
      onFail(true);
      return;
    }
    renderer.current = r;
    return () => {
      r.destroy();
      renderer.current = null;
    };
  }, [onFail]);

  useEffect(() => renderer.current?.setState(state), [state]);

  return <canvas ref={ref} className="block" style={{ width: size, height: size }} />;
}

/** The dust ring (spatial/dustOrb.ts) as a small mark: specks would not read at this size. */
function RingMark({ size, state }: { size: number; state: OrbState }) {
  return (
    <svg className="orb-ring" data-state={state} width={size} height={size} viewBox="0 0 100 100">
      <g transform="rotate(-28 50 50)">
        <ellipse className="orb-ring-glow" cx="50" cy="50" rx="41" ry="22" />
        <ellipse className="orb-ring-dust" cx="50" cy="50" rx="41" ry="22" pathLength={100} />
      </g>
    </svg>
  );
}

function Satellites({ size, satellites }: { size: number; satellites: OrbSatellite[] }) {
  const shown = satellites.slice(0, MAX_SATELLITES);
  const orbit = size * 0.62;
  const box = orbit * 2 + 12;
  return (
    <svg
      className="orb-orbit pointer-events-none absolute"
      width={box}
      height={box}
      viewBox={`${-box / 2} ${-box / 2} ${box} ${box}`}
      style={{ left: size / 2 - box / 2, top: size / 2 - box / 2 }}
      data-testid="orb-satellites"
    >
      <circle r={orbit} fill="none" stroke="currentColor" strokeOpacity={0.12} />
      {shown.map((kind, i) => {
        const angle = (i / shown.length) * Math.PI * 2 - Math.PI / 2;
        return (
          <circle
            key={i}
            cx={Math.cos(angle) * orbit}
            cy={Math.sin(angle) * orbit}
            r={kind === 'waiting' ? 4 : 3}
            className={kind === 'waiting' ? 'fill-warn' : 'fill-accent'}
            data-satellite={kind}
          />
        );
      })}
    </svg>
  );
}

/**
 * The AI's identity (spec §5.5): a minimal animated 3D orb whose look follows what the AI is
 * doing. Falls back to a simple CSS orb when the owner prefers it on this device, when the
 * system asks for less motion, or without WebGL; at small sizes it is a ring of dust. Decorative: hidden from
 * assistive technology; pages say in words what is going on.
 */
export function Orb({
  size = 72,
  state = 'idle',
  satellites = [],
}: {
  size?: number;
  state?: OrbState;
  satellites?: OrbSatellite[];
}) {
  const mode = useOrbMode();
  const reduced = useReducedMotion();
  const [failed, setFailed] = useState(false);
  const webgl = mode === '3d' && !reduced && size >= MIN_3D_SIZE && !failed && webglSupported();
  return (
    <div
      className="relative shrink-0"
      style={{ width: size, height: size }}
      data-orb-state={state}
      data-renderer={webgl ? 'webgl' : 'css'}
      aria-hidden
    >
      {webgl ? (
        <OrbCanvas size={size} state={state} onFail={setFailed} />
      ) : size < MIN_3D_SIZE ? (
        <RingMark size={size} state={state} />
      ) : (
        <div className="orb" data-state={state} style={{ width: size, height: size }} />
      )}
      {satellites.length > 0 && <Satellites size={size} satellites={satellites} />}
    </div>
  );
}
