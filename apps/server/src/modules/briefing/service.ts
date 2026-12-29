import {
  type AgentMonitor,
  type Briefing,
  BRIEFING_DEFAULT_HOURS,
  BRIEFING_MAX_DAYS,
  BRIEFING_MAX_ITEMS,
  briefingQuerySchema,
  type MonitorRun,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, or, sql, sum } from 'drizzle-orm';

const { agentRunEvents, agentRuns, agents, decisions, memories, tasks, userSettings } = schema;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OPEN = ['pending', 'planning', 'assigned', 'running', 'review', 'waiting_for_approval'];
const DONE = ['completed', 'failed', 'cancelled'];

/**
 * Questions about recent work, in English, Dutch and Croatian: "what have you been working on?", "wat
 * heb je gedaan?", "any updates?". Only these get the briefing in front of them.
 */
const WORK_QUESTION = new RegExp(
  [
    'working on',
    'been (doing|up to)',
    'what (did|have) you (do|done)',
    'what happened',
    'while i was (away|gone|out)',
    'catch me up',
    'any (news|updates?)',
    'status update',
    'brief(ing)?',
    'recap',
    'bezig',
    'wat (heb|hebben|deed|deden) (je|jij|jullie|de agents?)',
    'wat is er gebeurd',
    'terwijl ik weg',
    'nieuws',
    'stand van zaken',
    'samenvatting',
    'bijpraten',
    // Croatian, which voice understands too (M61).
    'na (č|c)emu (si|ste) (radi|radio|radila|radili)',
    '(š|s)to (si|ste) (radio|radila|radili|napravio|napravila|napravili)',
    '(š|s)to se (dogodilo|doga(đ|d)alo)',
    '(š|s)to je novo',
  ].join('|'),
  'i',
);

export function asksAboutWork(question: string): boolean {
  return WORK_QUESTION.test(question);
}

/** Tells the model what the briefing block is and that it holds the only facts it may use. */
export const BRIEFING_HINT =
  "A message may start with <recent_work>: counted from the history of the user's tasks and agent runs. When the user asks what you or the agents did, answer from it only: never add work that is not in it, and say plainly when nothing happened.";

const money = (usd: number) => `$${usd.toFixed(2)}`;

/** The briefing as plain lines for the model; fenced, and titles cannot close the block. */
export function briefingBlock(b: Briefing): string {
  const safe = (text: string) => text.replace(/<\/?recent_work/gi, (m) => m.replace('<', '&lt;'));
  const t = b.tasks;
  const lines = [
    `Period: ${b.since} to ${b.until}`,
    `Tasks finished: ${t.completed} completed, ${t.failed} failed, ${t.cancelled} cancelled`,
    `Now: ${t.running} running, ${t.queued} queued, ${t.waiting} waiting for the user's approval`,
    `Agent runs: ${b.runs.total} (${b.runs.succeeded} succeeded, ${b.runs.failed} failed), cost ${money(b.runs.costUsd)}`,
    `Waiting for the user: ${b.proposals.decisions} proposed decisions, ${b.proposals.memories} proposed memories`,
  ];
  if (b.items.length > 0) {
    lines.push('Tasks:');
    for (const item of b.items) {
      const error = item.error ? ` — ${safe(item.error.slice(0, 160))}` : '';
      lines.push(`- ${safe(item.title)}: ${item.status}, ${money(item.costUsd)}${error}`);
    }
  }
  return `<recent_work>\n${lines.join('\n')}\n</recent_work>`;
}

export type BriefingService = ReturnType<typeof createBriefingService>;

/**
 * The briefing and agent monitoring (Phase 10 · M59, TDR 0065). Both only count what the
 * database holds, so nothing in them is made up; the chat phrases the briefing in words.
 */
