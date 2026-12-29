import { describe, expect, it } from 'vitest';
import { STATE_RGB } from './world.js';
import { LOOKS, speckCount } from './dustOrb.js';
import {
  DEPTH,
  easeInOut,
  FLY,
  FLY_MS,
  moveMs,
  onPlane,
  planeTransform,
  POSES,
  SIDES,
  toEye,
  TURN_MS,
  type View,
  viewForEdge,
  viewForKey,
  worldTransform,
  zoneAt,
} from './camera.js';

const VIEWS: View[] = ['center', ...SIDES, 'space'];

describe('spatial camera (M47)', () => {
  it('finds the edge the pointer rests on', () => {
    expect(zoneAt(0.01, 0.5)).toBe('left');
    expect(zoneAt(0.99, 0.5)).toBe('right');
    expect(zoneAt(0.5, 0.02)).toBe('top');
    expect(zoneAt(0.5, 0.98)).toBe('bottom');
    expect(zoneAt(0.5, 0.5)).toBeNull();
    expect(zoneAt(0.2, 0.3)).toBeNull();
  });

  it('turns to a side from the centre, and back from the opposite edge', () => {
    for (const side of SIDES) expect(viewForEdge('center', side)).toBe(side);
    expect(viewForEdge('left', 'right')).toBe('center');
    expect(viewForEdge('top', 'bottom')).toBe('center');
    expect(viewForEdge('left', 'left')).toBeNull();
    expect(viewForEdge('left', 'top')).toBe('top');
  });

  it('turns with the arrow keys, and Escape or Home comes back', () => {
    expect(viewForKey('center', 'ArrowLeft')).toBe('left');
    expect(viewForKey('center', 'ArrowUp')).toBe('top');
    expect(viewForKey('left', 'ArrowRight')).toBe('center');
    expect(viewForKey('bottom', 'ArrowDown')).toBeNull();
    expect(viewForKey('right', 'Escape')).toBe('center');
    expect(viewForKey('top', 'Home')).toBe('center');
    expect(viewForKey('center', 'Escape')).toBeNull();
    expect(viewForKey('center', 'a')).toBeNull();
  });

  it('draws the place in view at its real size, straight ahead', () => {
    // The world's turn undoes the plane's turn: every corner lands DEPTH px away, unturned.
    for (const v of VIEWS) {
      for (const [x, y] of [
        [0, 0],
        [-440, -300],
        [440, 300],
      ] as const) {
        const q = toEye(onPlane(v, x, y), POSES[v].yaw, POSES[v].pitch, POSES[v].fly);
        expect(q[0]).toBeCloseTo(x, 6);
        expect(q[1]).toBeCloseTo(y, 6);
        expect(q[2]).toBeCloseTo(-DEPTH, 6);
      }
    }
  });

  it('places each side where its name says, seen from the centre', () => {
    const at = (v: View) => toEye(onPlane(v, 0, 0), 0, 0);
    expect(at('left')[0]).toBeLessThan(0);
    expect(at('right')[0]).toBeGreaterThan(0);
    // y points down, as on the screen.
    expect(at('top')[1]).toBeLessThan(0);
    expect(at('bottom')[1]).toBeGreaterThan(0);
  });

  it('writes the same turns as CSS transforms', () => {
    expect(planeTransform('left')).toBe('rotateY(50deg) rotateX(0deg) translateZ(-1000px)');
    expect(worldTransform('left')).toBe(
      'translateZ(1000px) rotateX(0deg) rotateY(-50deg) translateZ(0px)',
    );
    expect(worldTransform('top')).toBe(
      'translateZ(1000px) rotateX(34deg) rotateY(0deg) translateZ(0px)',
    );
  });

  it('puts a space straight ahead, behind the orb, and flies there (M48)', () => {
    expect(planeTransform('space')).toBe(
      `rotateY(0deg) rotateX(0deg) translateZ(${-DEPTH - FLY}px)`,
    );
    expect(worldTransform('space')).toBe(
      `translateZ(1000px) rotateX(0deg) rotateY(0deg) translateZ(${FLY}px)`,
    );
    // Seen from the centre, the space lies further away than the orb.
    expect(toEye(onPlane('space', 0, 0), 0, 0)[2]).toBeLessThan(-DEPTH);
    // In a space, the centre's plane is behind the owner.
    expect(toEye(onPlane('center', 0, 0), 0, 0, FLY)[2]).toBeGreaterThan(0);
  });

  it('leaves a space only with Escape, Home or a button, never by an edge or arrow', () => {
    for (const side of SIDES) expect(viewForEdge('space', side)).toBeNull();
    expect(viewForKey('space', 'ArrowLeft')).toBeNull();
    expect(viewForKey('space', 'Escape')).toBe('center');
    expect(viewForKey('space', 'Home')).toBe('center');
  });

  it('takes longer to fly than to turn', () => {
    expect(moveMs('center', 'left')).toBe(TURN_MS);
    expect(moveMs('center', 'space')).toBe(FLY_MS);
    expect(moveMs('space', 'center')).toBe(FLY_MS);
    expect(FLY_MS).toBeGreaterThan(TURN_MS);
  });

  it('eases in and out between 0 and 1', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    expect(easeInOut(-1)).toBe(0);
    expect(easeInOut(2)).toBe(1);
  });
});

describe('dust orb (M47)', () => {
  it('has a look for every state, in the same colour as the world', () => {
    for (const s of Object.keys(STATE_RGB) as (keyof typeof STATE_RGB)[]) {
      expect(LOOKS[s].a).toEqual(STATE_RGB[s]);
    }
  });

  it('uses more specks for a larger orb, within bounds', () => {
    expect(speckCount(40)).toBe(1600);
    expect(speckCount(300)).toBe(3900);
    expect(speckCount(2000)).toBe(6000);
  });
});
