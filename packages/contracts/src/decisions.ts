import { z } from 'zod';

/**
 * Decision Registry (Phase 5 · M32, spec §6.6 long-term project intelligence). A project keeps
 * what it decided, why, and which alternatives were rejected. Approved decisions are never
 * rewritten silently: their content is fixed, and they change only by being superseded by a new
 * decision or deprecated. Agents may only propose; the owner decides.
 */
export const DECISION_STATUSES = [
  'proposed',
  'under_review',
  'approved',
  'rejected',
  'superseded',
  'deprecated',
] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

/** Where a decision may go from each status. Superseded happens only through `supersede`. */
export const DECISION_TRANSITIONS: Record<DecisionStatus, readonly DecisionStatus[]> = {
  proposed: ['under_review', 'approved', 'rejected'],
  under_review: ['proposed', 'approved', 'rejected'],
  approved: ['deprecated'],
  rejected: ['proposed'],
  superseded: [],
  deprecated: [],
};

/** Content can be edited only before a decision is made. */
export const isDecisionEditable = (status: DecisionStatus) =>
  status === 'proposed' || status === 'under_review';

export const decisionAlternativeSchema = z.object({
  option: z.string().trim().min(1).max(300),
  reason: z.string().trim().max(1000).default(''),
});
export type DecisionAlternative = z.infer<typeof decisionAlternativeSchema>;

const content = {
  title: z.string().trim().min(1).max(200),
  context: z.string().trim().max(5000).default(''),
  decision: z.string().trim().min(1).max(5000),
  reasons: z.string().trim().max(5000).default(''),
  alternatives: z.array(decisionAlternativeSchema).max(20).default([]),
};

export const decisionSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  context: z.string(),
  decision: z.string(),
  reasons: z.string(),
  alternatives: z.array(decisionAlternativeSchema),
  status: z.enum(DECISION_STATUSES),
  supersededBy: z.uuid().nullable(),
  /** The decision this one replaced, if any. */
  supersedes: z.uuid().nullable(),
  source: z.object({
    kind: z.enum(['user', 'agent_run']),
    id: z.uuid().nullable(),
  }),
  decidedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Decision = z.infer<typeof decisionSchema>;

export const decisionEventSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['created', 'edited', 'status']),
  fromStatus: z.enum(DECISION_STATUSES).nullable(),
  toStatus: z.enum(DECISION_STATUSES).nullable(),
  /** Edited fields with their earlier values. */
  changes: z.record(z.string(), z.unknown()).nullable(),
  note: z.string().nullable(),
  actorType: z.enum(['user', 'agent']),
  createdAt: z.iso.datetime(),
});
export type DecisionEvent = z.infer<typeof decisionEventSchema>;

export const createDecisionRequestSchema = z.object({
  ...content,
  /** The owner may record a decision already made, or propose one. */
  status: z.enum(['proposed', 'approved']).default('proposed'),
});
export type CreateDecisionRequest = z.input<typeof createDecisionRequestSchema>;

/** Only the fields sent change (no defaults here: a missing field must not be emptied). */
export const updateDecisionRequestSchema = z
  .object({
    title: content.title,
    context: z.string().trim().max(5000),
    decision: content.decision,
    reasons: z.string().trim().max(5000),
    alternatives: z.array(decisionAlternativeSchema).max(20),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateDecisionRequest = z.input<typeof updateDecisionRequestSchema>;

export const decisionStatusRequestSchema = z.object({
  status: z.enum(DECISION_STATUSES).exclude(['superseded']),
  note: z.string().trim().max(1000).optional(),
});

/** Replace an approved decision with a new one; the new one is approved at once. */
export const supersedeDecisionRequestSchema = z.object({
  ...content,
  note: z.string().trim().max(1000).optional(),
});
export type SupersedeDecisionRequest = z.input<typeof supersedeDecisionRequestSchema>;

export const listDecisionsQuerySchema = z.object({
  status: z.enum(DECISION_STATUSES).optional(),
});

export const decisionResponseSchema = z.object({ decision: decisionSchema });
export const listDecisionsResponseSchema = z.object({ decisions: z.array(decisionSchema) });
export const decisionDetailResponseSchema = z.object({
  decision: decisionSchema,
  events: z.array(decisionEventSchema),
});
