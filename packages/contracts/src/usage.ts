import { z } from 'zod';

/** Budget state: below the alert threshold, at/over it, or at/over the limit. */
export const budgetStateSchema = z.enum(['ok', 'warning', 'exceeded']);
export type BudgetState = z.infer<typeof budgetStateSchema>;

export const budgetSchema = z.object({
  id: z.uuid(),
  /** null = global budget across all projects and the inbox. */
  projectId: z.uuid().nullable(),
  monthlyLimitUsd: z.number(),
  alertThresholdPct: z.number().int(),
  hardLimit: z.boolean(),
  /** Spent this calendar month (UTC) within the budget's scope. */
  spentUsd: z.number(),
  state: budgetStateSchema,
});
export type Budget = z.infer<typeof budgetSchema>;

export const setBudgetRequestSchema = z.object({
  monthlyLimitUsd: z.number().positive().max(1_000_000),
  alertThresholdPct: z.number().int().min(1).max(100).default(80),
  hardLimit: z.boolean().default(true),
});
export type SetBudgetRequest = z.input<typeof setBudgetRequestSchema>;
export const budgetResponseSchema = z.object({ budget: budgetSchema });

const spendRowSchema = z.object({
  costUsd: z.number(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  replies: z.number().int(),
});

export const usageSummarySchema = z.object({
  /** Start of the current period (first day of the month, UTC). */
  periodStart: z.iso.datetime(),
  total: spendRowSchema,
  byModel: z.array(spendRowSchema.extend({ model: z.string() })),
  byProject: z.array(
    spendRowSchema.extend({ projectId: z.uuid().nullable(), projectName: z.string().nullable() }),
  ),
  budgets: z.array(budgetSchema),
  /** True when some costs were estimated (stopped or failed replies). */
  includesEstimates: z.boolean(),
});
export type UsageSummary = z.infer<typeof usageSummarySchema>;
export const usageSummaryResponseSchema = z.object({ usage: usageSummarySchema });
