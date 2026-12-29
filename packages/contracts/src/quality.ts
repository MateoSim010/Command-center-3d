import { z } from 'zod';

/**
 * Quality and risk (Phase 3 · M15, spec §8.5, §8.6, §9.1, §28): every approval carries a risk level
 * with its reasons; an agent's code changes get an independent review; the owner rates runs.
 * Nothing is approved automatically: risk decides how much confirmation an approval needs.
 */

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const RISK_REASONS = {
  /** Only changes the computer's checkout and is easy to undo. */
  local_only: 'low',
  /** Brings in changes others made. */
  brings_remote_changes: 'medium',
  /** Records a commit in the history. */
  records_history: 'medium',
  /** Runs a command on the computer. */
  runs_command: 'medium',
  /** Changes the branch you work on. */
  changes_your_branch: 'medium',
  /** No check (test) ran on the final changes. */
  no_checks: 'medium',
  /** The independent review has not finished. */
  review_pending: 'medium',
  /** Sends commits to a remote: others see them and they are hard to take back. */
  leaves_computer: 'high',
  /** Code that has not run before runs on the computer, with the owner's permissions. */
  new_code: 'high',
  /** The code starts programs, deletes files or uses paths outside the repository. */
  sensitive_code: 'high',
  /** Many files or lines change. */
  many_changes: 'high',
  /** Files are deleted. */
  deletes_files: 'high',
  /** Dependency manifests or lock files change. */
  dependency_files: 'high',
  /** Build, deployment, container or database migration files change. */
  runtime_files: 'high',
  /** Files about authentication, permissions, secrets or encryption change. */
  security_files: 'high',
  /** A check failed, or did not finish, on the final changes. */
  checks_failed: 'high',
  /** The diff was too large to show completely. */
  diff_truncated: 'high',
  /** The review asks for changes. */
  review_changes_requested: 'high',
  /** The review advises against merging. */
  review_rejected: 'high',
  /** CI pipelines or Git hooks change: code that runs automatically, often with secrets. */
  automation_files: 'critical',
  /** The review found a critical problem. */
  review_critical: 'critical',
  /** The code runs generated or hidden code, or contains what looks like a secret. */
  suspicious_code: 'critical',
} as const satisfies Record<string, RiskLevel>;
export type RiskReasonCode = keyof typeof RISK_REASONS;

export const riskReasonSchema = z.object({
  code: z.enum(Object.keys(RISK_REASONS) as [RiskReasonCode, ...RiskReasonCode[]]),
  level: z.enum(RISK_LEVELS),
  /** For example the files concerned, or a count. */
  detail: z.string().nullable(),
});
export type RiskReason = z.infer<typeof riskReasonSchema>;

export const riskSchema = z.object({
  level: z.enum(RISK_LEVELS),
  reasons: z.array(riskReasonSchema),
});
export type Risk = z.infer<typeof riskSchema>;

/**
 * What approving needs at each level: low and medium a click; high an explicit acknowledgement;
 * critical typing the repository's name.
 */
export const approveRequestSchema = z
  .object({
    acknowledged: z.boolean().optional(),
    confirmText: z.string().max(200).optional(),
  })
  .default({});
export type ApproveRequest = z.input<typeof approveRequestSchema>;

// ── Assessment ─────────────────────────────────────────────────────────────────────────────

const rank = (l: RiskLevel) => RISK_LEVELS.indexOf(l);
export const maxRisk = (levels: RiskLevel[]): RiskLevel =>
  levels.reduce<RiskLevel>((a, b) => (rank(b) > rank(a) ? b : a), 'low');

