import type { Approval } from '@acc/contracts';
import { workflowLanguage } from '@acc/contracts';
import { Inspection } from './Inspection.js';
import { ShieldCheck } from 'lucide-react';
import { Link } from 'react-router';
import { useApprovals, useDecideApproval } from '../api/git.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';
import { ApproveControls, RiskBadge, RiskReasons } from './quality.js';
import { Button, Card, FormError } from './ui.js';

const STATUS: Record<Approval['status'], MessageKey> = {
  pending: 'approvals.pending',
  rejected: 'approvals.rejected',
  expired: 'approvals.expired',
  running: 'approvals.running',
  succeeded: 'approvals.succeeded',
  failed: 'approvals.failed',
  canceled: 'approvals.canceled',
};

const STATUS_STYLE: Record<Approval['status'], string> = {
  pending: 'border-accent/50 text-accent',
  running: 'border-accent/50 text-accent',
  succeeded: 'border-ok/40 text-ok',
  failed: 'border-danger/40 text-danger',
  rejected: 'border-line text-faint',
  expired: 'border-line text-faint',
  canceled: 'border-line text-faint',
};

export function StatusBadge({ status }: { status: Approval['status'] }) {
  const t = useT();
  return (
    <span
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[status]}`}
    >
      {t(STATUS[status])}
    </span>
  );
}

/** Exactly what will be sent to the computer, so the owner can check it before approving. */
function Details({ approval }: { approval: Approval }) {
  const t = useT();
  const p = approval.params;
  if (approval.kind === 'git.commit') {
    const files = (p.files as { path: string }[] | undefined) ?? [];
    return (
      <div className="mt-2 text-sm">
        <pre className="whitespace-pre-wrap rounded-lg border border-line bg-bg p-3 font-mono text-xs">
          {String(p.message)}
        </pre>
        <p className="mt-2 text-xs text-muted">{t('approvals.files', { count: files.length })}</p>
        <ul className="mt-1 max-h-40 overflow-auto font-mono text-xs text-muted">
          {files.map((f) => (
            <li key={f.path}>{f.path}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (approval.kind === 'workflow.approve') {
    const content = typeof p.content === 'string' ? p.content : '';
    const language = workflowLanguage(typeof p.file === 'string' ? p.file : '');
    return (
      <div className="mt-2 text-sm">
        <p className="text-xs text-muted">{t('workflows.approveHint')}</p>
        <pre
          data-testid="approval-code"
          className="mt-2 max-h-60 overflow-auto rounded-lg border border-line bg-bg p-3 font-mono text-xs"
        >
          {content}
        </pre>
        {language && <Inspection content={content} language={language} />}
      </div>
    );
  }
  if (approval.kind === 'agent.merge') {
    return (
      <div className="mt-2 text-sm">
        <pre className="whitespace-pre-wrap rounded-lg border border-line bg-bg p-3 font-mono text-xs">
          {String(p.message).split('\n')[0]}
        </pre>
        <Link
          to={`/activity/runs/${String(p.id)}`}
          className="mt-2 inline-block text-xs text-accent hover:underline"
        >
          {t('approvals.reviewRun')}
        </Link>
      </div>
    );
  }
  return null;
}

function Result({ approval }: { approval: Approval }) {
  const t = useT();
  const r = approval.result;
  if (approval.error) {
    return (
      <p role="alert" className="mt-2 whitespace-pre-wrap text-sm text-danger">
        {approval.error}
      </p>
    );
  }
  if (!r) return null;
  const output = typeof r.output === 'string' ? r.output : '';
  return (
    <div className="mt-2">
      {approval.kind === 'task.run' && (
        <p className="text-xs text-muted">
          {r.stopped === 'timeout'
            ? t('approvals.timedOut')
            : r.stopped === 'canceled'
              ? t('approvals.stopped')
              : t('approvals.exitCode', { code: String(r.exitCode) })}
          {r.truncated === true && ` · ${t('approvals.truncated')}`}
        </p>
      )}
      {output && (
        <pre
          data-testid="approval-output"
          className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-bg p-3 font-mono text-xs"
        >
          {output}
        </pre>
      )}
    </div>
  );
}

export function ApprovalItem({ approval, showRepo }: { approval: Approval; showRepo: boolean }) {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const decide = useDecideApproval();
  const open = approval.status === 'pending';

  return (
    <li
      className={`rounded-xl border p-4 ${open ? 'border-accent/40 bg-accent/5' : 'border-line'}`}
      data-testid="approval"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{approval.summary}</p>
          <p className="mt-0.5 text-xs text-faint">
            {showRepo && approval.resourceId && approval.projectId && (
              <>
                <Link
                  to={`/projects/${approval.projectId}/repos/${approval.resourceId}`}
                  className="hover:text-fg"
                >
                  {approval.resourceLabel}
                </Link>{' '}
                ·{' '}
              </>
            )}
            {relativeTime(approval.createdAt, new Date(), language)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {open && <RiskBadge level={approval.risk.level} />}
          <StatusBadge status={approval.status} />
        </div>
      </div>
      {(open || approval.kind === 'git.commit' || approval.kind === 'agent.merge') && (
        <Details approval={approval} />
      )}
      {open ? (
        <>
          <RiskReasons reasons={approval.risk.reasons} />
          <ApproveControls
            approval={approval}
            approveLabel={t('approvals.approve')}
            rejectLabel={t('approvals.reject')}
            icon={<ShieldCheck className="size-4" aria-hidden />}
            hint={t('approvals.onComputer')}
          />
        </>
      ) : (
        <Result approval={approval} />
      )}
      {approval.status === 'running' && approval.kind === 'task.run' && (
        <Button
          variant="ghost"
          className="mt-3 px-3 py-1.5 text-xs"
          disabled={decide.isPending}
          onClick={() => decide.mutate({ id: approval.id, action: 'cancel' })}
        >
          {t('approvals.stop')}
        </Button>
      )}
      <FormError message={errorText(decide.error)} />
    </li>
  );
}

/** Operations waiting for the owner, across all repositories (Command Center). */
export function PendingApprovalsCard() {
  const t = useT();
  const approvals = useApprovals({ status: 'pending' });
  if (!approvals.data?.length) return null;
  return (
    <Card>
      <h2 className="font-medium">{t('approvals.waiting')}</h2>
      <ul className="mt-3 flex flex-col gap-3">
        {approvals.data.map((a) => (
          <ApprovalItem key={a.id} approval={a} showRepo />
        ))}
      </ul>
    </Card>
  );
}