export function createBriefingService(deps: { db: Database; now?: () => Date }) {
  const { db } = deps;
  const now = () => deps.now?.() ?? new Date();

  async function seenAt(ownerId: string): Promise<Date | null> {
    const [row] = await db
      .select({ at: userSettings.briefingSeenAt })
      .from(userSettings)
      .where(eq(userSettings.userId, ownerId));
    return row?.at ?? null;
  }

  async function briefing(ownerId: string, query: unknown = {}): Promise<Briefing> {
    const { since: asked } = briefingQuerySchema.parse(query);
    const until = now();
    const seen = await seenAt(ownerId);
    const earliest = new Date(until.getTime() - BRIEFING_MAX_DAYS * DAY);
    let since = asked
      ? new Date(asked)
      : (seen ?? new Date(until.getTime() - BRIEFING_DEFAULT_HOURS * HOUR));
    if (since < earliest) since = earliest;
    if (since > until) since = until;

    const mine = eq(tasks.ownerId, ownerId);
    const finished = and(
      mine,
      inArray(tasks.status, DONE as never[]),
      isNotNull(tasks.finishedAt),
      gte(tasks.finishedAt, since),
    );
    const statusCounts = await db
      .select({ status: tasks.status, n: count() })
      .from(tasks)
      .where(or(finished, and(mine, inArray(tasks.status, OPEN as never[]))))
      .groupBy(tasks.status);
    const n = (...statuses: string[]) =>
      statusCounts.filter((r) => statuses.includes(r.status)).reduce((a, r) => a + r.n, 0);

    const runRows = await db
      .select({ status: agentRuns.status, n: count(), cost: sum(agentRuns.costUsd) })
      .from(agentRuns)
      .where(and(eq(agentRuns.ownerId, ownerId), gte(agentRuns.createdAt, since)))
      .groupBy(agentRuns.status);
    const runs = {
      total: runRows.reduce((a, r) => a + r.n, 0),
      succeeded: runRows.find((r) => r.status === 'succeeded')?.n ?? 0,
      failed: runRows.find((r) => r.status === 'failed')?.n ?? 0,
      costUsd: runRows.reduce((a, r) => a + Number(r.cost ?? 0), 0),
    };

    const [proposedDecisions] = await db
      .select({ n: count() })
      .from(decisions)
      .where(and(eq(decisions.ownerId, ownerId), eq(decisions.status, 'proposed')));
    const [proposedMemories] = await db
      .select({ n: count() })
      .from(memories)
      .where(and(eq(memories.ownerId, ownerId), eq(memories.status, 'proposed')));

    // Finished in the window first (newest first), then what is still open.
    const finishedRows = await db
      .select()
      .from(tasks)
      .where(finished)
      .orderBy(desc(tasks.finishedAt))
      .limit(BRIEFING_MAX_ITEMS);
    const openRows =
      finishedRows.length < BRIEFING_MAX_ITEMS
        ? await db
            .select()
            .from(tasks)
            .where(and(mine, inArray(tasks.status, ['running', 'waiting_for_approval', 'review'])))
            .orderBy(desc(tasks.updatedAt))
            .limit(BRIEFING_MAX_ITEMS - finishedRows.length)
        : [];
    // What waits for the owner comes before what is still going.
    openRows.sort(
      (a, b) =>
        Number(b.status === 'waiting_for_approval') - Number(a.status === 'waiting_for_approval'),
    );
    const items = [...finishedRows, ...openRows].map((row) => ({
      taskId: row.id,
      title: row.title,
      status: row.status,
      priority: row.priority,
      costUsd: row.costUsd + row.earlierCostUsd,
      at: (row.finishedAt ?? row.updatedAt).toISOString(),
      error: row.status === 'failed' ? row.error : null,
    }));

    return {
      since: since.toISOString(),
      until: until.toISOString(),
      seenAt: seen?.toISOString() ?? null,
      tasks: {
        completed: n('completed'),
        failed: n('failed'),
        cancelled: n('cancelled'),
        running: n('planning', 'assigned', 'running', 'review'),
        queued: n('pending'),
        waiting: n('waiting_for_approval'),
      },
      runs,
      proposals: {
        decisions: proposedDecisions?.n ?? 0,
        memories: proposedMemories?.n ?? 0,
      },
      items,
    };
  }

  return {
    briefing,

    /** The owner has read it: the next briefing starts now. */
    async markSeen(ownerId: string): Promise<string> {
      const at = now();
      await db
        .insert(userSettings)
        .values({ userId: ownerId, briefingSeenAt: at })
        .onConflictDoUpdate({ target: userSettings.userId, set: { briefingSeenAt: at } });
      return at.toISOString();
    },

    /** The block for the chat, only for a question about recent work (empty otherwise). */
    async block(ownerId: string, question: string): Promise<string> {
      if (!asksAboutWork(question)) return '';
      // A question asks about the last day at least, even right after the owner looked.
      const dayAgo = new Date(now().getTime() - BRIEFING_DEFAULT_HOURS * HOUR);
      const seen = await seenAt(ownerId);
      const since = seen && seen < dayAgo ? seen : dayAgo;
      return briefingBlock(await briefing(ownerId, { since: since.toISOString() }));
    },

    async monitor(ownerId: string): Promise<AgentMonitor> {
      const dayAgo = new Date(now().getTime() - DAY);
      const agentRows = await db
        .select({ id: agents.id, name: agents.name, pausedAt: agents.pausedAt })
        .from(agents)
        .where(eq(agents.ownerId, ownerId))
        .orderBy(asc(agents.name));

      const running = await db
        .select({
          id: agentRuns.id,
          agentId: agentRuns.agentId,
          task: agentRuns.task,
          steps: agentRuns.steps,
          maxSteps: agentRuns.maxSteps,
          costUsd: agentRuns.costUsd,
          budgetUsd: agentRuns.budgetUsd,
          createdAt: agentRuns.createdAt,
          taskId: tasks.id,
        })
        .from(agentRuns)
        .leftJoin(tasks, eq(tasks.runId, agentRuns.id))
        .where(and(eq(agentRuns.ownerId, ownerId), eq(agentRuns.status, 'running')))
        .orderBy(asc(agentRuns.createdAt));

      // The latest event of each running run: what it did last.
      const last = new Map<string, NonNullable<MonitorRun['lastEvent']>>();
      if (running.length > 0) {
        const events = await db
          .selectDistinctOn([agentRunEvents.runId], {
            runId: agentRunEvents.runId,
            kind: agentRunEvents.kind,
            text: agentRunEvents.text,
            tool: agentRunEvents.tool,
          })
          .from(agentRunEvents)
          .where(
            inArray(
              agentRunEvents.runId,
              running.map((r) => r.id),
            ),
          )
          .orderBy(agentRunEvents.runId, desc(agentRunEvents.seq));
        for (const e of events) {
          const text = e.kind === 'tool' ? e.tool : e.text;
          if (text) last.set(e.runId, { kind: e.kind, text: text.slice(0, 200) });
        }
      }

      const day = await db
        .select({
          agentId: agentRuns.agentId,
          runs: count(),
          succeeded: sql<number>`count(*) filter (where ${agentRuns.status} = 'succeeded')`.mapWith(
            Number,
          ),
          failed: sql<number>`count(*) filter (where ${agentRuns.status} = 'failed')`.mapWith(
            Number,
          ),
          cost: sum(agentRuns.costUsd),
        })
        .from(agentRuns)
        .where(and(eq(agentRuns.ownerId, ownerId), gte(agentRuns.createdAt, dayAgo)))
        .groupBy(agentRuns.agentId);

      const queued = await db
        .select({ agentId: tasks.agentId, n: count() })
        .from(tasks)
        .where(
          and(
            eq(tasks.ownerId, ownerId),
            eq(tasks.kind, 'run'),
            eq(tasks.status, 'pending'),
            isNotNull(tasks.agentId),
          ),
        )
        .groupBy(tasks.agentId);

      const list = agentRows.map((agent) => {
        const mineRunning: MonitorRun[] = running
          .filter((r) => r.agentId === agent.id)
          .map((r) => ({
            runId: r.id,
            taskId: r.taskId,
            task: r.task,
            steps: r.steps,
            maxSteps: r.maxSteps,
            costUsd: r.costUsd,
            budgetUsd: r.budgetUsd,
            startedAt: r.createdAt.toISOString(),
            lastEvent: last.get(r.id) ?? null,
          }));
        const d = day.find((r) => r.agentId === agent.id);
        return {
          id: agent.id,
          name: agent.name,
          paused: agent.pausedAt !== null,
          running: mineRunning,
          queued: queued.find((q) => q.agentId === agent.id)?.n ?? 0,
          day: {
            runs: d?.runs ?? 0,
            succeeded: d?.succeeded ?? 0,
            failed: d?.failed ?? 0,
            costUsd: Number(d?.cost ?? 0),
          },
        };
      });
      // At work first, then by what they did today; the name keeps the order stable.
      list.sort((a, b) => b.running.length - a.running.length || b.day.runs - a.day.runs);
      return {
        agents: list,
        totals: {
          running: running.length,
          queued: queued.reduce((a, q) => a + q.n, 0),
          dayCostUsd: day.reduce((a, r) => a + Number(r.cost ?? 0), 0),
        },
      };
    },
  };
}
