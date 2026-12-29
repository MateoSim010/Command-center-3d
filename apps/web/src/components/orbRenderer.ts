import type { OrbState } from './Orb.js';

/**
 * The 3D orb (Phase 5 · M34, spec §5.5): one lit sphere with a slowly flowing surface, drawn by
 * a small WebGL shader. No library. It draws at most 30 frames a second and stops while the
 * tab is hidden or the orb is off screen.
 */

type Rgb = readonly [number, number, number];
interface Look {
  /** Surface highlight and glow. */
  a: Rgb;
  /** Surface depth. */
  b: Rgb;
  /** How fast and how much the surface flows (0–1). */
  energy: number;
  /** A gentle beat in size, for listening and speaking (0–1). */
  pulse: number;
}

const rgb = (r: number, g: number, b: number): Rgb => [r / 255, g / 255, b / 255];

export const LOOKS: Record<OrbState, Look> = {
  idle: { a: rgb(124, 140, 255), b: rgb(30, 34, 74), energy: 0.12, pulse: 0 },
  listening: { a: rgb(94, 200, 255), b: rgb(20, 52, 84), energy: 0.3, pulse: 1 },
  thinking: { a: rgb(167, 139, 250), b: rgb(46, 30, 92), energy: 0.85, pulse: 0 },
  speaking: { a: rgb(140, 156, 255), b: rgb(36, 40, 96), energy: 0.4, pulse: 0.8 },
  executing: { a: rgb(45, 212, 191), b: rgb(24, 40, 82), energy: 0.6, pulse: 0 },
  // Something waits for the owner: warm and calm, with a slow beat that asks for attention.
  waiting: { a: rgb(250, 204, 21), b: rgb(74, 52, 10), energy: 0.18, pulse: 0.5 },
  completed: { a: rgb(74, 222, 128), b: rgb(16, 60, 44), energy: 0.15, pulse: 0 },
  error: { a: rgb(248, 113, 113), b: rgb(80, 24, 30), energy: 0.3, pulse: 0 },
};

const VERTEX = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAGMENT = `
precision mediump float;
varying vec2 vUv;
uniform float uTime;
uniform float uFlow;
uniform vec3 uA;
uniform vec3 uB;
uniform float uPulse;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x),
        mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x),
        mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int k = 0; k < 4; k++) {
    v += a * noise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = 0.78 + uPulse * 0.035 * sin(uTime * 5.0);
  float d = length(p);
  float glow = exp(-7.0 * max(d - r, 0.0)) * 0.45 * smoothstep(1.0, 0.8, d);
  vec2 q = p / r;
  vec3 n = vec3(q, sqrt(max(1.0 - dot(q, q), 0.0)));
  float f = fbm(n * 2.1 + vec3(uFlow, uFlow * 0.7, -uFlow * 0.45));
  float g = fbm(n * 4.3 - vec3(uFlow * 0.5, -uFlow, uFlow * 0.3));
  vec3 base = mix(uB, uA, smoothstep(0.3, 0.8, f * 0.75 + g * 0.35));
  vec3 light = normalize(vec3(-0.45, 0.55, 0.75));
  float diff = clamp(dot(n, light), 0.0, 1.0);
  float spec = pow(clamp(dot(reflect(-light, n), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 28.0);
  float rim = pow(1.0 - n.z, 2.4);
  vec3 col = base * (0.3 + 0.8 * diff) + vec3(spec * 0.55) + uA * rim * 0.85;
  float body = smoothstep(r, r - 0.015, d);
  vec3 outside = uA * glow;
  gl_FragColor = vec4(col * body + outside * (1.0 - body), max(body, glow));
}`;

let support: boolean | undefined;
/** Whether this browser can draw the 3D orb at all (checked once). */
export function webglSupported(): boolean {
  if (support !== undefined) return support;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    support = gl !== null;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    support = false;
  }
  return support;
}

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('no shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('shader failed');
  return shader;
}

export interface OrbRenderer {
  setState(state: OrbState): void;
  destroy(): void;
}

/** Starts drawing on `canvas`. Calls `onFail` if WebGL is lost or cannot start. */
export function startOrbRenderer(
  canvas: HTMLCanvasElement,
  initial: OrbState,
  onFail: () => void,
): OrbRenderer | null {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: true });
  if (!gl) return null;
  let program: WebGLProgram;
  try {
    program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('link failed');
  } catch {
    return null;
  }
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  const u = {
    time: gl.getUniformLocation(program, 'uTime'),
    flow: gl.getUniformLocation(program, 'uFlow'),
    a: gl.getUniformLocation(program, 'uA'),
    b: gl.getUniformLocation(program, 'uB'),
    pulse: gl.getUniformLocation(program, 'uPulse'),
  };

  // The shown look eases toward the target, so state changes blend instead of jumping.
  const shown = { ...LOOKS[initial], a: [...LOOKS[initial].a], b: [...LOOKS[initial].b] };
  let target = LOOKS[initial];
  let flow = 0;
  let last = 0;
  let frame = 0;
  let visible = true;
  let stopped = false;

  const observer =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(([entry]) => {
          visible = entry?.isIntersecting ?? true;
          if (visible) schedule();
        });
  observer?.observe(canvas);
  const onVisibility = () => {
    if (!document.hidden) schedule();
  };
  document.addEventListener('visibilitychange', onVisibility);
  const onLost = (e: Event) => {
    e.preventDefault();
    stop();
    onFail();
  };
  canvas.addEventListener('webglcontextlost', onLost);

  function schedule() {
    if (!stopped && !frame) frame = requestAnimationFrame(draw);
  }

  function draw(now: number) {
    frame = 0;
    if (stopped || document.hidden || !visible) return;
    const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
    if (last && dt < 1 / 31) {
      schedule();
      return;
    }
    last = now;
    const k = 1 - Math.exp(-dt * 3);
    for (let i = 0; i < 3; i++) {
      shown.a[i]! += (target.a[i]! - shown.a[i]!) * k;
      shown.b[i]! += (target.b[i]! - shown.b[i]!) * k;
    }
    shown.energy += (target.energy - shown.energy) * k;
    shown.pulse += (target.pulse - shown.pulse) * k;
    flow += dt * (0.08 + shown.energy * 0.55);

    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(canvas.clientWidth * ratio);
    const h = Math.round(canvas.clientHeight * ratio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl!.viewport(0, 0, w, h);
    gl!.clearColor(0, 0, 0, 0);
    gl!.clear(gl!.COLOR_BUFFER_BIT);
    gl!.uniform1f(u.time, now / 1000);
    gl!.uniform1f(u.flow, flow);
    gl!.uniform3fv(u.a, shown.a);
    gl!.uniform3fv(u.b, shown.b);
    gl!.uniform1f(u.pulse, shown.pulse);
    gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
    schedule();
  }

  function stop() {
    stopped = true;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    observer?.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    canvas.removeEventListener('webglcontextlost', onLost);
  }

  schedule();
  return {
    setState(state) {
      target = LOOKS[state];
      schedule();
    },
    destroy() {
      stop();
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}
