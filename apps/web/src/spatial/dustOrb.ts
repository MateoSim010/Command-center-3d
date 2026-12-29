import type { OrbState } from '../components/Orb.js';

/**
 * The dust orb (Phase 8 · M47): a tilted ring of a few thousand specks, white and in the
 * state's colour, drawn on a 2D canvas. Each state has its own movement: a slow flow at rest,
 * ripples while listening, three bright arcs while thinking, a wave while speaking, a comet
 * while agents work, a burst when something finishes and a tremble on an error. Work around
 * the AI shows as satellites with a trail: the state's colour for a running agent, amber for
 * something waiting for the owner. Drawn still with reduced motion or the simple orb.
 */

type Rgb = [number, number, number];

interface Look {
  a: Rgb;
  flow: number;
  spread: number;
  wave: number;
  ripple: number;
  arcs: number;
  comet: number;
  jitter: number;
  env: number;
  glow: number;
  shrink: number;
}

const BASE: Omit<Look, 'a'> = {
  flow: 0.06,
  spread: 0.16,
  wave: 0,
  ripple: 0,
  arcs: 0,
  comet: 0,
  jitter: 0,
  env: 0.15,
  glow: 0.5,
  shrink: 0,
};
const look = (o: Partial<Look> & { a: Rgb }): Look => ({ ...BASE, ...o });

export const LOOKS: Record<OrbState, Look> = {
  idle: look({ a: [94, 200, 255] }),
  listening: look({ a: [127, 224, 255], flow: 0.1, spread: 0.2, ripple: 1, env: 0.75, glow: 0.75 }),
  thinking: look({ a: [183, 156, 255], flow: 0.45, spread: 0.18, arcs: 1, env: 0.3, glow: 0.65 }),
  speaking: look({ a: [159, 176, 255], flow: 0.14, spread: 0.2, wave: 1, env: 1, glow: 0.9 }),
  executing: look({
    a: [255, 194, 102],
    flow: 0.3,
    spread: 0.1,
    comet: 1,
    env: 0.3,
    glow: 0.65,
    shrink: 0.06,
  }),
  // Something waits for the owner: the dust rests and slow rings go out, in warm yellow.
  waiting: look({
    a: [255, 224, 102],
    flow: 0.05,
    spread: 0.18,
    ripple: 0.6,
    env: 0.5,
    glow: 0.85,
  }),
  completed: look({ a: [110, 231, 168], flow: 0.08, spread: 0.15, env: 0.2, glow: 0.75 }),
  error: look({
    a: [255, 138, 128],
    flow: 0.02,
    spread: 0.26,
    jitter: 1,
    env: 0.2,
    glow: 0.45,
    shrink: 0.08,
  }),
};

type NumericKey = Exclude<keyof Look, 'a'>;
const NUMERIC = Object.keys(BASE) as NumericKey[];

const WAITING: Rgb = [255, 181, 71];
/** At most this many satellites are drawn. */
export const MAX_SATELLITES = 8;
const MAX_DPR = 2;
const TAU = Math.PI * 2;

/** Specks for an orb of this size: enough to read as dust, few enough to stay light. */
export function speckCount(size: number): number {
  return Math.round(Math.min(6000, Math.max(1600, size * 13)));
}

interface Speck {
  th: number;
  gr: number;
  gh: number;
  sp: number;
  s: number;
  u: number;
  tw: number;
  white: boolean;
}

function gauss(rnd: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
}

export interface DustOrbRenderer {
  setState(state: OrbState): void;
  setSatellites(running: number, waiting: number): void;
  setStill(still: boolean): void;
  /** Pointer over the orb, from -0.5 to 0.5 across it: the ring leans towards it. */
  setPointer(x: number, y: number): void;
  destroy(): void;
}

