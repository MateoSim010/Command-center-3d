import { z } from 'zod';

/**
 * Project intelligence (Phase 5 · M22): one overview of a project, from what the Command Center
 * already knows. No AI: every number is counted, every item links to where it can be handled.
 */

export const ATTENTION_KINDS = [
  /** An approval in this project waits for the owner. */
  'approval',
  /** A decision was proposed (by an agent or the owner) and waits to be decided (M32). */
  'proposed_decision',
  /** An agent run failed in the last 7 days. */
  'failed_run',
  /** A workflow's latest run failed (last 7 days). */
  'failed_workflow',
  /** Notes could not be synced, or only partly. */
  'sync_error',
  /** Notes were last synced more than 7 days ago. */
  'stale_knowledge',
] as const;

export const attentionItemSchema = z.object({
  kind: z.enum(ATTENTION_KINDS),
  /** The approval, run, workflow run or linked folder. */
  id: z.uuid(),
  title: z.string(),
  at: z.iso.datetime().nullable(),
});
export type AttentionItem = z.infer<typeof attentionItemSchema>;

export const projectOverviewSchema = z.object({
  attention: z.array(attentionItemSchema),
  work: z.object({
    runsRunning: z.number().int(),
    runsSucceeded7d: z.number().int(),
    runsFailed7d: z.number().int(),
    plansActive: z.number().int(),
    workflowRuns7d: z.number().int(),
    workflowFailures7d: z.number().int(),
  }),
  knowledge: z.object({
    folders: z.number().int(),
    repositories: z.number().int(),
    notes: z.number().int(),
    lastSyncedAt: z.iso.datetime().nullable(),
  }),
  /** This calendar month (UTC), AI only: running workflows costs no AI. */
  costs: z.object({
    since: z.iso.datetime(),
    chatsUsd: z.number(),
    agentsUsd: z.number(),
    /** Planning, reviews and writing workflows. */
    otherUsd: z.number(),
    totalUsd: z.number(),
  }),
});
export type ProjectOverview = z.infer<typeof projectOverviewSchema>;
