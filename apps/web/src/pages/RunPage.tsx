import type { AgentRun, RunEvent } from '@acc/contracts';
import { Markdown } from '../components/Markdown.js';
import { SaveResult } from '../components/SaveResult.js';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  GitMerge,
  MessageSquareText,
  Square,
  Wrench,
} from 'lucide-react';
import { Link, useParams } from 'react-router';
import { agentKeys, useRun, useStopRun } from '../api/agents.js';
import { useDesktopSessions } from '../api/desktop.js';
import { useApproval } from '../api/git.js';
import { RunStatusBadge, TOOL_LABEL } from '../components/agents.js';
import { StatusBadge } from '../components/Approvals.js';
import { DesktopPanel } from '../components/DesktopPanel.js';
import { IntegrationCalls } from '../components/IntegrationCalls.js';
import { PatchView } from '../components/diff.js';
import {
  ApproveControls,
  FeedbackControls,
  ReviewCard,
  RiskBadge,
  RiskReasons,
} from '../components/quality.js';
import { Button, Card, FormError } from '../components/ui.js';
import { formatUsd, relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { AGENT_TOOLS, type AgentTool } from '@acc/contracts';

const isTool = (name: string | null): name is AgentTool =>
  name !== null && (AGENT_TOOLS as readonly string[]).includes(name);

/** One step of the timeline: what the agent said, which tool it used and what came back. */
function Event({ event }: { event: RunEvent }) {
  const t = useT();
  if (event.kind === 'tool') {
    return (
      <li className="flex gap-3" data-testid="run-event">
        <Wrench
          className={`mt-0.5 size-4 shrink-0 ${event.isError ? 'text-danger' : 'text-muted'}`}
          aria-hidden
        />
        <details className="min-w-0 flex-1 text-sm">
          <summary className="cursor-pointer">
            {isTool(event.tool) ? t(TOOL_LABEL[event.tool]) : event.tool}
            <span className="ml-2 font-mono text-xs text-faint">{event.tool}</span>
            {event.isError && (
              <span className="ml-2 text-xs text-danger">{t('runs.toolError')}</span>
            )}
            {event.durationMs !== null && (
              <span className="ml-2 text-xs text-faint">{event.durationMs} ms</span>
            )}
          </summary>
          {event.input !== undefined && (
            <pre className="mt-2 overflow-auto rounded-lg border border-line bg-bg p-2 font-mono text-xs">
              {JSON.stringify(event.input, null, 2)}
            </pre>
          )}
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-bg p-2 font-mono text-xs">
            {event.output}
          </pre>
        </details>
      </li>
    );
  }
  const Icon =
    event.kind === 'answer'
      ? CheckCircle2
      : event.kind === 'error'
        ? AlertTriangle
        : MessageSquareText;
  return (
    <li className="flex gap-3" data-testid="run-event">
      <Icon
        className={`mt-0.5 size-4 shrink-0 ${
          event.kind === 'answer'
            ? 'text-ok'
            : event.kind === 'error'
              ? 'text-danger'
              : 'text-muted'
        }`}
        aria-hidden
      />
      {event.kind === 'answer' ? (
        <Markdown text={event.text ?? ''} className="flex-1 text-sm" />
      ) : (
        <p
          className={`min-w-0 flex-1 whitespace-pre-wrap text-sm ${event.kind === 'note' ? 'text-muted' : ''} ${
            event.kind === 'error' ? 'text-danger' : ''
          }`}
        >
          {event.text}
        </p>
      )}
    </li>
  );
}

/**
 * What a run changed in its own worktree, and the owner's decision: merge into their branch, or
 * discard. Nothing reaches the owner's working copy before they approve.
 */
function ChangesCard({ run }: { run: AgentRun }) {
  const t = useT();
  const qc = useQueryClient();
  const ws = run.workspace;
  const approval = useApproval(ws?.approvalStatus === 'pending' ? ws.approvalId : null);
  if (!ws) return null;
  const changes = ws.changes;

  return (
    <div data-testid="run-changes">
      <Card>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-medium">{t('runs.changes')}</h2>
            <p className="mt-1 text-sm text-muted">
              {t('runs.changesIn', { repo: ws.repositoryLabel ?? '—', branch: ws.branch })}
            </p>
          </div>
          {ws.approvalStatus && <StatusBadge status={ws.approvalStatus} />}
        </div>
        {ws.state === 'active' && (
          <p className="mt-3 text-sm text-faint" role="status">
            {t('runs.changesWorking')}
          </p>
        )}
        {ws.state === 'empty' && <p className="mt-3 text-sm text-faint">{t('runs.noChanges')}</p>}
        {changes && changes.files.length > 0 && (
          <>
            <ul
              className="mt-3 flex flex-col gap-1 font-mono text-xs"
              aria-label={t('runs.changedFiles')}
            >
              {changes.files.map((f) => (
                <li key={f.path} className="flex gap-3">
                  <span className="w-4 text-muted">{f.status}</span>
                  <span className="min-w-0 flex-1 truncate">{f.path}</span>
                  {f.additions !== null && <span className="text-ok">+{f.additions}</span>}
                  {f.deletions !== null && <span className="text-danger">−{f.deletions}</span>}
                </li>
              ))}
            </ul>
            <div className="mt-3">
              <PatchView patch={changes.patch} testId="run-diff" />
              {changes.truncated && <p className="mt-1 text-xs text-faint">{t('git.truncated')}</p>}
            </div>
          </>
        )}
        {ws.approvalStatus === 'pending' && approval.data && (
          <div className="mt-4 border-t border-line pt-4">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">{t('risk.title')}</span>
              <RiskBadge level={approval.data.risk.level} />
            </div>
            <RiskReasons reasons={approval.data.risk.reasons} />
            <ApproveControls
              approval={approval.data}
              approveLabel={t('runs.merge')}
              rejectLabel={t('runs.discard')}
              icon={<GitMerge className="size-4" aria-hidden />}
              hint={t('runs.mergeHint')}
              onDone={() => void qc.invalidateQueries({ queryKey: agentKeys.run(run.id) })}
            />
          </div>
        )}
        {ws.approvalStatus === 'succeeded' && (
          <p className="mt-3 text-sm text-ok">{t('runs.merged')}</p>
        )}
        {ws.approvalStatus === 'rejected' && (
          <p className="mt-3 text-sm text-muted">{t('runs.discarded')}</p>
        )}
        {ws.approvalStatus === 'expired' && (
          <p className="mt-3 text-sm text-muted">{t('runs.mergeExpired')}</p>
        )}
        {ws.approvalError && (
          <p role="alert" className="mt-3 whitespace-pre-wrap text-sm text-danger">
            {ws.approvalError}
          </p>
        )}
      </Card>
    </div>
  );
}

export function RunPage() {
  const { id = '' } = useParams();
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const detail = useRun(id);
  const stop = useStopRun();
  const desktop = useDesktopSessions().data?.find((s) => s.runId === id);

  if (detail.isError) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-10">
        <FormError message={errorText(detail.error)} />
      </div>
    );
  }
  const run = detail.data?.run;
  const events = detail.data?.events ?? [];

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <Link to="/activity" className="flex items-center gap-2 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> {t('nav.activity')}
      </Link>
      {run && (
        <>
          <div className="flex items-start justify-between gap-4">
            <h1 className="whitespace-pre-wrap text-xl font-semibold">{run.task}</h1>
            <RunStatusBadge status={run.status} />
          </div>
          <FeedbackControls run={run} />
          {run.result?.trim() && run.status !== 'running' && (
            <SaveResult source={{ type: 'run', id: run.id }} projectId={run.projectId} />
          )}
          {desktop && run.status === 'running' && <DesktopPanel session={desktop} link={false} />}
          <IntegrationCalls runId={run.id} running={run.status === 'running'} />
          <Card className="text-sm">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
              <div>
                <dt className="text-xs text-faint">{t('runs.agent')}</dt>
                <dd>{run.agentName}</dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('runs.project')}</dt>
                <dd>
                  {run.projectId ? (
                    <Link to={`/projects/${run.projectId}`} className="hover:text-accent">
                      {run.projectName}
                    </Link>
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-faint">{t('runs.model')}</dt>
                <dd>
                  <span className="font-mono text-xs">{run.model}</span>
                  {run.modelReason && <span className="text-muted"> — {run.modelReason}</span>}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('runs.steps')}</dt>
                <dd data-testid="run-steps">
                  {t('runs.stepsOf', { steps: run.steps, max: run.maxSteps })}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('runs.cost')}</dt>
                <dd>
                  {formatUsd(run.costUsd)} / {formatUsd(run.budgetUsd)} ·{' '}
                  {t('runs.tokens', { input: run.inputTokens, output: run.outputTokens })}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-faint">{t('runs.started')}</dt>
                <dd>{relativeTime(run.createdAt, new Date(), language)}</dd>
              </div>
            </dl>
            {run.status === 'running' && (
              <div className="mt-4">
                <Button
                  variant="ghost"
                  disabled={stop.isPending}
                  onClick={() => stop.mutate(run.id)}
                >
                  <Square className="size-4" aria-hidden /> {t('runs.stop')}
                </Button>
                <FormError message={errorText(stop.error)} />
              </div>
            )}
          </Card>

          <ChangesCard run={run} />

          <ReviewCard run={run} review={detail.data?.review ?? null} />

          <Card>
            <h2 className="font-medium">{t('runs.timeline')}</h2>
            {events.length === 0 && (
              <p className="mt-2 text-sm text-faint">
                {run.status === 'running' ? t('runs.working') : t('runs.noSteps')}
              </p>
            )}
            <ol className="mt-3 flex flex-col gap-3" aria-label={t('runs.timeline')}>
              {events.map((e) => (
                <Event key={e.seq} event={e} />
              ))}
            </ol>
            {run.status === 'running' && events.length > 0 && (
              <p className="mt-3 text-xs text-faint" role="status">
                {t('runs.working')}
              </p>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
