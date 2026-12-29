import { useSyncExternalStore } from 'react';

/**
 * How the Command Center is shown on this device (Phase 8 · M47): the spatial world, or the
 * flat page. Kept per device, like the orb, because screens differ. Narrow screens always get
 * the flat page.
 */
export type HomeMode = 'spatial' | 'flat';
const KEY = 'acc.home';
const subscribers = new Set<() => void>();

function read(): HomeMode {
  try {
    return localStorage.getItem(KEY) === 'flat' ? 'flat' : 'spatial';
  } catch {
    return 'spatial';
  }
}

export function setHomeMode(mode: HomeMode) {
  localStorage.setItem(KEY, mode);
  for (const fn of subscribers) fn();
}

export function useHomeMode(): HomeMode {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    read,
    () => 'spatial',
  );
}

/** Wide and tall enough for the spatial world next to the sidebar. */
export const WIDE = '(min-width: 1024px) and (min-height: 560px)';

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      if (typeof matchMedia === 'undefined') return () => {};
      const mq = matchMedia(query);
      mq.addEventListener('change', fn);
      return () => mq.removeEventListener('change', fn);
    },
    () => typeof matchMedia !== 'undefined' && matchMedia(query).matches,
    () => false,
  );
}