export function startDustOrb(
  canvas: HTMLCanvasElement,
  init: { size: number; state: OrbState; still: boolean },
): DustOrbRenderer | null {
  const found = canvas.getContext('2d');
  if (!found) return null;
  const ctx: CanvasRenderingContext2D = found;

  const specks: Speck[] = Array.from({ length: speckCount(init.size) }, () => ({
    th: Math.random() * TAU,
    gr: gauss(Math.random),
    gh: gauss(Math.random),
    sp: 0.6 + Math.random() * 0.8,
    s: Math.random(),
    u: Math.random(),
    tw: Math.random() * 6.28,
    white: Math.random() < 0.55,
  }));
  // White first, then coloured: one fill colour change per frame.
  specks.sort((p, q) => (p.white === q.white ? 0 : p.white ? -1 : 1));

  let state = init.state;
  let still = init.still;
  let P: Look = { ...LOOKS[state], a: [...LOOKS[state].a] };
  let running = 0;
  let waiting = 0;
  let burst = 0;
  let t = 0;
  let tx = 0;
  let ty = 0;
  let ptx = 0;
  let pty = 0;
  let last: number | null = null;
  let raf = 0;
  let drawnStill = false;
  let destroyed = false;

  const frame = (now: number) => {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const W = Math.round(init.size * dpr);
    if (canvas.width !== W) {
      canvas.width = W;
      canvas.height = W;
      drawnStill = false;
    }
    const target = LOOKS[state];
    if (still) {
      if (drawnStill) return;
      P = { ...target, a: [...target.a] };
      burst = 0;
      last = null;
      draw(W, 2, true);
      drawnStill = true;
      return;
    }
    drawnStill = false;
    const dt = last === null ? 0.016 : Math.min(0.05, (now - last) / 1000);
    last = now;
    t += dt;
    const k = 1 - Math.exp(-dt * 2.6);
    const next: Look = { ...P, a: P.a.map((c, i) => c + (target.a[i]! - c) * k) as Rgb };
    for (const key of NUMERIC) next[key] = P[key] + (target[key] - P[key]) * k;
    P = next;
    burst *= Math.exp(-dt * 1.6);
    ptx += (tx - ptx) * k;
    pty += (ty - pty) * k;
    draw(W, t, false);
  };

  function draw(W: number, t: number, isStill: boolean) {
    const c = W / 2;
    const A = P.a.map(Math.round) as Rgb;
    const col = (q: Rgb, al: number) => `rgba(${q[0]},${q[1]},${q[2]},${al})`;
    const env = isStill
      ? P.env * 0.5
      : P.env *
        Math.max(
          0,
          0.5 + 0.35 * Math.sin(t * 7.3) * Math.sin(t * 2.1 + 1) + 0.2 * Math.sin(t * 15.7 + 0.5),
        );
    const R = W * 0.3 * (1 + 0.02 * Math.sin(t * 0.8) - P.shrink + env * 0.04);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, W);
    const g = ctx.createRadialGradient(c, c, R * 0.55, c, c, R * 1.5);
    g.addColorStop(0, col(A, 0));
    g.addColorStop(0.45, col(A, 0.1 * P.glow));
    g.addColorStop(1, col(A, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, W);
    ctx.globalCompositeOperation = 'lighter';

    const tiltX = 0.42 + pty;
    const rotZ = -0.5 + ptx * 0.6;
    const cx = Math.cos(tiltX);
    const sx = Math.sin(tiltX);
    const cz = Math.cos(rotZ);
    const sz = Math.sin(rotZ);
    const dot = Math.max(1, W / 520);
    const head = (t * 2.2) % TAU;
    const light = [220 + A[0] * 0.14, 222 + A[1] * 0.13, 226 + A[2] * 0.11].map((v) =>
      Math.min(255, Math.round(v)),
    ) as Rgb;
    let white: boolean | null = null;
    for (const p of specks) {
      if (p.white !== white) {
        white = p.white;
        ctx.fillStyle = white ? col(light, 1) : col(A, 1);
      }
      const th = p.th + t * P.flow * p.sp;
      const thick = 0.55 + 0.4 * Math.sin(th + 0.9) + 0.18 * Math.sin(th * 4 + t * 0.35);
      let disp =
        P.wave * env * 0.13 * Math.sin(th * 6 - t * 4.5) +
        P.ripple * env * 0.09 * Math.sin(th * 3 + t * 5.5);
      disp += burst * 0.9 * (0.3 + p.u);
      let gr = p.gr;
      let gh = p.gh;
      if (P.jitter > 0.02 && !isStill) {
        gr += (Math.random() - 0.5) * 1.6 * P.jitter;
        gh += (Math.random() - 0.5) * 1.6 * P.jitter;
      }
      const spread = P.spread * Math.max(0.15, thick) * (1 + P.wave * env * 0.6 * p.u);
      const r = R * (1 + gr * spread + disp);
      const hh = R * gh * spread * 0.55;
      const x0 = Math.cos(th) * r;
      const z0 = Math.sin(th) * r;
      const y1 = hh * cx - z0 * sx;
      const z1 = hh * sx + z0 * cx;
      const X = x0 * cz - y1 * sz;
      const Y = x0 * sz + y1 * cz;
      const per = 1 / (1 - z1 / (R * 4));
      const depth = Math.max(0, Math.min(1, 0.5 + z1 / (R * 2.2)));
      let al =
        (0.18 + 0.55 * depth) * (0.55 + 0.45 * Math.sin(t * 2 + p.tw)) * Math.min(1, 0.35 + thick);
      if (P.arcs > 0.02) {
        const m = Math.max(0, Math.cos(3 * th - t * 2.8));
        al *= 1 - P.arcs + P.arcs * (0.12 + 1.4 * m * m);
      }
      if (P.comet > 0.02) {
        let d = th - head;
        d = ((d % TAU) + TAU) % TAU;
        d = d > Math.PI ? d - TAU : d;
        const tail = d <= 0 ? Math.exp(d * 2.2) : Math.exp(-d * 18);
        al *= 1 - P.comet * 0.55 + P.comet * 1.8 * tail;
      }
      al *= 1 - burst * 0.35;
      if (al < 0.02) continue;
      ctx.globalAlpha = Math.min(1, al);
      const s = dot * (0.5 + p.s * 1.1) * (0.8 + depth * 0.5);
      ctx.fillRect(c + X * per - s / 2, c + Y * per - s / 2, s, s);
    }

    const run = Math.min(running, MAX_SATELLITES);
    const n = Math.min(MAX_SATELLITES, run + waiting);
    for (let i = 0; i < n; i++) {
      const q = i >= run ? WAITING : A;
      ctx.fillStyle = col(q, 1);
      for (let j = 0; j < 14; j++) {
        const a = (i / n) * TAU + (isStill ? 0 : t) * 0.35 - j * 0.035;
        const rr = R * 1.48;
        const x0 = Math.cos(a) * rr;
        const z0 = Math.sin(a) * rr;
        const y1 = -z0 * sx;
        const z1 = z0 * cx;
        const X = x0 * cz - y1 * sz;
        const Y = x0 * sz + y1 * cz;
        const depth = 0.5 + z1 / (rr * 2);
        const size = (j === 0 ? 3.2 : 1.6) * dot * (0.8 + depth * 0.6);
        ctx.globalAlpha = (j === 0 ? 1 : 0.5 * (1 - j / 14)) * (0.55 + 0.45 * depth);
        ctx.beginPath();
        ctx.arc(c + X, c + Y, size, 0, TAU);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  raf = requestAnimationFrame(frame);

  return {
    setState(next) {
      if (next === state) return;
      if (next === 'completed') burst = 1;
      state = next;
      drawnStill = false;
    },
    setSatellites(r, w) {
      running = r;
      waiting = w;
      drawnStill = false;
    },
    setStill(s) {
      still = s;
      drawnStill = false;
    },
    setPointer(x, y) {
      tx = x * 0.8;
      ty = y * 0.6;
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
    },
  };
}
