import type { AgentRun, ChangeRequest, SelfReason } from '@acc/contracts';
import { GitPullRequest, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useRun } from '../api/agents.js';
import { useSelfStatus, useStartChange } from '../api/self.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';
import { RunStatusBadge } from './agents.js';
import { Button, FormError } from './ui.js';

const STORE = 'acc.change.';

const REASON: Record<SelfReason, MessageKey> = {
  auto_merge_off: 'self.reason.auto_merge_off',
  no_check: 'self.reason.no_check',
  check_not_run: 'self.reason.check_not_run',
  check_failed: 'self.reason.check_failed',
  check_stale: 'self.reason.check_stale',
  too_many_files: 'self.reason.too_many_files',
  too_many_lines: 'self.reason.too_many_lines',
  sensitive_file: 'self.reason.sensitive_file',
  deleted_file: 'self.reason.deleted_file',
  risky: 'self.reason.risky',
  run_not_succeeded: 'self.reason.run_not_succeeded',
};

function storedRun(runKey: string): string | null {
  try {
    return localStorage.getItem(STORE + runKey);
  } catch {
    return null;
  }
}

/**
 * A reply's ```change block (M53): a change to the Command Center itself. The owner checks the
 * wording and starts it; the Developer makes it in a copy of the code and runs the check. A small
 * change with a green check merges by the owner's rule; anything else waits for their approval.
 */
export function ChangeRequestCard({ spec, runKey }: { spec: ChangeRequest; runKey: string }) {
  const t = useT();
  const [runId, setRunId] = useState(() => storedRun(runKey));
  return (
    <div
      className="my-2 rounded-xl border border-line bg-raised/40 px-3 py-3"
      role="group"
      aria-label={t('change.title')}
      data-testid="change-request"
    >
      <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted">
        <GitPullRequest className="size-3.5" aria-hidden />
        {spec.title ? `${t('change.title')} · ${spec.title}` : t('change.title')}
      </p>
      {runId ? (
        <ChangeRun runId={runId} />
      ) : (
        <ChangeForm
          spec={spec}
          onStarted={(id) => {
            try {
              localStorage.setItem(STORE + runKey, id);
            } catch {
              // Private mode: the run still shows until the page is left.
            }
            setRunId(id);
          }}
        />
      )}
    </div>
  );
}

function ChangeForm({ spec, onStarted }: { spec: ChangeRequest; onStarted: (id: string) => void }) {
  const t = useT();
  const errorText = useErrorText();
  const status = useSelfStatus();
  const start = useStartChange();
  const [request, setRequest] = useState(spec.request);
  const s = status.data;
  if (!s) return <p className="text-xs text-faint">{t('screen.loading')}</p>;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted">{t('change.request')}</span>
        <textarea
          className="min-h-20 w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-sm text-fg"
          value={request}
          maxLength={4000}
          onChange={(e) => setRequest(e.target.value)}
        />
      </label>
      {s.ready && s.repository ? (
        <p className="text-xs text-muted">
          {t('change.where', { repository: s.repository.label, check: s.config.check ?? '' })}
        </p>
      ) : (
        <p className="text-xs text-warn" role="note">
          {s.reason} {t('change.setUp')}{' '}
          <Link className="text-accent hover:underline" to="/settings">
            {t('nav.settings')}
          </Link>
        </p>
      )}
      <p className="text-xs text-faint">
        {s.config.autoMerge ? t('change.ruleOn') : t('change.ruleOff')}
      </p>
      <div>
        <Button
          className="px-3 py-1.5 text-xs"
          disabled={!s.ready || !request.trim() || start.isPending}
          onClick={() =>
            start.mutate(
              { request: request.trim(), ...(spec.title && { title: spec.title }) },
              { onSuccess: (run) => onStarted(run.id) },
            )
          }
        >
          <Play className="size-3.5" aria-hidden /> {t('change.start')}
        </Button>
      </div>
      <FormError message={errorText(start.error)} />
    </div>
  );
}

/** Where the change stands: working, merged by the rule, or waiting for the owner, and why. */
function outcome(t: (k: MessageKey) => string, r: AgentRun): { text: string; tone: string } {
  const ws = r.workspace;
  if (r.status === 'running') return { text: t('change.working'), tone: 'text-muted' };
  if (!ws || ws.state === 'empty') return { text: t('change.noChanges'), tone: 'text-muted' };
  if (ws.approvalStatus === 'succeeded') {
    return {
      text: r.selfChange?.decision?.auto ? t('change.mergedByRule') : t('change.merged'),
      tone: 'text-ok',
    };
  }
  if (ws.approvalStatus === 'running') return { text: t('change.merging'), tone: 'text-muted' };
  if (ws.approvalStatus === 'failed') {
    return { text: `${t('change.mergeFailed')} ${ws.approvalError ?? ''}`, tone: 'text-danger' };
  }
  if (ws.approvalStatus === 'rejected' || ws.approvalStatus === 'expired') {
    return { text: t('change.discarded'), tone: 'text-faint' };
  }
  const reasons = r.selfChange?.decision?.reasons ?? [];
  if (!r.selfChange?.decision) return { text: t('change.deciding'), tone: 'text-muted' };
  return {
    text: `${t('change.waiting')} ${reasons.map((x) => t(REASON[x])).join(' ')}`,
    tone: 'text-warn',
  };
}

function ChangeRun({ runId }: { runId: string }) {
  const t = useT();
  const run = useRun(runId);
  const r = run.data?.run;
  // The rule decides just after the run ends, and an approved merge takes a moment: follow it.
  const settling =
    !!r &&
    r.status !== 'running' &&
    r.workspace?.state === 'review' &&
    (!r.selfChange?.decision || r.workspace.approvalStatus === 'running');
  const { refetch } = run;
  useEffect(() => {
    if (!settling) return;
    const timer = setInterval(() => void refetch(), 1000);
    return () => clearInterval(timer);
  }, [settling, refetch]);
  if (!r) return <p className="text-xs text-faint">{t('screen.loading')}</p>;
  const o = outcome(t, r);
  const files = r.workspace?.changes?.files ?? [];
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <RunStatusBadge status={r.status} />
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{r.agentName}</span>
        <Link
          className="shrink-0 text-xs text-accent hover:underline"
          to={`/activity/runs/${r.id}`}
        >
          {t('change.openRun')}
        </Link>
      </div>
      <p className={`text-xs ${o.tone}`} role="status" data-testid="change-outcome">
        {o.text}
      </p>
      {files.length > 0 && (
        <ul className="text-xs text-faint">
          {files.slice(0, 8).map((f) => (
            <li key={f.path} className="truncate">
              {f.status} {f.path}
            </li>
          ))}
          {files.length > 8 && <li>…</li>}
        </ul>
      )}
    </div>
  );
}
