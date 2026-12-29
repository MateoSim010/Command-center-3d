import { z } from 'zod';
import { agentRunSchema } from './agents.js';

/**
 * Orchestration (Phase 3 · M14, spec §8.2): a goal becomes a plan of steps, each one task for
 * one agent. Nothing runs before the owner approves the plan. Steps run as soon as the steps
 * they depend on are done, so independent steps run in parallel. A step after a step that
 * changed code waits until those changes are merged, so it builds on approved work.
 */

export const MAX_PLAN_STEPS = 8;

export const PLAN_STATUSES = [
  /** The orchestrator is drafting the plan. */
  'planning',
  /** Waiting for the owner to approve (or edit) it. */
  'draft',
  'running',
  'succeeded',
  /** Some steps failed or were skipped. */
  'failed',
  'canceled',
] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const STEP_STATUSES = [
  /** Not started: waiting for approval, earlier steps, or a free slot. */
  'waiting',
  'running',
  /** The run finished with changes that wait for the owner's merge decision. */
  'review',
  'succeeded',
  'failed',
  /** Not run because a step it depends on did not succeed. */
  'skipped',
  'canceled',
] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const planStepInputSchema = z.object({
  title: z.string().trim().min(1).max(120),
  agentId: z.uuid(),
  task: z.string().trim().min(1).max(20_000),
  /** Positions (0-based) of earlier steps this one needs. */
  dependsOn: z.array(z.number().int().min(0)).max(MAX_PLAN_STEPS).default([]),
});
export type PlanStepInput = z.input<typeof planStepInputSchema>;

/** Steps may only depend on earlier steps: the plan can never contain a cycle. */
export const planStepsSchema = z
  .array(planStepInputSchema)
  .min(1)
  .max(MAX_PLAN_STEPS)
  .superRefine((steps, ctx) => {
    steps.forEach((s, i) => {
      if (s.dependsOn.some((d) => d >= i)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'dependsOn'],
          message: 'A step can only depend on earlier steps',
        });
      }
    });
  });

export const createPlanRequestSchema = z.object({
  projectId: z.uuid(),
  goal: z.string().trim().min(1).max(20_000),
  /** The repository that agents changing files may work in. */
  repositoryId: z.uuid().optional(),
});
export type CreatePlanRequest = z.input<typeof createPlanRequestSchema>;

export const updatePlanStepsRequestSchema = z.object({ steps: planStepsSchema });
export type UpdatePlanStepsRequest = z.input<typeof updatePlanStepsRequestSchema>;

export const planStepSchema = z.object({
  id: z.uuid(),
  position: z.number().int(),
  title: z.string(),
  agentId: z.uuid().nullable(),
  agentName: z.string(),
  task: z.string(),
  dependsOn: z.array(z.number().int()),
  status: z.enum(STEP_STATUSES),
  /** Why it was skipped or could not start. */
  note: z.string().nullable(),
  run: agentRunSchema.nullable(),
});
export type PlanStep = z.infer<typeof planStepSchema>;

export const planSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid().nullable(),
  projectName: z.string().nullable(),
  repositoryId: z.uuid().nullable(),
  goal: z.string(),
  /** The orchestrator's summary of its approach. */
  summary: z.string().nullable(),
  status: z.enum(PLAN_STATUSES),
  error: z.string().nullable(),
  /** Model and cost of drafting the plan (the steps' runs have their own). */
  model: z.string().nullable(),
  planningCostUsd: z.number(),
  createdAt: z.iso.datetime(),
  approvedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
});
export type Plan = z.infer<typeof planSchema>;

export const planResponseSchema = z.object({ plan: planSchema });
export const planDetailResponseSchema = z.object({
  plan: planSchema,
  steps: z.array(planStepSchema),
});
export type PlanDetail = z.infer<typeof planDetailResponseSchema>;
export const listPlansResponseSchema = z.object({ plans: z.array(planSchema) });
