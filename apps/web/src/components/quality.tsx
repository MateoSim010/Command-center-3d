import type {
  Agent,
  AgentRun,
  Approval,
  Review,
  RiskLevel,
  RiskReason,
  RiskReasonCode,
} from '@acc/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, ShieldAlert, ThumbsDown, ThumbsUp } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { agentKeys } from '../api/agents.js';
import { apiRequest } from '../api/client.js';
import { useDecideApproval } from '../api/git.js';
import { formatUsd } from '../format.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';
import { Button, Card, FormError } from './ui.js';

// ── Risk ───────────────────────────────────────────────────────────────────────────────────

const RISK_LABEL: Record<RiskLevel, MessageKey> = {
  low: 'risk.low',
  medium: 'risk.medium',
  high: 'risk.high',
  critical: 'risk.critical',
};
const RISK_STYLE: Record<RiskLevel, string> = {
  low: 'border-ok/40 text-ok',
  medium: 'border-line text-muted',
  high: 'border-warn/50 text-warn',
  critical: 'border-danger/50 bg-danger/10 text-danger',
};

export function RiskBadge({ level }: { level: RiskLevel }) {
  const t = useT();
  return (
    <span
      data-testid="risk"
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${RISK_STYLE[level]}`}
    >
      {t(RISK_LABEL[level])}
    </span>
  );
}

export function RiskReasons({ reasons }: { reasons: RiskReason[] }) {
  const t = useT();
  if (reasons.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-col gap-1 text-xs" aria-label={t('risk.why')}>
      {reasons.map((r) => (
        <li key={r.code} className="flex gap-2">
          <span
            className={`mt-1 size-1.5 shrink-0 rounded-full ${r.level === 'critical' ? 'bg-danger' : r.level === 'high' ? 'bg-warn' : 'bg-faint'}`}
            aria-hidden
          />
          <span className="text-muted">
            {t(`risk.reason.${r.code satisfies RiskReasonCode}` as MessageKey)}
            {r.detail && <span className="font-mono text-faint"> · {r.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Approve and reject, with what the risk asks for (spec §9.1): a click for low and medium, an
 * explicit "I reviewed it" for high, typing the repository's name for critical.
 */
export function ApproveControls({
  approval,
  approveLabel,
  rejectLabel,
  icon,
  hint,
  onDone,
}: {
  approval: Approval;
  approveLabel: string;
  rejectLabel: string;
  icon: ReactNode;
  hint?: string;
  onDone?: () => void;
}) {
  const t = useT();
  const errorText = useErrorText();
  const decide = useDecideApproval();
  const id = useId();
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const level = approval.risk.level;
  const label = approval.resourceLabel ?? '';
  const ready =
    level === 'high'
      ? acknowledged
      : level === 'critical'
        ? confirmText.trim().toLowerCase() === label.trim().toLowerCase() && label !== ''
        : true;
  const decideAs = (action: 'approve' | 'reject') =>
    decide.mutate(
      {
        id: approval.id,
        action,
        ...(action === 'approve' && { body: { acknowledged, confirmText } }),
      },
      { onSettled: () => onDone?.() },
    );

  return (
    <div className="mt-3 flex flex-col gap-2">
      {level === 'high' && (
        <label className="flex items-center gap-2 text-sm text-warn">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
          />
          {t('risk.acknowledge')}
        </label>
      )}
      {level === 'critical' && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-confirm`} className="flex items-center gap-2 text-sm text-danger">
            <ShieldAlert className="size-4" aria-hidden />{' '}
            {t('risk.typeToConfirm', { name: label })}
          </label>
          <input
            id={`${id}-confirm`}
            className="rounded-lg border border-danger/50 bg-bg px-3 py-2 text-sm"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            autoComplete="off"
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={decide.isPending || !ready} onClick={() => decideAs('approve')}>
          {icon} {approveLabel}
        </Button>
        <Button variant="ghost" disabled={decide.isPending} onClick={() => decideAs('reject')}>
          {rejectLabel}
        </Button>
        {hint && <span className="text-xs text-faint">{hint}</span>}
      </div>
      <FormError message={errorText(decide.error)} />
    </div>
  );
}

// ── Independent review ─────────────────────────────────────────────────────────────────────

