import { costUsd, ProviderError } from '@acc/ai';
import {
  assessMergeRisk,
  type CheckEvidence,
  FINDING_SEVERITIES,
  REVIEW_VERDICTS,
  type Review,
  type WorkspaceChanges,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../http/errors.js';
import type { AiService } from '../ai/service.js';
import type { AuditService } from '../audit/service.js';
import type { GitService } from '../git/service.js';
import type { UsageService } from '../usage/service.js';
import type { AgentService } from './service.js';

const { agentRuns, agentRunEvents, approvals, reviews } = schema;

/** Most of a diff the reviewer sees; larger ones are cut (and the cut is reported). */
const MAX_REVIEW_DIFF = 120_000;
const REVIEW_TIME_LIMIT_MS = 3 * 60_000;
const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'delete_file']);

type ReviewRow = typeof reviews.$inferSelect;
type EventRow = Pick<typeof agentRunEvents.$inferSelect, 'tool' | 'input' | 'output' | 'isError'>;

/**
 * What checks (tests) really ran, from the run's own events, in order: the last result per check,
 * and whether files changed after it. A model's claims about tests are never used (spec §28).
 */
export function checkEvidence(events: EventRow[]): CheckEvidence[] {
  const last = new Map<string, { outcome: CheckEvidence['outcome']; at: number }>();
  let lastWrite = -1;
  events.forEach((e, i) => {
    if (!e.tool || e.isError) return;
    if (WRITE_TOOLS.has(e.tool)) lastWrite = i;
    if (e.tool !== 'run_check') return;
    const name = (e.input as { name?: unknown } | null)?.name;
    if (typeof name !== 'string') return;
    const out = e.output ?? '';
    const outcome = out.startsWith('Passed')
      ? 'passed'
      : out.startsWith('Stopped')
        ? 'timeout'
        : 'failed';
    last.set(name, { outcome, at: i });
  });
  return [...last].map(([name, c]) => ({ name, outcome: c.outcome, stale: lastWrite > c.at }));
}

