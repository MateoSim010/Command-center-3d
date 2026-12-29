import { z } from 'zod';

/**
 * Changing the Command Center itself (Phase 9 · M53, TDR 0059). The owner asks for a change; the
 * Developer agent makes it in its own worktree of the Command Center's repository and runs the
 * owner's check there. A small change with a green check merges by the owner's standing rule;
 * anything larger, or riskier, waits for the owner's approval as any merge does.
 */

/** What counts as small. */
export const SELF_LIMITS = { maxFiles: 6, maxLines: 150 } as const;

/**
 * Paths a change may never touch without the owner: the database, dependencies, CI, sign-in,
 * secrets, devices, the local agent, security and deployment.
 */
export const SELF_SENSITIVE: readonly RegExp[] = [
  /^packages\/db\//,
  /(^|\/)package\.json$/,
  /(^|\/)pnpm-(lock|workspace)\.yaml$/,
  /^\.github\//,
  /^apps\/server\/src\/modules\/(auth|secrets|tokens|devices|audit|self)\//,
  /^apps\/server\/src\/http\//,
  /^packages\/security\//,
  /^apps\/agent\//,
  /^apps\/voice\//,
  /(^|\/)\.env/,
  /(^|\/)(Dockerfile|docker-compose[^/]*\.ya?ml)$/,
  /^scripts\//,
  /(^|\/)(CLAUDE|AGENTS)\.md$/,
];

export const SELF_REASONS = [
  'auto_merge_off',
  'no_check',
  'check_not_run',
  'check_failed',
  'check_stale',
  'too_many_files',
  'too_many_lines',
  'sensitive_file',
  'deleted_file',
  'risky',
  'run_not_succeeded',
] as const;
export type SelfReason = (typeof SELF_REASONS)[number];

export const selfDecisionSchema = z.object({
  /** Merged by the owner's rule (small, check green), or waiting for the owner. */
  auto: z.boolean(),
  /** Why it waits for the owner (empty when merged by the rule). */
  reasons: z.array(z.enum(SELF_REASONS)),
});
export type SelfDecision = z.infer<typeof selfDecisionSchema>;

/** Shown with a run that changes the Command Center itself. */
export const runSelfChangeSchema = z.object({ decision: selfDecisionSchema.nullable() });

export function selfChangeDecision(input: {
  autoMerge: boolean;
  check: string | null;
  runSucceeded: boolean;
  files: readonly {
    path: string;
    status: string;
    additions: number | null;
    deletions: number | null;
  }[];
  checks: readonly { name: string; outcome: 'passed' | 'failed' | 'timeout'; stale: boolean }[];
  riskLevel: string;
}): SelfDecision {
  const reasons: SelfReason[] = [];
  if (!input.autoMerge) reasons.push('auto_merge_off');
  if (!input.runSucceeded) reasons.push('run_not_succeeded');
  if (!input.check) reasons.push('no_check');
  else {
    const c = input.checks.find((x) => x.name === input.check);
    if (!c) reasons.push('check_not_run');
    else if (c.outcome !== 'passed') reasons.push('check_failed');
    else if (c.stale) reasons.push('check_stale');
  }
  if (input.files.length > SELF_LIMITS.maxFiles) reasons.push('too_many_files');
  const lines = input.files.reduce(
    (n, f) => n + (f.additions ?? Infinity) + (f.deletions ?? Infinity),
    0,
  );
  if (lines > SELF_LIMITS.maxLines) reasons.push('too_many_lines');
  if (input.files.some((f) => SELF_SENSITIVE.some((re) => re.test(f.path)))) {
    reasons.push('sensitive_file');
  }
  if (input.files.some((f) => f.status.startsWith('D') || f.status.startsWith('R'))) {
    reasons.push('deleted_file');
  }
  if (input.riskLevel === 'high' || input.riskLevel === 'critical') reasons.push('risky');
  return { auto: reasons.length === 0, reasons };
}

// ── Setup ───────────────────────────────────────────────────────────────────────────────────

export const selfConfigSchema = z.object({
  /** The linked repository that holds the Command Center's own code. */
  repositoryId: z.uuid().nullable(),
  /** The check (a task of that folder) that must pass, e.g. "check". */
  check: z.string().min(1).max(48).nullable(),
  /** Small changes with a green check merge without asking. */
  autoMerge: z.boolean(),
});
export type SelfConfig = z.infer<typeof selfConfigSchema>;

export const updateSelfConfigSchema = selfConfigSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const selfRepositorySchema = z.object({
  id: z.uuid(),
  label: z.string(),
  projectId: z.uuid(),
  projectName: z.string(),
  deviceName: z.string(),
  online: z.boolean(),
});

export const selfStatusSchema = z.object({
  config: selfConfigSchema,
  /** The chosen repository, as linked. */
  repository: selfRepositorySchema.nullable(),
  /** Every linked repository, to choose from. */
  repositories: z.array(selfRepositorySchema),
  /** The checks (tasks) the computer allows for the chosen repository's folder. */
  checks: z.array(z.string()),
  /** Ready to take a change, or why not, in plain words. */
  ready: z.boolean(),
  reason: z.string().nullable(),
});
export type SelfStatus = z.infer<typeof selfStatusSchema>;

// ── Asking for a change ─────────────────────────────────────────────────────────────────────

/** A ```change block in a reply: a change to the Command Center the owner asked for. */
export const changeRequestSchema = z.object({
  request: z.string().trim().min(1).max(4000),
  title: z.string().trim().min(1).max(80).optional(),
});
export type ChangeRequest = z.infer<typeof changeRequestSchema>;

export function parseChangeBlock(text: string): ChangeRequest | null {
  try {
    const parsed = changeRequestSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
