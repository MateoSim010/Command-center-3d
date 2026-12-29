import type { OrbState } from '../components/Orb.js';
import { DEPTH, easeInOut, moveMs, POSES, toEye, type Vec3, type View } from './camera.js';

/**
 * The world around the spatial Command Center (Phase 8 · M47), drawn on a 2D canvas: a dark
 * sky, calm water that reflects the horizon and the orb's light, low mist and dust in the air.
 * Black and white, with only the orb's state colour as light. With reduced motion it is drawn
 * still, once per change. Decorative: nothing here carries information.
 */

/** The orb's colour per state, as in the orb itself. */
export const STATE_RGB: Record<OrbState, Vec3> = {
  idle: [94, 200, 255],
  listening: [127, 224, 255],
  thinking: [183, 156, 255],
  speaking: [159, 176, 255],
  executing: [255, 194, 102],
  waiting: [255, 224, 102],
  completed: [110, 231, 168],
  error: [255, 138, 128],
};

/** The water's level, below the eye. */
const WATER = 430;
/** Closer than this, a point is behind the lens. */
const NEAR = -80;
/** The most canvas pixels per CSS pixel: more costs power and shows no difference here. */
const MAX_DPR = 1.5;

/** Four slow waves: direction, wave number, height, speed and phase. */
const WAVES: readonly (readonly [number, number, number, number, number, number])[] = [
  [0.8, 0.6, (2 * Math.PI) / 1300, 16, 0.55, 0],
  [-0.5, 0.87, (2 * Math.PI) / 900, 10, 0.75, 1.7],
  [0.2, -0.98, (2 * Math.PI) / 650, 6, 0.95, 3.1],
  [0.95, -0.31, (2 * Math.PI) / 420, 3.5, 1.3, 4.2],
];

interface Mote {
  x: number;
  y: number;
  z: number;
  ph: number;
}
interface Mist {
  x: number;
  z: number;
  r: number;
  ph: number;
}

export interface WorldRenderer {
  setView(view: View): void;
  setState(state: OrbState): void;
  /** Where the orb's centre is on the centre plane, in CSS px from the plane's middle. */
  setOrbOffset(y: number): void;
  destroy(): void;
}