function toReview(r: ReviewRow): Review {
  return {
    id: r.id,
    runId: r.runId,
    status: r.status,
    verdict: r.verdict,
    summary: r.summary,
    findings: r.findings as Review['findings'],
    requirements: r.requirements as Review['requirements'],
    risks: r.risks,
    limitations: r.limitations,
    checks: r.checks as Review['checks'],
    model: r.model,
    costUsd: r.costUsd,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}

export async function latestReview(db: Database, runId: string): Promise<Review | null> {
  const [row] = await db
    .select()
    .from(reviews)
    .where(eq(reviews.runId, runId))
    .orderBy(desc(reviews.createdAt))
    .limit(1);
  return row ? toReview(row) : null;
}

/** What the reviewer must hand back: one tool call, validated like any model output. */
const verdictSchema = z.object({
  verdict: z
    .enum(REVIEW_VERDICTS)
    .describe(
      'approve: safe to merge as is; request_changes: fixable problems; reject: do not merge',
    ),
  summary: z.string().min(1).max(2000).describe('Your conclusion in two or three sentences'),
  requirements: z
    .array(
      z.object({
        requirement: z.string().min(1).max(500),
        met: z.enum(['yes', 'partly', 'no']),
        note: z.string().max(1000).nullable().optional(),
      }),
    )
    .max(20)
    .describe('Each requirement of the task, and whether the work meets it'),
  findings: z
    .array(
      z.object({
        severity: z.enum(FINDING_SEVERITIES),
        file: z.string().max(1000).nullable().optional(),
        text: z.string().min(1).max(2000),
      }),
    )
    .max(30)
    .describe('Problems you found, with evidence from the diff; empty when there are none'),
  risks: z.array(z.string().min(1).max(500)).max(10).describe('Risks that remain after merging'),
  limitations: z
    .array(z.string().min(1).max(500))
    .max(10)
    .describe('What you could not verify, for example code you could not see'),
});

function reviewTool() {
  const inputSchema = z.toJSONSchema(verdictSchema) as Record<string, unknown>;
  delete inputSchema.$schema;
  return {
    name: 'submit_review',
    description: 'Submit your independent review of the work.',
    inputSchema,
  };
}

const SYSTEM = [
  'You are an independent reviewer. Another AI agent did the work below; you did not see how,',
  'and you must not trust its own description of it. Judge only from the task and the evidence:',
  'the diff, and the check results the system measured itself. Look for bugs, missing parts of',
  'the task, security problems, regressions and changes outside the task. Disagree when the',
  'evidence says so; do not soften a finding to be agreeable. Report a test as passing only if',
  'the measured check results say so. Write in the language of the task. Call submit_review once.',
].join('\n');

export type ReviewService = ReturnType<typeof createReviewService>;

/**
 * Independent review (Phase 3 · M15, spec §8.5, §28). A separate model call, without the author's
 * transcript, judges a run's work and writes its quality report. Every proposed merge is reviewed
 * automatically; the owner can review any finished run again. The review feeds the merge's risk.
 */
export function createReviewService(deps: {
  db: Database;
  audit: AuditService;
  ai: AiService;
  usage: UsageService;
  agents: Pick<AgentService, 'onRunSettled'>;
  git: Pick<GitService, 'updateRisk'>;
  log: FastifyBaseLogger;
}) {
  const { db, audit, ai, usage } = deps;
  const active = new Set<AbortController>();

  /** A pending merge's risk, from its changes, checks and latest review. */
  async function refreshRisk(
    run: typeof agentRuns.$inferSelect,
    checks: CheckEvidence[],
    /** The review as it is about to be stored, so the risk is updated before it shows as done. */
    finishing?: Partial<Pick<typeof reviews.$inferInsert, 'status' | 'verdict' | 'findings'>>,
  ) {
    if (!run.approvalId || !run.workspaceChanges) return;
    const changes = run.workspaceChanges as WorkspaceChanges;
    const review = finishing
      ? {
          status: finishing.status ?? 'failed',
          verdict: finishing.verdict ?? null,
          findings: (finishing.findings ?? []) as NonNullable<
            Awaited<ReturnType<typeof latestReview>>
          >['findings'],
        }
      : await latestReview(db, run.id);
    await deps.git.updateRisk(
      run.ownerId,
      run.approvalId,
      assessMergeRisk({
        files: changes.files,
        truncated: changes.truncated,
        checks,
        review: review && {
          status: review.status,
          verdict: review.verdict,
          findings: review.findings,
        },
      }),
    );
  }

  async function perform(
    run: typeof agentRuns.$inferSelect,
    reviewId: string,
    checks: CheckEvidence[],
    controller: AbortController,
  ) {
    const finish = async (set: Partial<typeof reviews.$inferInsert>) => {
      // Risk first: whoever sees the review finished also sees the risk it led to.
      await refreshRisk(run, checks, set);
      await db
        .update(reviews)
        .set({ ...set, finishedAt: new Date() })
        .where(eq(reviews.id, reviewId));
      await audit.record({
        actorType: 'system',
        actorId: null,
        ownerId: run.ownerId,
        action: 'review.finish',
        targetType: 'agent_run',
        targetId: run.id,
        metadata: { status: set.status, verdict: set.verdict ?? null },
      });
    };
    try {
      const changes = run.workspaceChanges as WorkspaceChanges | null;
      const diff = changes?.patch ?? '';
      const evidence = checks.length
        ? checks
            .map(
              (c) =>
                `- ${c.name}: ${c.outcome}${c.stale ? ' (files changed after it ran, so it did not test the final version)' : ''}`,
            )
            .join('\n')
        : '- No check ran.';
      const content = [
        '# Task given to the agent',
        run.task,
        '',
        '# The agent’s own account of its work (unverified)',
        (run.result ?? run.error ?? '(none)').slice(0, 8000),
        '',
        '# Check results measured by the system',
        evidence,
        ...(changes
          ? [
              '',
              `# Changed files (${changes.files.length})`,
              ...changes.files.map((f) => `- ${f.status} ${f.path}`),
              '',
              '# Diff',
              diff.slice(0, MAX_REVIEW_DIFF),
              ...(changes.truncated || diff.length > MAX_REVIEW_DIFF
                ? ['', '(The diff was cut: you did not see all of it. Say so in limitations.)']
                : []),
            ]
          : ['', '# No code changes: review the answer against the task.']),
      ].join('\n');

      const route = await ai.route(run.ownerId, {
        turns: [{ role: 'user', content: run.task }],
        minTier: 'balanced',
        minTierReason: 'independent review of an agent’s work',
      });
      const driver = route.adapter.agent;
      if (!driver) throw new AppError(400, 'agent_unsupported', 'This model cannot review');
      await usage.assertWithinBudget(run.ownerId, run.projectId);
      const timer = setTimeout(() => controller.abort('time'), REVIEW_TIME_LIMIT_MS);
      const turn = await driver
        .turn({
          apiKey: route.apiKey,
          model: route.model.id,
          system: SYSTEM,
          tools: [reviewTool()],
          transcript: driver.start(content),
          signal: controller.signal,
        })
        .finally(() => clearTimeout(timer));
      const cost = costUsd(route.model, turn.usage);
      await usage.record({
        ownerId: run.ownerId,
        projectId: run.projectId,
        provider: route.adapter.id,
        model: turn.model,
        inputTokens:
          turn.usage.inputTokens +
          turn.usage.cacheReadInputTokens +
          turn.usage.cacheCreationInputTokens,
        outputTokens: turn.usage.outputTokens,
        costUsd: cost,
        estimated: false,
      });
      const call =
        turn.stop === 'tool_use' ? turn.calls.find((c) => c.name === 'submit_review') : undefined;
      const parsed = verdictSchema.safeParse(call?.input);
      if (!parsed.success) {
        await finish({
          status: 'failed',
          model: route.model.id,
          costUsd: cost,
          error: 'The reviewer did not hand in a usable review. Review again.',
        });
        return;
      }
      const v = parsed.data;
      await finish({
        status: 'done',
        model: route.model.id,
        costUsd: cost,
        verdict: v.verdict,
        summary: v.summary,
        requirements: v.requirements.map((r) => ({ ...r, note: r.note ?? null })),
        findings: v.findings.map((f) => ({ ...f, file: f.file ?? null })),
        risks: v.risks,
        limitations: v.limitations,
      });
    } catch (err) {
      // The server is stopping: the review stays "running" and is marked interrupted on start.
      if (controller.signal.reason === 'shutdown') return;
      const error = controller.signal.aborted
        ? `The review took longer than ${REVIEW_TIME_LIMIT_MS / 60_000} minutes.`
        : err instanceof ProviderError || err instanceof AppError
          ? err.message
          : 'The review failed unexpectedly.';
      if (!(err instanceof ProviderError || err instanceof AppError)) {
        deps.log.error({ err, runId: run.id }, 'review failed');
      }
      await finish({ status: 'failed', error });
    }
  }

  async function start(ownerId: string, runId: string, by: 'user' | 'system'): Promise<Review> {
    const [run] = await db
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.id, runId), eq(agentRuns.ownerId, ownerId)))
      .limit(1);
    if (!run) throw new AppError(404, 'not_found', 'Run not found');
    if (run.status === 'running' || run.workspaceState === 'active') {
      throw new AppError(409, 'run_active', 'The run is still working: review it when it ends');
    }
    if (!run.result && !run.workspaceChanges) {
      throw new AppError(409, 'nothing_to_review', 'This run left no answer or changes to review');
    }
    const latest = await latestReview(db, runId);
    if (latest?.status === 'running') {
      throw new AppError(409, 'review_running', 'A review of this run is already running');
    }
    const events = await db
      .select({
        tool: agentRunEvents.tool,
        input: agentRunEvents.input,
        output: agentRunEvents.output,
        isError: agentRunEvents.isError,
      })
      .from(agentRunEvents)
      .where(eq(agentRunEvents.runId, runId))
      .orderBy(agentRunEvents.seq);
    const checks = checkEvidence(events);
    const [row] = await db
      .insert(reviews)
      .values({ ownerId, runId, status: 'running', checks })
      .returning();
    if (!row) throw new Error('insert returned nothing');
    await audit.record({
      actorType: by,
      actorId: by === 'user' ? ownerId : null,
      ownerId,
      action: 'review.start',
      targetType: 'agent_run',
      targetId: runId,
      metadata: { agent: run.agentName },
    });
    await refreshRisk(run, checks);
    const controller = new AbortController();
    active.add(controller);
    void perform(run, row.id, checks, controller)
      .catch((err: unknown) => deps.log.error({ err, runId }, 'could not record a review'))
      .finally(() => active.delete(controller));
    return toReview(row);
  }

  // Every proposed merge gets an independent review (and so an up-to-date risk).
  deps.agents.onRunSettled((settled) => {
    void (async () => {
      const [run] = await db
        .select({ state: agentRuns.workspaceState, approval: approvals.status })
        .from(agentRuns)
        .leftJoin(approvals, eq(approvals.id, agentRuns.approvalId))
        .where(eq(agentRuns.id, settled.id))
        .limit(1);
      if (run?.state === 'review' && run.approval === 'pending') {
        await start(settled.ownerId, settled.id, 'system');
      }
    })().catch((err: unknown) =>
      deps.log.error({ err, runId: settled.id }, 'could not start the review of a merge'),
    );
  });

  return {
    /** The owner asks for a (new) review of a finished run. */
    request: (ownerId: string, runId: string) => start(ownerId, runId, 'user'),

    /** Ends reviews in this process (server shutdown); they are marked on start. */
    shutdown() {
      for (const controller of active) controller.abort('shutdown');
    },
  };
}

/** After a restart, reviews that were running cannot finish: mark them. */
export async function recoverInterruptedReviews(db: Database): Promise<number> {
  const rows = await db
    .update(reviews)
    .set({
      status: 'failed',
      error: 'Interrupted because the server restarted. Review again.',
      finishedAt: new Date(),
    })
    .where(eq(reviews.status, 'running'))
    .returning({ id: reviews.id });
  return rows.length;
}
