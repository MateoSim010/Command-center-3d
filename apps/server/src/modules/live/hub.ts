import type { Database } from '@acc/db';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';

/** What changed: the table and the id a screen refetches (a run, a plan, an approval…). */
export interface LiveEvent {
  topic: string;
  id: string;
}

const noticeSchema = z.object({ owner: z.uuid(), topic: z.string().max(64), id: z.uuid() });

type Listener = (events: LiveEvent[]) => void;
/** postgres.js, as drizzle keeps it. */
type ListenClient = {
  listen: (
    channel: string,
    onNotify: (payload: string) => void,
  ) => Promise<{ unlisten: () => Promise<void> }>;
};

export type LiveHub = ReturnType<typeof createLiveHub>;

/**
 * Live updates (Phase 5 · M20). Database triggers send a notice for every change to runs, their
 * events, plans, reviews, approvals and workflow runs (migration 0018). One listening connection
 * per server hands each notice to the owner's open screens, gathered per 150 ms so a busy run
 * does not flood them. Notices carry only ids: screens refetch through the normal, checked API.
 */
export function createLiveHub(db: Database, log: FastifyBaseLogger, batchMs = 150) {
  const listeners = new Map<string, Set<Listener>>();
  const pending = new Map<string, Map<string, LiveEvent>>();
  let timer: NodeJS.Timeout | undefined;
  let listening: Promise<{ unlisten: () => Promise<void> }> | undefined;

  function flush() {
    timer = undefined;
    for (const [owner, events] of pending) {
      const batch = [...events.values()];
      for (const fn of listeners.get(owner) ?? []) fn(batch);
    }
    pending.clear();
  }

  function onNotice(payload: string) {
    let parsed;
    try {
      parsed = noticeSchema.safeParse(JSON.parse(payload));
    } catch {
      return;
    }
    if (!parsed.success || !listeners.has(parsed.data.owner)) return;
    const { owner, topic, id } = parsed.data;
    const events = pending.get(owner) ?? new Map<string, LiveEvent>();
    events.set(`${topic}/${id}`, { topic, id });
    pending.set(owner, events);
    timer ??= setTimeout(flush, batchMs);
  }

  function ensureListening() {
    if (listening) return;
    const client = (db as unknown as { $client: ListenClient }).$client;
    listening = client.listen('acc_live', onNotice);
    listening.catch((err: unknown) => {
      log.error({ err }, 'live updates are unavailable');
      listening = undefined;
    });
  }

  return {
    /** Follows one owner's changes; returns how to stop. */
    subscribe(ownerId: string, fn: Listener): () => void {
      ensureListening();
      const set = listeners.get(ownerId) ?? new Set<Listener>();
      set.add(fn);
      listeners.set(ownerId, set);
      return () => {
        set.delete(fn);
        if (set.size === 0) listeners.delete(ownerId);
      };
    },

    /** Resolves once the server is listening (tests wait for it). */
    async ready() {
      ensureListening();
      await listening;
    },

    async close() {
      clearTimeout(timer);
      listeners.clear();
      const l = listening;
      listening = undefined;
      if (l) await (await l).unlisten().catch(() => undefined);
    },
  };
}
