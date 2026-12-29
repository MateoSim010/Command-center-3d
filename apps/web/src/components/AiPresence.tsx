import { listRunsResponseSchema } from '@acc/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiRequest } from '../api/client.js';
import { useNeedsYou } from '../needsYou.js';
import { useT } from '../i18n/index.js';
import { nextChange, orbStateFor, usePresenceFlags } from '../presence.js';
import { Orb, type OrbSatellite, type OrbState } from './Orb.js';

/** The latest runs, for the orb; under ['runs'] so live updates refresh it at once. */
export function usePresenceRuns() {
  return useQuery({
    queryKey: ['runs', 'presence'],
    queryFn: async () =>
      (await apiRequest('/api/v1/runs?limit=10', { schema: listRunsResponseSchema })).runs,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'running') ? 3000 : 30_000),
  });
}

/**
 * What the AI is doing, for the orb (Phase 5 · M34): the state, a satellite per running agent
 * and per approval waiting for the owner, and the same in words.
 */
export function useOrbActivity(): {
  state: OrbState;
  satellites: OrbSatellite[];
  running: number;
  waiting: number;
} {
  const flags = usePresenceFlags();
  const runsQuery = usePresenceRuns();
  const runs = runsQuery.data;
  const needsYou = useNeedsYou();
  const [tick, setTick] = useState(() => Date.now());
  // New data is judged against the time it arrived; a timer moves time on after that.
  const now = Math.max(tick, runsQuery.dataUpdatedAt);

  // Re-check when a "just finished" moment ends; nothing ticks while idle.
  const wait = nextChange(runs, now);
  useEffect(() => {
    if (wait === null) return;
    const id = setTimeout(() => setTick(Date.now()), wait + 50);
    return () => clearTimeout(id);
  }, [wait]);

  const running = runs?.filter((r) => r.status === 'running').length ?? 0;
  // Approvals and plans to approve, as the badge in the menu counts them.
  const waiting = needsYou.total;
  return {
    state: orbStateFor({ flags, runs, now, waiting }),
    satellites: [
      ...Array<OrbSatellite>(running).fill('running'),
      ...Array<OrbSatellite>(waiting).fill('waiting'),
    ],
    running,
    waiting,
  };
}

/** The orb in the app's header: its state follows the AI everywhere. */
export function ShellOrb({ size }: { size: number }) {
  const { state } = useOrbActivity();
  return <Orb size={size} state={state} />;
}

/** The large orb on the Command Center, with work around it and a summary in words. */
export function PresenceOrb({ size }: { size: number }) {
  const t = useT();
  const { state, satellites, running, waiting } = useOrbActivity();
  return (
    <div className="flex flex-col items-center gap-3">
      <Orb size={size} state={state} satellites={satellites} />
      <p className="sr-only" data-testid="orb-summary">
        {t(`orb.state.${state}`)}
        {running > 0 && ` · ${t('orb.running', { count: running })}`}
        {waiting > 0 && ` · ${t('orb.waiting', { count: waiting })}`}
      </p>
    </div>
  );
}
