import { useSyncExternalStore } from 'react';

/**
 * How the AI orb is drawn on this device (Phase 5 · M34): animated 3D or the simple orb.
 * Kept per device, because what a computer or phone can draw differs.
 */
export type OrbMode = '3d' | 'simple';
const KEY = 'acc.orb';
const subscribers = new Set<() => void>();

function read(): OrbMode {
  try {
    return localStorage.getItem(KEY) === 'simple' ? 'simple' : '3d';
  } catch {
    return '3d';
  }
}

export function setOrbMode(mode: OrbMode) {
  localStorage.setItem(KEY, mode);
  for (const fn of subscribers) fn();
}

export function useOrbMode(): OrbMode {
  return useSyncExternalStore((fn) => {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }, read);
}

const REDUCED = '(prefers-reduced-motion: reduce)';

/** The system's "reduce motion" setting, kept up to date. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (fn) => {
      if (typeof matchMedia === 'undefined') return () => {};
      const mq = matchMedia(REDUCED);
      mq.addEventListener('change', fn);
      return () => mq.removeEventListener('change', fn);
    },
    () => typeof matchMedia !== 'undefined' && matchMedia(REDUCED).matches,
  );
}
