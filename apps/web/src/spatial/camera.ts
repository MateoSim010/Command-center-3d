/**
 * The spatial Command Center (Phase 8 · M47): where the owner looks in the world. Plain
 * functions, shared by the page (CSS 3D transforms) and the background canvas, so both turn
 * the same way.
 *
 * The owner stands at the origin and looks along -z; y points down, as on the screen. Each
 * place is a plane 1000 px away (the CSS perspective), so the plane being looked at is drawn
 * at its real size: sharp text, and clicks land where they look.
 */

export type View = 'center' | 'left' | 'right' | 'top' | 'bottom' | 'space';
/** The places around the centre, one look away. */
export type Side = 'left' | 'right' | 'top' | 'bottom';

export const SIDES: readonly Side[] = ['left', 'right', 'top', 'bottom'];

/** The distance of every plane, equal to the stage's CSS perspective. */
export const DEPTH = 1000;

/**
 * How far forward a space lies behind the orb (M48): the owner flies this far to reach it, so
 * the space is then 1000 px away, like every plane in view.
 */
export const FLY = 2600;

export interface Pose {
  /** Degrees around y. */
  yaw: number;
  /** Degrees around x. */
  pitch: number;
  /** How far the owner has flown forward, in px. */
  fly: number;
}

/** Where the owner looks (yaw, pitch) and stands (fly) for each place. */
export const POSES: Record<View, Pose> = {
  center: { yaw: 0, pitch: 0, fly: 0 },
  left: { yaw: 50, pitch: 0, fly: 0 },
  right: { yaw: -50, pitch: 0, fly: 0 },
  top: { yaw: 0, pitch: -34, fly: 0 },
  bottom: { yaw: 0, pitch: 34, fly: 0 },
  space: { yaw: 0, pitch: 0, fly: FLY },
};

const OPPOSITE: Record<Side, Side> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };

/** Where a plane stands in the world. */
export function planeTransform(view: View): string {
  const { yaw, pitch, fly } = POSES[view];
  return `rotateY(${yaw}deg) rotateX(${pitch}deg) translateZ(${-DEPTH - fly}px)`;
}

/**
 * The world turned and moved so that `view` is straight ahead at the plane distance (the
 * inverse of its plane's place). Every view has the same list of functions, so the browser
 * can blend one into another.
 */
export function worldTransform(view: View): string {
  const { yaw, pitch, fly } = POSES[view];
  return `translateZ(${DEPTH}px) rotateX(${-pitch}deg) rotateY(${-yaw}deg) translateZ(${fly}px)`;
}

/** Edge zones, as fractions of the stage: resting the pointer there looks that way. */
export const EDGE = { x: 0.045, y: 0.06 } as const;

/** The edge the pointer is on (x and y from 0 to 1 across the stage), if any. */
export function zoneAt(x: number, y: number): Side | null {
  if (x < EDGE.x) return 'left';
  if (x > 1 - EDGE.x) return 'right';
  if (y < EDGE.y) return 'top';
  if (y > 1 - EDGE.y) return 'bottom';
  return null;
}

/**
 * Where resting on an edge takes the owner: from the centre to that side; from a side, the
 * opposite edge goes back to the centre and another edge goes to that side.
 */
export function viewForEdge(current: View, edge: Side): View | null {
  // In a space the edges do nothing: Escape, Back or the compass come back.
  if (current === edge || current === 'space') return null;
  if (current !== 'center' && OPPOSITE[current] === edge) return 'center';
  return edge;
}

const ARROWS: Record<string, Side> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'top',
  ArrowDown: 'bottom',
};

/** Where a key takes the owner: arrows look that way (or back), Escape and Home return. */
export function viewForKey(current: View, key: string): View | null {
  if (key === 'Escape' || key === 'Home') return current === 'center' ? null : 'center';
  const side = ARROWS[key];
  if (!side || current === 'space') return null;
  return viewForEdge(current, side);
}

/** How long the pointer rests on an edge before the view turns, in ms. */
export const DWELL_MS = 550;
/** How long a turn takes, in ms (the CSS transition and the canvas use the same curve). */
export const TURN_MS = 1150;
/** How long flying into a space, or back out of it, takes in ms. */
export const FLY_MS = 1900;

/** How long the move from one view to another takes. */
export function moveMs(from: View, to: View): number {
  return from === 'space' || to === 'space' ? FLY_MS : TURN_MS;
}

/** Ease in and out (cubic), the same curve as the CSS transition. */
export function easeInOut(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}
export const EASE_CSS = 'cubic-bezier(0.65, 0, 0.35, 1)';

export type Vec3 = [number, number, number];

/**
 * A point of the world as the owner sees it when turned by yaw and pitch (degrees) and flown
 * forward by `fly` px: the same move as worldTransform, so the canvas lines up with the planes.
 */
export function toEye(p: Vec3, yawDeg: number, pitchDeg: number, fly = 0): Vec3 {
  const a = (-yawDeg * Math.PI) / 180;
  const b = (-pitchDeg * Math.PI) / 180;
  const z0 = p[2] + fly;
  // rotateY(a), then rotateX(b), with CSS's handedness.
  const x1 = p[0] * Math.cos(a) + z0 * Math.sin(a);
  const z1 = -p[0] * Math.sin(a) + z0 * Math.cos(a);
  const y2 = p[1] * Math.cos(b) - z1 * Math.sin(b);
  const z2 = p[1] * Math.sin(b) + z1 * Math.cos(b);
  return [x1, y2, z2];
}

/** A point on a plane (offset x, y from its centre) in world coordinates. */
export function onPlane(view: View, x: number, y: number): Vec3 {
  const { yaw, pitch, fly } = POSES[view];
  const a = (yaw * Math.PI) / 180;
  const b = (pitch * Math.PI) / 180;
  // translateZ(-DEPTH - fly), then rotateX(pitch), then rotateY(yaw): applied right to left.
  const z0 = -DEPTH - fly;
  const y1 = y * Math.cos(b) - z0 * Math.sin(b);
  const z1 = y * Math.sin(b) + z0 * Math.cos(b);
  return [x * Math.cos(a) + z1 * Math.sin(a), y1, -x * Math.sin(a) + z1 * Math.cos(a)];
}