/** Same random field on every visit, so the world feels like one place. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function startWorld(
  canvas: HTMLCanvasElement,
  init: { view: View; state: OrbState; reducedMotion: () => boolean },
): WorldRenderer | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const rnd = seeded(47);
  const motes: Mote[] = Array.from({ length: 900 }, () => ({
    x: (rnd() * 2 - 1) * 3200,
    y: -1600 + rnd() * 2000,
    z: -300 - rnd() * 6500,
    ph: rnd() * 6.28,
  }));
  const mist: Mist[] = Array.from({ length: 7 }, () => ({
    x: (rnd() * 2 - 1) * 2600,
    z: -1100 - rnd() * 4200,
    r: 1300 + rnd() * 1200,
    ph: rnd() * 6.28,
  }));

  let state = init.state;
  let col: Vec3 = [...STATE_RGB[state]];
  let ripple = 0;
  let orbY = -120;
  let t = 0;
  // The turn in progress: from one pose to another, started at `turnStart`.
  let from = { ...POSES[init.view] };
  let to = { ...POSES[init.view] };
  let turnStart = 0;
  let turnMs = 0;
  let current = init.view;
  let pose = { ...to };
  let last: number | null = null;
  let raf = 0;
  let dirty = true;
  let destroyed = false;

  const frame = (now: number) => {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    const reduce = init.reducedMotion();
    const dt = last === null ? 0.016 : Math.min(0.05, (now - last) / 1000);
    last = now;

    const turning = pose.yaw !== to.yaw || pose.pitch !== to.pitch || pose.fly !== to.fly;
    if (reduce || !turnStart) pose = { ...to };
    else {
      const k = easeInOut((now - turnStart) / turnMs);
      pose = {
        yaw: from.yaw + (to.yaw - from.yaw) * k,
        pitch: from.pitch + (to.pitch - from.pitch) * k,
        fly: from.fly + (to.fly - from.fly) * k,
      };
      if (k >= 1) pose = { ...to };
    }
    if (reduce && !dirty && !turning) return;
    dirty = false;

    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const target = STATE_RGB[state];
    const kc = reduce ? 1 : 1 - Math.exp(-dt * 2.5);
    col = col.map((c, i) => c + (target[i]! - c) * kc) as Vec3;
    const talking = state === 'speaking' || state === 'listening' ? 1 : 0;
    ripple += (talking - ripple) * kc;
    if (!reduce) t += dt;
    draw(ctx, w, h, dpr, reduce);
  };

  function draw(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number, reduce: boolean) {
    const C = col.map(Math.round) as Vec3;
    const rgba = (a: number) => `rgba(${C[0]},${C[1]},${C[2]},${a})`;
    const F = DEPTH * dpr;
    const ox = w / 2;
    const oy = h / 2;
    const fly = pose.fly;
    const eye = (x: number, y: number, z: number) => toEye([x, y, z], pose.yaw, pose.pitch, fly);
    const scr = (q: Vec3): [number, number] => [ox + (q[0] / -q[2]) * F, oy + (q[1] / -q[2]) * F];
    const ORB: Vec3 = [0, orbY, -DEPTH];

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    // Sky: lighter towards the horizon.
    const hz = scr(eye(0, WATER, -60000))[1];
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    let g = ctx.createLinearGradient(0, hz - h * 0.6, 0, hz);
    g.addColorStop(0, '#000000');
    g.addColorStop(1, '#0B0B0E');
    ctx.fillStyle = g;
    ctx.fillRect(0, Math.min(hz, h) - h * 0.6, w, h * 0.6);

    // Water: dark, lighter where it meets the horizon.
    if (hz < h) {
      g = ctx.createLinearGradient(0, hz, 0, h);
      g.addColorStop(0, '#0A0B0E');
      g.addColorStop(0.3, '#030304');
      g.addColorStop(1, '#000000');
      ctx.fillStyle = g;
      ctx.fillRect(0, Math.max(0, hz), w, h - Math.max(0, hz));
    }

    // Calm waves, and rings under the orb while the AI talks or listens.
    const beat = 0.55 + 0.45 * Math.sin(t * 6.3) * Math.sin(t * 1.9);
    const height = (x: number, z: number): Vec3 => {
      let hh = 0;
      let fx = 0;
      let fz = 0;
      for (const q of WAVES) {
        const ph = q[2] * (q[0] * x + q[1] * z) + q[4] * t + q[5];
        const cs = Math.cos(ph);
        hh += q[3] * Math.sin(ph);
        fx += q[3] * q[2] * q[0] * cs;
        fz += q[3] * q[2] * q[1] * cs;
      }
      if (ripple > 0.01) {
        const dx = x - ORB[0];
        const dz = z - ORB[2];
        const r = Math.hypot(dx, dz) + 1;
        const kr = (2 * Math.PI) / 260;
        const amp = ripple * beat * 7 * Math.exp(-r / 1600);
        const ph = kr * r - t * 3.2;
        hh += amp * Math.sin(ph);
        const dr = amp * kr * Math.cos(ph);
        fx += (dr * dx) / r;
        fz += (dr * dz) / r;
      }
      return [hh, fx, fz];
    };

    const glints: number[] = [];
    ctx.fillStyle = 'rgb(190,197,212)';
    const ROWS = 64;
    const MAXN = 240;
    for (let i = ROWS - 1; i >= 0; i--) {
      const dist = 140 * Math.pow(72, i / (ROWS - 1));
      // The water lies in the world; its rows start where the owner stands.
      const z = -dist - fly;
      const half = dist * 1.7 + 1400;
      const nx = Math.min(MAXN, Math.ceil((2 * half) / ((dist * 7 * dpr) / F)));
      const step = (2 * half) / nx;
      const fog = Math.max(0, 1 - dist / 10500);
      const thick = Math.max(1, dpr * (0.6 + 1.2 * Math.min(1, 900 / dist)));
      for (let j = 0; j <= nx; j++) {
        const x = -half + j * step + (i % 2) * step * 0.5;
        const H = height(x, z);
        const y = WATER + H[0];
        const q = eye(x, y, z);
        if (q[2] > NEAR) continue;
        const p = scr(q);
        if (p[0] < -10 || p[0] > w + 10 || p[1] < -10 || p[1] > h + 10) continue;
        // Surface normal and the direction to the eye.
        let nX = H[1];
        let nY = -1;
        let nZ = H[2];
        const nl = Math.hypot(nX, nY, nZ);
        nX /= nl;
        nY /= nl;
        nZ /= nl;
        let vX = -x;
        let vY = -y;
        let vZ = -fly - z;
        const vl = Math.hypot(vX, vY, vZ);
        vX /= vl;
        vY /= vl;
        vZ /= vl;
        const nv = nX * vX + nY * vY + nZ * vZ;
        const ry = 2 * nv * nY - vY;
        // More reflection at a low angle (Fresnel), of the bright band at the horizon.
        const fres = 0.02 + 0.98 * Math.pow(1 - Math.max(0, nv), 5);
        const sky = Math.exp(-Math.pow((ry + 0.03) / 0.09, 2)) * 0.8 + 0.2 * Math.max(0, -ry);
        const len = Math.max(1, (step / -q[2]) * F * 0.95);
        const al = fres * sky * 0.55 * fog;
        if (al > 0.008) {
          ctx.globalAlpha = Math.min(1, al);
          ctx.fillRect(p[0] - len / 2, p[1], len, thick);
        }
        // The orb's light glints where a wave faces between the orb and the eye.
        let lX = ORB[0] - x;
        let lY = ORB[1] - y;
        let lZ = ORB[2] - z;
        const ll = Math.hypot(lX, lY, lZ);
        lX /= ll;
        lY /= ll;
        lZ /= ll;
        const hX = lX + vX;
        const hY = lY + vY;
        const hZ = lZ + vZ;
        const nh = (nX * hX + nY * hY + nZ * hZ) / Math.hypot(hX, hY, hZ);
        if (nh > 0.982) {
          const sp = Math.pow((nh - 0.982) / 0.018, 3) * fog;
          if (sp > 0.02) glints.push(p[0], p[1], len, sp, thick);
        }
      }
    }
    ctx.globalAlpha = 1;

    // Haze where the water meets the horizon.
    if (hz < h) {
      g = ctx.createLinearGradient(0, hz - 2, 0, hz + h * 0.32);
      g.addColorStop(0, 'rgba(11,11,14,1)');
      g.addColorStop(1, 'rgba(5,5,6,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, hz - 2, w, h * 0.32 + 2);
      g = ctx.createLinearGradient(0, hz - h * 0.03, 0, hz + h * 0.03);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.05)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, hz - h * 0.03, w, h * 0.06);
    }

    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = `rgb(${C.map((v) => Math.round(v * 0.55 + 115)).join(',')})`;
    for (let i = 0; i < glints.length; i += 5) {
      ctx.globalAlpha = Math.min(1, glints[i + 3]!);
      const L = glints[i + 2]! * 1.5;
      const th = glints[i + 4]!;
      ctx.fillRect(glints[i]! - L / 2, glints[i + 1]! - th * 0.5, L, th * 1.6);
    }
    ctx.globalAlpha = 1;

    const oc = eye(...ORB);
    if (oc[2] < NEAR) {
      const os = scr(oc);
      const od = -oc[2];
      // The light the orb spreads through the air.
      g = ctx.createRadialGradient(os[0], os[1], 0, os[0], os[1], (2600 / od) * F * 0.5);
      g.addColorStop(0, rgba(0.09));
      g.addColorStop(0.4, rgba(0.035));
      g.addColorStop(1, rgba(0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      // A soft glow on the water beneath it.
      const fc = eye(ORB[0], WATER, ORB[2]);
      if (fc[2] < NEAR) {
        const fs = scr(fc);
        const rr = (1500 / -fc[2]) * F * (1 + 0.06 * Math.sin(t * 1.3));
        ctx.save();
        ctx.translate(fs[0], fs[1]);
        ctx.scale(1, 0.2);
        g = ctx.createRadialGradient(0, 0, 0, 0, 0, rr);
        g.addColorStop(0, rgba(0.1));
        g.addColorStop(0.35, rgba(0.035));
        g.addColorStop(1, rgba(0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, rr, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Low mist over the water, lit near the orb.
    for (const f of mist) {
      const x = f.x + Math.sin(t * 0.05 + f.ph) * 600;
      const q = eye(x, WATER - 60, f.z);
      if (q[2] > NEAR) continue;
      const p = scr(q);
      const r = (f.r / -q[2]) * F;
      const lit = Math.exp(-Math.hypot(x - ORB[0], f.z - ORB[2]) / 2200);
      const mix = (i: number, base: number) => Math.round(base + (C[i]! - base) * lit);
      ctx.save();
      ctx.translate(p[0], p[1]);
      ctx.scale(1, 0.18);
      g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
      g.addColorStop(0, `rgba(${mix(0, 200)},${mix(1, 200)},${mix(2, 205)},${0.03 + 0.05 * lit})`);
      g.addColorStop(1, 'rgba(200,200,205,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Dust in the air: lit by the orb, soft when close to the lens.
    for (const m of motes) {
      const y = m.y + Math.sin(t * 0.3 + m.ph) * 40;
      const x = m.x + Math.cos(t * 0.2 + m.ph) * 30;
      const q = eye(x, y, m.z);
      if (q[2] > -40) continue;
      const p = scr(q);
      const d = -q[2];
      if (p[0] < -40 || p[0] > w + 40 || p[1] < -40 || p[1] > h + 40) continue;
      const lit = Math.exp(-Math.hypot(x - ORB[0], y - ORB[1], m.z - ORB[2]) / 1300);
      const tw = reduce ? 0.8 : 0.6 + 0.4 * Math.sin(t * 1.7 + m.ph * 3);
      const mix = (i: number) => Math.round(230 + (C[i]! - 230) * lit);
      const base = `rgba(${mix(0)},${mix(1)},${mix(2)},`;
      if (d < 650) {
        const r = (1 - d / 650) * 16 * dpr + 3 * dpr;
        g = ctx.createRadialGradient(p[0], p[1], 0, p[0], p[1], r);
        g.addColorStop(0, `${base}${0.05 + 0.1 * lit})`);
        g.addColorStop(1, `${base}0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      const al = (0.035 + 0.75 * lit) * tw * Math.min(1, 2200 / d + 0.2);
      const sz = Math.max(1, dpr * (0.7 + 1.4 * Math.min(1, 1500 / d)));
      ctx.fillStyle = `${base}${al})`;
      ctx.fillRect(p[0] - sz / 2, p[1] - sz / 2, sz, sz);
    }
    ctx.globalCompositeOperation = 'source-over';

    // Lens vignette.
    g = ctx.createRadialGradient(ox, oy, Math.min(w, h) * 0.3, ox, oy, Math.max(w, h) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.7)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  raf = requestAnimationFrame(frame);
  // Redraw a still world when the stage changes size (the sidebar folding, a new window size).
  const resized = new ResizeObserver(() => {
    dirty = true;
  });
  resized.observe(canvas);

  return {
    setView(view) {
      from = { ...pose };
      to = { ...POSES[view] };
      turnMs = moveMs(current, view);
      current = view;
      turnStart = performance.now();
      dirty = true;
    },
    setState(next) {
      state = next;
      dirty = true;
    },
    setOrbOffset(y) {
      orbY = y;
      dirty = true;
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      resized.disconnect();
    },
  };
}
