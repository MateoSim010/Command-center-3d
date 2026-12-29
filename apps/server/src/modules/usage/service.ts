import {
  type Budget,
  type BudgetState,
  setBudgetRequestSchema,
  type UsageSummary,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, eq, gte, isNull, sql, type SQL } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';

const { usageRecords, budgets, projects } = schema;

export type UsageService = ReturnType<typeof createUsageService>;

export interface UsageInput {
  ownerId: string;
  projectId: string | null;
  /** A chat reply, or (agentRunId) a step of an agent run. */
  conversationId?: string | null;
  messageId?: string | null;
  agentRunId?: string | null;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  estimated: boolean;
}

/** Budgets are per calendar month in UTC. */
export function periodStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function budgetState(
  spent: number,
  b: { monthlyLimitUsd: number; alertThresholdPct: number },
): BudgetState {
  if (spent >= b.monthlyLimitUsd) return 'exceeded';
  if (spent >= (b.monthlyLimitUsd * b.alertThresholdPct) / 100) return 'warning';
  return 'ok';
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * Usage and cost governance (spec §29): records what each reply cost, keeps monthly global and
 * project budgets, warns at a threshold, and enforces hard limits *before* a provider is called
 * so limits are never silently exceeded.
 */
export function createUsageService(deps: { db: Database; audit: AuditService }) {
  const { db, audit } = deps;

  const sumCost = sql<number>`coalesce(sum(${usageRecords.costUsd}), 0)`.mapWith(Number);

  async function spent(ownerId: string, projectId: string | null | undefined): Promise<number> {
    const filters: SQL[] = [
      eq(usageRecords.ownerId, ownerId),
      gte(usageRecords.createdAt, periodStart()),
    ];
    if (projectId) filters.push(eq(usageRecords.projectId, projectId));
    const [row] = await db
      .select({ total: sumCost })
      .from(usageRecords)
      .where(and(...filters));
    return row?.total ?? 0;
  }

  /** The global budget plus the project's budget, if any. */
  async function budgetsInScope(ownerId: string, projectId: string | null) {
    const rows = await db.select().from(budgets).where(eq(budgets.ownerId, ownerId));
    return rows.filter((b) => b.projectId === null || b.projectId === projectId);
  }

  async function withSpend(row: typeof budgets.$inferSelect): Promise<Budget> {
    const s = await spent(row.ownerId, row.projectId);
    return {
      id: row.id,
      projectId: row.projectId,
      monthlyLimitUsd: row.monthlyLimitUsd,
      alertThresholdPct: row.alertThresholdPct,
      hardLimit: row.hardLimit,
      spentUsd: Math.round(s * 1e6) / 1e6,
      state: budgetState(s, row),
    };
  }

  async function assertOwnedProject(ownerId: string, projectId: string) {
    const [p] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
      .limit(1);
    if (!p) throw new AppError(404, 'not_found', 'Project not found');
  }

  return {
    spent,

    /** Throws 402 when a hard budget covering this reply is used up. */
    async assertWithinBudget(ownerId: string, projectId: string | null): Promise<void> {
      for (const b of await budgetsInScope(ownerId, projectId)) {
        if (!b.hardLimit) continue;
        const s = await spent(ownerId, b.projectId);
        if (s >= b.monthlyLimitUsd) {
          const scope = b.projectId ? "This project's" : 'Your';
          throw new AppError(
            402,
            'budget_exceeded',
            `${scope} monthly budget of ${usd(b.monthlyLimitUsd)} is used up (${usd(s)} spent). ` +
              'Raise it in Settings to continue.',
          );
        }
      }
    },

    /** Stores the cost of one reply and audits any budget threshold it crosses. */
    async record(input: UsageInput): Promise<void> {
      if (input.inputTokens === 0 && input.outputTokens === 0) return;
      const inScope = await budgetsInScope(input.ownerId, input.projectId);
      const before = await Promise.all(inScope.map((b) => spent(input.ownerId, b.projectId)));
      await db.insert(usageRecords).values(input);
      for (const [i, b] of inScope.entries()) {
        const prev = budgetState(before[i] ?? 0, b);
        const next = budgetState((before[i] ?? 0) + input.costUsd, b);
        if (next !== prev && next !== 'ok') {
          await audit.record({
            actorType: 'system',
            action: next === 'exceeded' ? 'budget.exceeded' : 'budget.alert',
            targetType: 'budget',
            targetId: b.id,
            ownerId: input.ownerId,
            metadata: {
              projectId: b.projectId,
              limitUsd: b.monthlyLimitUsd,
              thresholdPct: b.alertThresholdPct,
            },
          });
        }
      }
    },

    async summary(ownerId: string): Promise<UsageSummary> {
      const since = periodStart();
      const scope = and(eq(usageRecords.ownerId, ownerId), gte(usageRecords.createdAt, since));
      const agg = {
        costUsd: sumCost,
        inputTokens: sql<number>`coalesce(sum(${usageRecords.inputTokens}), 0)`.mapWith(Number),
        outputTokens: sql<number>`coalesce(sum(${usageRecords.outputTokens}), 0)`.mapWith(Number),
        replies: sql<number>`count(*)`.mapWith(Number),
      };
      const [total] = await db.select(agg).from(usageRecords).where(scope);
      const byModel = await db
        .select({ model: usageRecords.model, ...agg })
        .from(usageRecords)
        .where(scope)
        .groupBy(usageRecords.model)
        .orderBy(sql`2 desc`);
      const byProject = await db
        .select({ projectId: usageRecords.projectId, projectName: projects.name, ...agg })
        .from(usageRecords)
        .leftJoin(projects, eq(projects.id, usageRecords.projectId))
        .where(scope)
        .groupBy(usageRecords.projectId, projects.name)
        .orderBy(sql`3 desc`);
      const [est] = await db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(usageRecords)
        .where(and(scope, eq(usageRecords.estimated, true)));
      const budgetRows = await db.select().from(budgets).where(eq(budgets.ownerId, ownerId));

      return {
        periodStart: since.toISOString(),
        total: total ?? { costUsd: 0, inputTokens: 0, outputTokens: 0, replies: 0 },
        byModel,
        byProject,
        budgets: await Promise.all(budgetRows.map(withSpend)),
        includesEstimates: (est?.n ?? 0) > 0,
      };
    },

    /** Creates or replaces the global budget (projectId null) or a project budget. */
    async setBudget(ownerId: string, projectId: string | null, input: unknown): Promise<Budget> {
      const data = setBudgetRequestSchema.parse(input);
      if (projectId) await assertOwnedProject(ownerId, projectId);
      const scope = projectId
        ? and(eq(budgets.ownerId, ownerId), eq(budgets.projectId, projectId))
        : and(eq(budgets.ownerId, ownerId), isNull(budgets.projectId));
      const row = await db.transaction(async (tx) => {
        const [existing] = await tx.select().from(budgets).where(scope).limit(1);
        const [saved] = existing
          ? await tx
              .update(budgets)
              .set({ ...data, updatedAt: new Date() })
              .where(eq(budgets.id, existing.id))
              .returning()
          : await tx
              .insert(budgets)
              .values({ ownerId, projectId, ...data })
              .returning();
        if (!saved) throw new Error('budget not saved');
        return saved;
      });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'budget.set',
        targetType: 'budget',
        targetId: row.id,
        metadata: { projectId, ...data },
      });
      return withSpend(row);
    },

    async removeBudget(ownerId: string, projectId: string | null): Promise<void> {
      const scope = projectId
        ? and(eq(budgets.ownerId, ownerId), eq(budgets.projectId, projectId))
        : and(eq(budgets.ownerId, ownerId), isNull(budgets.projectId));
      const removed = await db.delete(budgets).where(scope).returning({ id: budgets.id });
      if (removed.length === 0) throw new AppError(404, 'not_found', 'No budget is set');
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'budget.remove',
        targetType: 'budget',
        targetId: removed[0]?.id ?? null,
        metadata: { projectId },
      });
    },
  };
}
