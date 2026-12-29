import type { Notify } from '../notifications/service.js';
import {
  createDecisionRequestSchema,
  type Decision,
  DECISION_TRANSITIONS,
  type DecisionAlternative,
  type DecisionEvent,
  type DecisionStatus,
  decisionStatusRequestSchema,
  isDecisionEditable,
  listDecisionsQuerySchema,
  supersedeDecisionRequestSchema,
  updateDecisionRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import { projectNotFound } from '../projects/service.js';

const { decisions, decisionEvents, projects } = schema;

type Row = typeof decisions.$inferSelect;
type Actor = { type: 'user'; id: string } | { type: 'agent'; runId: string };

/** At most this many approved decisions go into a prompt (newest first). */
export const DECISIONS_IN_CONTEXT = 30;

const decisionNotFound = () => new AppError(404, 'not_found', 'Decision not found');

export type DecisionService = ReturnType<typeof createDecisionService>;

/**
 * Decision Registry (Phase 5 · M32, TDR 0038). Owners record and decide; agents may only
 * propose. Approved decisions are fixed: they are superseded or deprecated, never rewritten,
 * and every change is kept with who made it.
 */
export function createDecisionService(deps: {
  db: Database;
  audit: AuditService;
  /** Proposals by agents land in the owner's inbox (M58). */
  notify?: Notify;
}) {
  const { db, audit } = deps;

  async function ownedProject(ownerId: string, projectId: string) {
    const [p] = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
      .limit(1);
    if (!p) throw projectNotFound();
    return p;
  }

  async function owned(ownerId: string, id: string): Promise<Row> {
    const [row] = await db
      .select()
      .from(decisions)
      .where(and(eq(decisions.id, id), eq(decisions.ownerId, ownerId)))
      .limit(1);
    if (!row) throw decisionNotFound();
    return row;
  }

  async function views(rows: Row[]): Promise<Decision[]> {
    if (rows.length === 0) return [];
    // Which decision each one replaced (the reverse of superseded_by).
    const replaced = await db
      .select({ id: decisions.id, by: decisions.supersededBy })
      .from(decisions)
      .where(
        inArray(
          decisions.supersededBy,
          rows.map((r) => r.id),
        ),
      );
    const supersedes = new Map(replaced.map((r) => [r.by, r.id]));
    return rows.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      title: r.title,
      context: r.context,
      decision: r.decision,
      reasons: r.reasons,
      alternatives: r.alternatives as DecisionAlternative[],
      status: r.status,
      supersededBy: r.supersededBy,
      supersedes: supersedes.get(r.id) ?? null,
      source: { kind: r.sourceKind, id: r.sourceId },
      decidedAt: r.decidedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async function one(ownerId: string, id: string): Promise<Decision> {
    const [view] = await views([await owned(ownerId, id)]);
    if (!view) throw decisionNotFound();
    return view;
  }

  const actorFields = (actor: Actor) =>
    actor.type === 'user'
      ? { actorType: 'user' as const, actorId: actor.id }
      : { actorType: 'agent' as const, actorId: actor.runId };

  const decidedAt = (status: DecisionStatus) =>
    status === 'approved' || status === 'rejected' ? new Date() : null;

  async function create(
    ownerId: string,
    projectId: string,
    input: unknown,
    actor: Actor,
  ): Promise<Decision> {
    const project = await ownedProject(ownerId, projectId);
    const body = createDecisionRequestSchema.parse(input);
    // Agents only propose; the owner decides.
    const status = actor.type === 'agent' ? 'proposed' : body.status;
    const id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(decisions)
        .values({
          ownerId,
          projectId,
          title: body.title,
          context: body.context,
          decision: body.decision,
          reasons: body.reasons,
          alternatives: body.alternatives,
          status,
          sourceKind: actor.type === 'user' ? 'user' : 'agent_run',
          sourceId: actor.type === 'agent' ? actor.runId : null,
          decidedAt: decidedAt(status),
        })
        .returning({ id: decisions.id });
      if (!row) throw new Error('insert returned nothing');
      await tx
        .insert(decisionEvents)
        .values({ decisionId: row.id, kind: 'created', toStatus: status, ...actorFields(actor) });
      return row.id;
    });
    await audit.record({
      ...(actor.type === 'user'
        ? { actorType: 'user' as const, actorId: actor.id }
        : { actorType: 'agent' as const, actorId: actor.runId }),
      ownerId,
      action: 'decision.create',
      targetType: 'decision',
      targetId: id,
      metadata: { project: project.name, title: body.title, status },
    });
    return one(ownerId, id);
  }

  return {
    async list(ownerId: string, projectId: string, query: unknown): Promise<Decision[]> {
      await ownedProject(ownerId, projectId);
      const q = listDecisionsQuerySchema.parse(query ?? {});
      const rows = await db
        .select()
        .from(decisions)
        .where(
          and(
            eq(decisions.ownerId, ownerId),
            eq(decisions.projectId, projectId),
            q.status ? eq(decisions.status, q.status) : undefined,
          ),
        )
        .orderBy(desc(decisions.updatedAt));
      return views(rows);
    },

    async detail(
      ownerId: string,
      id: string,
    ): Promise<{ decision: Decision; events: DecisionEvent[] }> {
      const decision = await one(ownerId, id);
      const events = await db
        .select()
        .from(decisionEvents)
        .where(eq(decisionEvents.decisionId, id))
        .orderBy(asc(decisionEvents.createdAt));
      return {
        decision,
        events: events.map((e) => ({
          id: e.id,
          kind: e.kind,
          fromStatus: e.fromStatus,
          toStatus: e.toStatus,
          changes: (e.changes as Record<string, unknown> | null) ?? null,
          note: e.note,
          actorType: e.actorType,
          createdAt: e.createdAt.toISOString(),
        })),
      };
    },

    create: (ownerId: string, projectId: string, input: unknown) =>
      create(ownerId, projectId, input, { type: 'user', id: ownerId }),

    /** Edits a decision that has not been decided yet; the earlier values are kept. */
    async update(ownerId: string, id: string, input: unknown): Promise<Decision> {
      const row = await owned(ownerId, id);
      const body = updateDecisionRequestSchema.parse(input);
      if (!isDecisionEditable(row.status)) {
        throw new AppError(
          409,
          'decision_fixed',
          'A decided decision is not edited. Supersede it with a new decision, or deprecate it.',
        );
      }
      const changes: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(body) as [keyof typeof body, unknown][]) {
        if (JSON.stringify(row[key]) !== JSON.stringify(value)) changes[key] = row[key];
      }
      if (Object.keys(changes).length === 0) return one(ownerId, id);
      await db.transaction(async (tx) => {
        await tx
          .update(decisions)
          .set({ ...body, updatedAt: new Date() })
          .where(eq(decisions.id, id));
        await tx
          .insert(decisionEvents)
          .values({ decisionId: id, kind: 'edited', changes, actorType: 'user', actorId: ownerId });
      });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'decision.update',
        targetType: 'decision',
        targetId: id,
        metadata: { fields: Object.keys(changes) },
      });
      return one(ownerId, id);
    },

    async setStatus(ownerId: string, id: string, input: unknown): Promise<Decision> {
      const row = await owned(ownerId, id);
      const body = decisionStatusRequestSchema.parse(input);
      if (!DECISION_TRANSITIONS[row.status].includes(body.status)) {
        throw new AppError(
          409,
          'invalid_transition',
          `A decision that is ${row.status.replace('_', ' ')} cannot become ${body.status.replace('_', ' ')}.`,
        );
      }
      await db.transaction(async (tx) => {
        await tx
          .update(decisions)
          .set({
            status: body.status,
            updatedAt: new Date(),
            ...(body.status === 'approved' || body.status === 'rejected'
              ? { decidedAt: new Date() }
              : body.status === 'proposed' || body.status === 'under_review'
                ? { decidedAt: null }
                : {}),
          })
          .where(eq(decisions.id, id));
        await tx.insert(decisionEvents).values({
          decisionId: id,
          kind: 'status',
          fromStatus: row.status,
          toStatus: body.status,
          note: body.note ?? null,
          actorType: 'user',
          actorId: ownerId,
        });
      });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'decision.status',
        targetType: 'decision',
        targetId: id,
        metadata: { title: row.title, from: row.status, to: body.status },
      });
      return one(ownerId, id);
    },

    /** Replaces an approved decision with a new approved one; both keep the link. */
    async supersede(ownerId: string, id: string, input: unknown): Promise<Decision> {
      const row = await owned(ownerId, id);
      const body = supersedeDecisionRequestSchema.parse(input);
      if (row.status !== 'approved') {
        throw new AppError(
          409,
          'invalid_transition',
          'Only an approved decision can be superseded.',
        );
      }
      const newId = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(decisions)
          .values({
            ownerId,
            projectId: row.projectId,
            title: body.title,
            context: body.context,
            decision: body.decision,
            reasons: body.reasons,
            alternatives: body.alternatives,
            status: 'approved',
            sourceKind: 'user',
            decidedAt: new Date(),
          })
          .returning({ id: decisions.id });
        if (!created) throw new Error('insert returned nothing');
        await tx.insert(decisionEvents).values({
          decisionId: created.id,
          kind: 'created',
          toStatus: 'approved',
          note: body.note ?? null,
          actorType: 'user',
          actorId: ownerId,
        });
        await tx
          .update(decisions)
          .set({ status: 'superseded', supersededBy: created.id, updatedAt: new Date() })
          .where(eq(decisions.id, id));
        await tx.insert(decisionEvents).values({
          decisionId: id,
          kind: 'status',
          fromStatus: 'approved',
          toStatus: 'superseded',
          note: body.note ?? null,
          actorType: 'user',
          actorId: ownerId,
        });
        return created.id;
      });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'decision.supersede',
        targetType: 'decision',
        targetId: id,
        metadata: { title: row.title, by: newId },
      });
      return one(ownerId, newId);
    },

    /**
     * The project's approved decisions, for prompts: fenced as data, newest first. Empty when
     * there are none, so prompts without decisions stay unchanged.
     */
    async context(ownerId: string, projectId: string): Promise<string> {
      const rows = await db
        .select({
          title: decisions.title,
          decision: decisions.decision,
          reasons: decisions.reasons,
        })
        .from(decisions)
        .where(
          and(
            eq(decisions.ownerId, ownerId),
            eq(decisions.projectId, projectId),
            eq(decisions.status, 'approved'),
          ),
        )
        .orderBy(desc(decisions.decidedAt))
        .limit(DECISIONS_IN_CONTEXT);
      if (rows.length === 0) return '';
      const safe = (t: string) =>
        t.replace(/<\/?project_decisions/gi, (m) => m.replace('<', '&lt;')).slice(0, 600);
      return [
        '<project_decisions>',
        ...rows.map(
          (r) =>
            `- ${safe(r.title)}: ${safe(r.decision)}${r.reasons ? ` (why: ${safe(r.reasons)})` : ''}`,
        ),
        '</project_decisions>',
      ].join('\n');
    },

    /** Tools for agents (M32): read the registry, and propose (never decide). */
    tools: {
      async list(ownerId: string, projectId: string, status?: DecisionStatus): Promise<string> {
        const rows = await db
          .select()
          .from(decisions)
          .where(
            and(
              eq(decisions.ownerId, ownerId),
              eq(decisions.projectId, projectId),
              status ? eq(decisions.status, status) : undefined,
            ),
          )
          .orderBy(desc(decisions.updatedAt))
          .limit(100);
        if (rows.length === 0) return 'This project has no decisions recorded yet.';
        return rows
          .map(
            (r) =>
              `${r.id} · ${r.status} · ${r.title}\n  Decision: ${r.decision}` +
              (r.reasons ? `\n  Why: ${r.reasons}` : '') +
              ((r.alternatives as DecisionAlternative[]).length
                ? `\n  Rejected: ${(r.alternatives as DecisionAlternative[]).map((a) => a.option + (a.reason ? ` (${a.reason})` : '')).join('; ')}`
                : ''),
          )
          .join('\n');
      },

      async propose(
        ownerId: string,
        projectId: string,
        runId: string,
        input: unknown,
      ): Promise<string> {
        const d = await create(
          ownerId,
          projectId,
          { ...(input as object), status: 'proposed' },
          {
            type: 'agent',
            runId,
          },
        );
        await deps.notify?.(ownerId, {
          kind: 'decision_proposed',
          title: d.title,
          body: d.decision,
          link: `/decisions/${d.id}`,
          source: { type: 'decision', id: d.id },
          dedupeKey: `decision:${d.id}`,
        });
        return `Proposed decision ${d.id} ("${d.title}"). The owner will approve or reject it; do not treat it as decided.`;
      },
    },
  };
}
