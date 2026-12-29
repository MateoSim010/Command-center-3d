import { type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

/**
 * Live updates (Phase 5 · M20): one server-sent event stream per tab. The server says what changed
 * (a run, a plan, an approval…); the matching queries refetch through the normal API at once,
 * instead of waiting for their next poll.
 */

export type LiveStatus = 'connecting' | 'live' | 'offline';

let status: LiveStatus = 'connecting';
const subscribers = new Set<() => void>();
function setStatus(next: LiveStatus) {
  if (next === status) return;
  status = next;
  for (const fn of subscribers) fn();
}

export function useLiveStatus(): LiveStatus {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    () => status,
  );
}

/** Which cached data each changed table affects. */
const AFFECTS: Record<string, QueryKey[]> = {
  agent_runs: [['runs'], ['agents'], ['briefing'], ['monitor']],
  agent_run_events: [['runs'], ['monitor']],
  reviews: [['runs']],
  plans: [['plans']],
  plan_steps: [['plans']],
  approvals: [['approvals'], ['runs'], ['workflows']],
  workflow_runs: [['workflows']],
  desktop: [['desktop']],
  integration_calls: [['runs']],
  backups: [['backups']],
  tasks: [['tasks'], ['briefing'], ['monitor']],
  task_schedules: [['task-schedules']],
  memories: [['memories'], ['briefing']],
  notifications: [['notifications']],
};

/**
 * Refetches what changed. A first fetch still on its way is not restarted by an invalidation, and
 * may carry the state from before the change: those are fetched once more when it is in.
 */
export function refresh(qc: QueryClient, changed: QueryKey[]) {
  const keys = new Map(changed.map((key) => [JSON.stringify(key), key]));
  for (const queryKey of keys.values()) {
    const loading = qc
      .getQueryCache()
      .findAll({ queryKey })
      .some((q) => q.state.fetchStatus === 'fetching' && q.state.data === undefined);
    void qc
      .invalidateQueries({ queryKey })
      .then(() => (loading ? qc.invalidateQueries({ queryKey }) : undefined));
  }
}

/** Opens the stream for the signed-in shell; reconnects on its own. */
export function useLiveUpdates() {
  const qc = useQueryClient();
  useEffect(() => {
    if (typeof EventSource === 'undefined') {
      setStatus('offline');
      return;
    }
    const source = new EventSource('/api/v1/live', { withCredentials: true });
    source.addEventListener('ready', () => {
      setStatus('live');
      // What changed before the stream was open (loading, or a lost connection) was not told.
      refresh(qc, Object.values(AFFECTS).flat());
    });
    source.addEventListener('error', () =>
      setStatus(source.readyState === EventSource.CLOSED ? 'offline' : 'connecting'),
    );
    source.addEventListener('change', (e: MessageEvent<string>) => {
      let changes: { topic: string }[];
      try {
        changes = JSON.parse(e.data) as { topic: string }[];
      } catch {
        return;
      }
      refresh(
        qc,
        changes.flatMap((c) => AFFECTS[c.topic] ?? []),
      );
    });
    return () => {
      source.close();
      setStatus('connecting');
    };
  }, [qc]);
}
