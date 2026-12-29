import type { AgentRun } from '@acc/contracts';
import { useEffect, useSyncExternalStore } from 'react';
import type { OrbState } from './components/Orb.js';

/**
 * AI presence (Phase 5 · M34, spec §5.5): what the AI is doing right now, for the orb.
 * Parts of the page report what they do (dictation listening, a reply being written or read
 * aloud); runs come from the server. Nothing here is sent anywhere.
 */

export type PresenceKind = 'listening' | 'thinking' | 'speaking';

const active: Record<PresenceKind, number> = { listening: 0, thinking: 0, speaking: 0 };
const subscribers = new Set<() => void>();
let snapshot = { ...active };

function changed() {
  snapshot = { ...active };
  for (const fn of subscribers) fn();
}

/** Reports `kind` while `on` is true and the component is mounted. */
export function usePresence(kind: PresenceKind, on: boolean) {
  useEffect(() => {
    if (!on) return;
    active[kind] += 1;
    changed();
    return () => {
      active[kind] -= 1;
      changed();
    };
  }, [kind, on]);
}

export function usePresenceFlags(): Readonly<Record<PresenceKind, number>> {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    () => snapshot,
  );
}

/** How long a finished run shows as completed or failed. */
export const AFTERGLOW_MS = 6000;

type RunLike = Pick<AgentRun, 'status' | 'finishedAt'>;

/**
 * One state for the orb, most immediate first: the owner talking or listening, a reply on its
 * way, a run that just failed, work in progress, a run that just finished, otherwise idle.
 */
export function orbStateFor(input: {
  flags: Readonly<Record<PresenceKind, number>>;
  runs: readonly RunLike[] | undefined;
  now: number;
  /** What waits for the owner (approvals, plans to approve): it cannot go on without them. */
  waiting?: number;
}): OrbState {
  const { flags, runs = [], now, waiting = 0 } = input;
  if (flags.listening > 0) return 'listening';
  if (flags.speaking > 0) return 'speaking';
  if (flags.thinking > 0) return 'thinking';
  const recent = runs
    .filter((r) => r.finishedAt && now - Date.parse(r.finishedAt) < AFTERGLOW_MS)
    .sort((a, b) => Date.parse(b.finishedAt!) - Date.parse(a.finishedAt!))[0];
  if (recent?.status === 'failed') return 'error';
  if (waiting > 0) return 'waiting';
  if (runs.some((r) => r.status === 'running')) return 'executing';
  if (recent?.status === 'succeeded') return 'completed';
  return 'idle';
}

/** When the state may change by time alone (an afterglow ending), in ms from now. */
export function nextChange(runs: readonly RunLike[] | undefined, now: number): number | null {
  const ends = (runs ?? [])
    .filter((r) => r.finishedAt)
    .map((r) => Date.parse(r.finishedAt!) + AFTERGLOW_MS - now)
    .filter((ms) => ms > 0);
  return ends.length ? Math.min(...ends) : null;
}