const AUTOMATION = [
  /(^|\/)\.github\/workflows\//,
  /(^|\/)\.gitlab-ci\.ya?ml$/,
  /(^|\/)\.circleci\//,
  /(^|\/)azure-pipelines\.ya?ml$/,
  /(^|\/)Jenkinsfile$/,
  /(^|\/)\.husky\//,
  /(^|\/)\.githooks\//,
  /(^|\/)\.pre-commit-config\.ya?ml$/,
];
const DEPENDENCIES = [
  /(^|\/)package\.json$/,
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?)$/,
  /(^|\/)requirements[^/]*\.txt$/,
  /(^|\/)(pyproject\.toml|poetry\.lock|Pipfile(\.lock)?|uv\.lock)$/,
  /(^|\/)(Cargo\.(toml|lock)|go\.(mod|sum)|Gemfile(\.lock)?|composer\.(json|lock))$/,
  /(^|\/)(pom\.xml|build\.gradle(\.kts)?|.*\.csproj)$/,
];
const RUNTIME = [
  /(^|\/)Dockerfile[^/]*$/,
  /(^|\/)(docker-)?compose[^/]*\.ya?ml$/,
  /(^|\/)(migrations?|infra|terraform|k8s|helm|deploy(ment)?)\//,
  /\.(tf|sql)$/,
  /(^|\/)(vercel|netlify|fly|render)\.(json|toml|ya?ml)$/,
  /(^|\/)Makefile$/,
];
const SECURITY = [/(auth|permission|secret|crypto|security|password|token|session|csrf|oauth)/i];

const matching = (paths: string[], patterns: RegExp[]) =>
  paths.filter((p) => patterns.some((re) => re.test(p)));
const list = (paths: string[]) =>
  paths.length > 3 ? `${paths.slice(0, 3).join(', ')} +${paths.length - 3}` : paths.join(', ');

export interface CheckEvidence {
  name: string;
  /** The last time it ran in the run. */
  outcome: 'passed' | 'failed' | 'timeout';
  /** Files were changed after it ran, so it did not test the final changes. */
  stale: boolean;
}

export interface MergeRiskInput {
  files: { path: string; status: string; additions: number | null; deletions: number | null }[];
  truncated: boolean;
  checks: CheckEvidence[];
  review: {
    status: 'running' | 'done' | 'failed';
    verdict: 'approve' | 'request_changes' | 'reject' | null;
    findings: { severity: 'info' | 'minor' | 'major' | 'critical' }[];
  } | null;
}

export const MANY_FILES = 20;
export const MANY_LINES = 500;

function reason(code: RiskReasonCode, detail: string | null = null): RiskReason {
  return { code, level: RISK_REASONS[code], detail };
}

function assessed(reasons: RiskReason[]): Risk {
  return { level: maxRisk(reasons.map((r) => r.level)), reasons };
}

/** Risk of a merge of an agent's changes: what changed, what was tested, what the review found. */
export function assessMergeRisk(input: MergeRiskInput): Risk {
  const paths = input.files.map((f) => f.path);
  const reasons = [reason('changes_your_branch')];
  const lines = input.files.reduce((n, f) => n + (f.additions ?? 0) + (f.deletions ?? 0), 0);
  if (input.files.length > MANY_FILES || lines > MANY_LINES) {
    reasons.push(reason('many_changes', `${input.files.length} files, ${lines} lines`));
  }
  const deleted = input.files.filter((f) => f.status.startsWith('D')).map((f) => f.path);
  if (deleted.length) reasons.push(reason('deletes_files', list(deleted)));
  for (const [code, patterns] of [
    ['automation_files', AUTOMATION],
    ['dependency_files', DEPENDENCIES],
    ['runtime_files', RUNTIME],
    ['security_files', SECURITY],
  ] as const) {
    const hit = matching(paths, patterns);
    if (hit.length) reasons.push(reason(code, list(hit)));
  }
  if (input.truncated) reasons.push(reason('diff_truncated'));

  const final = input.checks.filter((c) => !c.stale);
  const failed = final.filter((c) => c.outcome !== 'passed').map((c) => c.name);
  if (failed.length) reasons.push(reason('checks_failed', failed.join(', ')));
  else if (final.length === 0) reasons.push(reason('no_checks'));

  const review = input.review;
  if (!review || review.status !== 'done') {
    reasons.push(reason('review_pending', review?.status === 'failed' ? 'failed' : null));
  } else {
    if (review.findings.some((f) => f.severity === 'critical')) {
      reasons.push(reason('review_critical'));
    }
    if (review.verdict === 'reject') reasons.push(reason('review_rejected'));
    if (review.verdict === 'request_changes') reasons.push(reason('review_changes_requested'));
  }
  return assessed(reasons);
}