const VERDICT: Record<NonNullable<Review['verdict']>, { label: MessageKey; style: string }> = {
  approve: { label: 'review.verdict.approve', style: 'border-ok/40 text-ok' },
  request_changes: { label: 'review.verdict.request_changes', style: 'border-warn/50 text-warn' },
  reject: { label: 'review.verdict.reject', style: 'border-danger/50 text-danger' },
};
const SEVERITY_STYLE: Record<Review['findings'][number]['severity'], string> = {
  info: 'text-faint',
  minor: 'text-muted',
  major: 'text-warn',
  critical: 'text-danger',
};
const MET: Record<'yes' | 'partly' | 'no', MessageKey> = {
  yes: 'review.met.yes',
  partly: 'review.met.partly',
  no: 'review.met.no',
};
const CHECK: Record<'passed' | 'failed' | 'timeout', MessageKey> = {
  passed: 'review.check.passed',
  failed: 'review.check.failed',
  timeout: 'review.check.timeout',
};

function useRequestReview(runId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest(`/api/v1/runs/${runId}/review`, { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: agentKeys.run(runId) }),
  });
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-4">
      <h3 className="text-xs font-medium uppercase tracking-wide text-faint">{title}</h3>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

/** The run's quality report (spec §28): requirements, changes, tests, findings, limits, risks. */
export function ReviewCard({ run, review }: { run: AgentRun; review: Review | null }) {
  const t = useT();
  const errorText = useErrorText();
  const request = useRequestReview(run.id);
  const canReview = run.status !== 'running' && (run.result !== null || run.workspace?.changes);
  if (!review && !canReview) return null;

  return (
    <Card>
      <div data-testid="review" className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-medium">{t('review.title')}</h2>
          <p className="mt-1 text-xs text-faint">{t('review.hint')}</p>
        </div>
        {review?.verdict && (
          <span
            data-testid="review-verdict"
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${VERDICT[review.verdict].style}`}
          >
            {t(VERDICT[review.verdict].label)}
          </span>
        )}
      </div>
      {review?.status === 'running' && (
        <p className="mt-3 text-sm text-muted" role="status">
          {t('review.running')}
        </p>
      )}
      {review?.status === 'failed' && (
        <p className="mt-3 text-sm text-danger">{review.error ?? t('review.failed')}</p>
      )}
      {review?.status === 'done' && (
        <>
          {review.summary && <p className="mt-3 text-sm">{review.summary}</p>}
          {review.requirements.length > 0 && (
            <Section title={t('review.requirements')}>
              <ul className="flex flex-col gap-1 text-sm">
                {review.requirements.map((r, i) => (
                  <li key={i}>
                    <span
                      className={
                        r.met === 'yes'
                          ? 'text-ok'
                          : r.met === 'partly'
                            ? 'text-warn'
                            : 'text-danger'
                      }
                    >
                      {t(MET[r.met])}
                    </span>{' '}
                    {r.requirement}
                    {r.note && <span className="text-faint"> — {r.note}</span>}
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <Section title={t('review.findings')}>
            {review.findings.length === 0 ? (
              <p className="text-sm text-faint">{t('review.noFindings')}</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm" data-testid="review-findings">
                {review.findings.map((f, i) => (
                  <li key={i}>
                    <span className={`font-medium ${SEVERITY_STYLE[f.severity]}`}>
                      {t(`review.severity.${f.severity}` as MessageKey)}
                    </span>
                    {f.file && <span className="font-mono text-xs text-faint"> {f.file}</span>} —{' '}
                    {f.text}
                  </li>
                ))}
              </ul>
            )}
          </Section>
          {review.risks.length > 0 && (
            <Section title={t('review.risks')}>
              <ul className="list-disc pl-5 text-sm text-muted">
                {review.risks.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </Section>
          )}
          {review.limitations.length > 0 && (
            <Section title={t('review.limitations')}>
              <ul className="list-disc pl-5 text-sm text-muted">
                {review.limitations.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}
      {review && (
        <Section title={t('review.checks')}>
          {review.checks.length === 0 ? (
            <p className="text-sm text-faint">{t('review.noChecks')}</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm" data-testid="review-checks">
              {review.checks.map((c) => (
                <li key={c.name}>
                  <span className="font-mono">{c.name}</span>:{' '}
                  <span className={c.outcome === 'passed' ? 'text-ok' : 'text-danger'}>
                    {t(CHECK[c.outcome])}
                  </span>
                  {c.stale && <span className="text-warn"> · {t('review.stale')}</span>}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-xs text-faint">{t('review.checksHint')}</p>
        </Section>
      )}
      {review && review.status !== 'running' && (
        <p className="mt-3 text-xs text-faint">
          {review.model ?? '—'} · {formatUsd(review.costUsd)}
        </p>
      )}
      {canReview && review?.status !== 'running' && (
        <div className="mt-3">
          <Button
            variant="ghost"
            className="px-3 py-1.5 text-xs"
            disabled={request.isPending}
            onClick={() => request.mutate()}
          >
            <RefreshCw className="size-3.5" aria-hidden />{' '}
            {review ? t('review.again') : t('review.request')}
          </Button>
          <FormError message={errorText(request.error)} />
        </div>
      )}
    </Card>
  );
}

// ── Feedback and performance ───────────────────────────────────────────────────────────────

/** The owner's thumbs up or down on a finished run (spec §8.6 user feedback). */
export function FeedbackControls({ run }: { run: AgentRun }) {
  const t = useT();
  const errorText = useErrorText();
  const qc = useQueryClient();
  const rate = useMutation({
    mutationFn: (rating: 'up' | 'down' | null) =>
      apiRequest(`/api/v1/runs/${run.id}/feedback`, { method: 'PUT', body: { rating } }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: agentKeys.run(run.id) });
      void qc.invalidateQueries({ queryKey: agentKeys.agents });
    },
  });
  if (run.status === 'running') return null;
  const current = run.feedback?.rating ?? null;
  const button = (rating: 'up' | 'down', label: MessageKey, icon: ReactNode) => (
    <button
      type="button"
      aria-label={t(label)}
      aria-pressed={current === rating}
      disabled={rate.isPending}
      onClick={() => rate.mutate(current === rating ? null : rating)}
      className={`rounded-lg border p-1.5 ${current === rating ? 'border-accent text-accent' : 'border-line text-muted hover:bg-raised'}`}
    >
      {icon}
    </button>
  );
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-faint">{t('feedback.question')}</span>
      {button('up', 'feedback.up', <ThumbsUp className="size-4" aria-hidden />)}
      {button('down', 'feedback.down', <ThumbsDown className="size-4" aria-hidden />)}
      <FormError message={errorText(rate.error)} />
    </div>
  );
}

const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '—');

/** How an agent has done: facts per measure, no single opaque score (spec §8.6). */
export function PerformanceCard({ agent }: { agent: Agent }) {
  const t = useT();
  const s = agent.stats;
  const ended = s.succeeded + s.unsuccessful;
  const reviewed = s.reviews.approve + s.reviews.requestChanges + s.reviews.reject;
  const rows: [MessageKey, string][] = [
    ['performance.reliability', `${pct(s.succeeded, ended)} (${s.succeeded}/${ended})`],
    [
      'performance.merges',
      s.merges.proposed
        ? `${s.merges.merged}/${s.merges.proposed} · ${t('performance.declined', { n: s.merges.declined })}`
        : '—',
    ],
    [
      'performance.reviews',
      reviewed
        ? `${s.reviews.approve} ✓ · ${s.reviews.requestChanges} ↻ · ${s.reviews.reject} ✗`
        : '—',
    ],
    ['performance.feedback', `${s.feedback.up} 👍 · ${s.feedback.down} 👎`],
    [
      'performance.cost',
      `${formatUsd(s.costUsd)}${s.avgCostUsd !== null ? ` · ${t('performance.perRun', { cost: formatUsd(s.avgCostUsd) })}` : ''}`,
    ],
    [
      'performance.duration',
      s.avgDurationSec !== null
        ? t('performance.seconds', { n: Math.round(s.avgDurationSec) })
        : '—',
    ],
  ];
  return (
    <Card>
      <h2 className="font-medium">{t('performance.title')}</h2>
      <p className="mt-1 text-xs text-faint">{t('performance.hint', { runs: s.runs })}</p>
      <dl
        className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2"
        data-testid="performance"
      >
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-faint">{t(label)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