/** Risk of the owner's own Git and task requests (M9). Pushes are never forced. */
export function assessRequestRisk(
  kind: 'git.commit' | 'git.switch' | 'git.pull' | 'git.push' | 'task.run' | 'workflow.approve',
): Risk {
  switch (kind) {
    case 'git.switch':
      return assessed([reason('local_only')]);
    case 'git.pull':
      return assessed([reason('brings_remote_changes')]);
    case 'git.commit':
      return assessed([reason('records_history')]);
    case 'task.run':
      return assessed([reason('runs_command')]);
    case 'git.push':
      return assessed([reason('leaves_computer')]);
    case 'workflow.approve':
      return assessed([reason('new_code')]);
  }
}

// ── Independent review ─────────────────────────────────────────────────────────────────────

export const REVIEW_VERDICTS = ['approve', 'request_changes', 'reject'] as const;
export const FINDING_SEVERITIES = ['info', 'minor', 'major', 'critical'] as const;

export const reviewFindingSchema = z.object({
  severity: z.enum(FINDING_SEVERITIES),
  file: z.string().nullable(),
  text: z.string(),
});
export type ReviewFinding = z.infer<typeof reviewFindingSchema>;

export const reviewRequirementSchema = z.object({
  requirement: z.string(),
  met: z.enum(['yes', 'partly', 'no']),
  note: z.string().nullable(),
});

export const checkEvidenceSchema = z.object({
  name: z.string(),
  outcome: z.enum(['passed', 'failed', 'timeout']),
  stale: z.boolean(),
});

/**
 * The quality report of a run (spec §28): the reviewer's findings, plus test evidence taken from
 * what actually ran, never from what a model says.
 */
export const reviewSchema = z.object({
  id: z.uuid(),
  runId: z.uuid(),
  status: z.enum(['running', 'done', 'failed']),
  verdict: z.enum(REVIEW_VERDICTS).nullable(),
  summary: z.string().nullable(),
  findings: z.array(reviewFindingSchema),
  requirements: z.array(reviewRequirementSchema),
  risks: z.array(z.string()),
  limitations: z.array(z.string()),
  checks: z.array(checkEvidenceSchema),
  model: z.string().nullable(),
  costUsd: z.number(),
  error: z.string().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type Review = z.infer<typeof reviewSchema>;
export const reviewResponseSchema = z.object({ review: reviewSchema });

// ── Feedback and performance ───────────────────────────────────────────────────────────────

export const runFeedbackRequestSchema = z.object({
  /** null takes the rating back. */
  rating: z.enum(['up', 'down']).nullable(),
  note: z.string().trim().max(1000).optional(),
});
export type RunFeedbackRequest = z.input<typeof runFeedbackRequestSchema>;

/** How an agent has done (spec §8.6): facts, not one opaque score. */
export const agentPerformanceSchema = z.object({
  runs: z.number().int(),
  succeeded: z.number().int(),
  /** Failed, stopped or interrupted. */
  unsuccessful: z.number().int(),
  costUsd: z.number(),
  avgCostUsd: z.number().nullable(),
  avgDurationSec: z.number().nullable(),
  /** Code changes proposed, merged by the owner, and discarded or failed. */
  merges: z.object({
    proposed: z.number().int(),
    merged: z.number().int(),
    declined: z.number().int(),
  }),
  /** Independent reviews of its work by verdict. */
  reviews: z.object({
    approve: z.number().int(),
    requestChanges: z.number().int(),
    reject: z.number().int(),
  }),
  feedback: z.object({ up: z.number().int(), down: z.number().int() }),
});
export type AgentPerformance = z.infer<typeof agentPerformanceSchema>;

/**
 * Risk of approving a workflow version (M16, M19): new code always, raised by what the security
 * inspection found in it.
 */
export function assessWorkflowRisk(
  findings: readonly { code: string; severity: 'info' | 'warning' | 'danger' }[],
): Risk {
  const reasons = [reason('new_code')];
  const of = (severity: 'warning' | 'danger') =>
    findings.filter((f) => f.severity === severity).map((f) => f.code);
  if (of('warning').length) reasons.push(reason('sensitive_code', of('warning').join(', ')));
  if (of('danger').length) reasons.push(reason('suspicious_code', of('danger').join(', ')));
  return assessed(reasons);
}
