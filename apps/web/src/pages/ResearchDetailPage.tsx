import { Markdown } from '../components/Markdown.js';
import { SaveResult } from '../components/SaveResult.js';
import type {
  CitationState,
  MonitorInterval,
  ResearchDetail,
  ResearchSource,
  SourceKind,
} from '@acc/contracts';
import { type FormEvent, useId, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Download,
  ExternalLink,
  RotateCcw,
  Square,
  NotebookPen,
  Repeat,
  TriangleAlert,
} from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import { useStopRun } from '../api/agents.js';
import { useResources } from '../api/knowledge.js';
import { useResearch, useSaveNote, useSetMonitor, useStartResearch } from '../api/research.js';
import { RunStatusBadge } from '../components/agents.js';
import { Button, Card, FormError } from '../components/ui.js';
import { formatUsd, relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';
import { KIND_LABEL } from './ResearchPage.js';

const SOURCE_KIND: Record<SourceKind, MessageKey> = {
  government: 'research.sourceKind.government',
  education: 'research.sourceKind.education',
  scholarly: 'research.sourceKind.scholarly',
  reference: 'research.sourceKind.reference',
  other: 'research.sourceKind.other',
};

const CONFIDENCE: Record<'high' | 'medium' | 'low', MessageKey> = {
  high: 'research.confidence.high',
  medium: 'research.confidence.medium',
  low: 'research.confidence.low',
};

function CitationMark({ state }: { state: CitationState | undefined }) {
  const t = useT();
  if (state === 'verified') {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-ok" data-testid="citation-state">
        <Check className="size-3.5" aria-hidden />
        {t('research.quoteFound')}
      </span>
    );
  }
  if (!state) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-warn" data-testid="citation-state">
      <TriangleAlert className="size-3.5" aria-hidden />
      {t(state === 'not_found' ? 'research.quoteNotFound' : 'research.quoteUnknownSource')}
    </span>
  );
}

function Report({ detail }: { detail: ResearchDetail }) {
  const t = useT();
  const { research: r, sources } = detail;
  const report = r.report;
  const byN = new Map(sources.map((s) => [s.n, s]));
  if (!report) {
    return (
      <Card>
        <p className="text-sm text-muted">
          {r.run.status === 'running' ? t('research.working') : t('research.noReport')}
        </p>
        {r.run.result && r.run.status !== 'running' && (
          <Markdown text={r.run.result} className="mt-3 text-sm" />
        )}
      </Card>
    );
  }
  return (
    <Card className="flex flex-col gap-5">
      <div>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="min-w-0 break-words text-lg font-semibold">{report.title}</h2>
          <SaveResult source={{ type: 'research', id: r.id }} projectId={r.run.projectId} />
        </div>
        {r.verification && (
          <p
            className={`mt-1 text-sm ${r.verification.verified === r.verification.total ? 'text-ok' : 'text-warn'}`}
            data-testid="research-verified"
          >
            {t('research.quotesChecked', {
              verified: r.verification.verified,
              total: r.verification.total,
            })}
          </p>
        )}
        {report.verdict && (
          <p className="mt-2 text-sm">
            <span className="text-muted">{t('research.verdict')}: </span>
            <strong>{t(`research.verdict.${report.verdict}` as MessageKey)}</strong>
          </p>
        )}
      </div>
      <Markdown text={report.summary} className="text-sm" />

      <section>
        <h3 className="text-sm font-medium">{t('research.findings')}</h3>
        <ol aria-label={t('research.findings')} className="mt-2 flex flex-col gap-3">
          {report.findings.map((f, i) => (
            <li key={i} className="min-w-0 rounded-xl border border-line px-3 py-2">
              <p className="break-words text-sm">
                {f.claim}{' '}
                <span className="text-xs text-faint">· {t(CONFIDENCE[f.confidence])}</span>
              </p>
              <ul className="mt-2 flex flex-col gap-2">
                {f.citations.map((c, j) => {
                  const source = byN.get(c.source);
                  return (
                    <li key={j} className="min-w-0 border-l-2 border-line pl-3">
                      <blockquote className="break-words text-sm text-muted">
                        “{c.quote}”
                      </blockquote>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-faint">
                        <span>
                          [{c.source}] {source ? source.title || source.domain : ''}
                        </span>
                        <CitationMark state={r.verification?.citations[i]?.[j]} />
                      </p>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ol>
      </section>

      {report.contradictions.length > 0 && (
        <section>
          <h3 className="text-sm font-medium">{t('research.contradictions')}</h3>
          <ul className="mt-2 flex flex-col gap-2">
            {report.contradictions.map((c, i) => (
              <li key={i} className="break-words text-sm">
                <strong>{c.about}</strong>{' '}
                <span className="text-faint">{c.sources.map((n) => `[${n}]`).join('')}</span>
                {': '}
                {c.explanation}
              </li>
            ))}
          </ul>
        </section>
      )}

      {report.open_questions.length > 0 && (
        <section>
          <h3 className="text-sm font-medium">{t('research.openQuestions')}</h3>
          <ul className="mt-2 list-disc pl-5 text-sm">
            {report.open_questions.map((q, i) => (
              <li key={i} className="break-words">
                {q}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Card>
  );
}

function Source({ s }: { s: ResearchSource }) {
  const t = useT();
  const { language } = usePreferences();
  return (
    <li className="min-w-0 rounded-xl border border-line px-3 py-2" data-testid="research-source">
      <p className="flex min-w-0 items-start gap-2 text-sm">
        <span className="shrink-0 text-faint">[{s.n}]</span>
        {(s.change === 'new' || s.change === 'changed') && (
          <span
            className="shrink-0 rounded-full border border-accent/50 px-1.5 text-[11px] text-accent"
            data-testid="source-change"
          >
            {t(s.change === 'new' ? 'research.change.new' : 'research.change.changed')}
          </span>
        )}
        <a
          href={s.finalUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="min-w-0 break-words font-medium hover:text-accent"
        >
          {s.title || s.domain}
          <ExternalLink className="ml-1 inline size-3.5 text-faint" aria-hidden />
        </a>
      </p>
      <p className="mt-1 break-words text-xs text-faint">
        {s.domain} · {t(SOURCE_KIND[s.signals.kind])}
        {!s.signals.https && ` · ${t('research.notHttps')}`}
        {s.signals.published && ` · ${t('research.published', { date: s.signals.published })}`}
        {' · '}
        {t('research.cited', { count: s.verifiedCitations })}
      </p>
      {s.rating !== null && (
        <p className="mt-1 break-words text-xs">
          <span className="font-medium">{t('research.rating', { rating: s.rating })}</span>
          {s.ratingReason && <span className="text-muted"> · {s.ratingReason}</span>}
        </p>
      )}
      <p className="mt-1 break-all text-[11px] text-faint">
        {t('research.readAt', { when: new Date(s.fetchedAt).toLocaleString(language) })} · sha256{' '}
        {s.contentHash.slice(0, 12)}
      </p>
    </li>
  );
}

const fieldClass =
  'min-w-0 rounded-lg border border-line bg-bg px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none';

/** Keep it: as a note in a vault or folder of the project, and repeated on a schedule. */
function KeepCard({ detail }: { detail: ResearchDetail }) {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const id = useId();
  const r = detail.research;
  const folders = (useResources(r.run.projectId ?? '').data ?? []).filter(
    (f) => f.kind === 'obsidian' || f.kind === 'folder',
  );
  const save = useSaveNote(r.id);
  const monitor = useSetMonitor(r.id);
  const [resourceId, setResourceId] = useState('');
  const chosen = folders.some((f) => f.id === resourceId) ? resourceId : (folders[0]?.id ?? '');
  const savedIn = folders.find((f) => f.id === r.savedNote?.resourceId);
  const every = detail.monitor?.every ?? 'off';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (chosen) save.mutate(chosen);
  };

  return (
    <Card className="flex flex-col gap-5">
      <section>
        <h2 className="flex items-center gap-2 font-medium">
          <NotebookPen className="size-4 text-accent" aria-hidden />
          {t('research.saveTitle')}
        </h2>
        {r.savedNote && (
          <p className="mt-1 break-words text-sm text-ok" data-testid="research-saved">
            {t('research.savedAt', {
              place: savedIn?.label ?? '',
              path: r.savedNote.path,
            })}
          </p>
        )}
        {!r.report ? (
          <p className="mt-1 text-sm text-faint">{t('research.saveNeedsReport')}</p>
        ) : folders.length === 0 ? (
          <p className="mt-1 text-sm text-faint">{t('research.saveNoFolder')}</p>
        ) : (
          <form onSubmit={submit} className="mt-2 flex flex-wrap items-end gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <label htmlFor={`${id}-folder`} className="text-sm text-muted">
                {t('research.saveIn')}
              </label>
              <select
                id={`${id}-folder`}
                className={fieldClass}
                value={chosen}
                onChange={(e) => setResourceId(e.target.value)}
              >
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label} ({f.deviceName})
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" className="px-3 py-2" disabled={save.isPending}>
              {t('research.saveNote')}
            </Button>
          </form>
        )}
        <p className="mt-2 text-xs text-faint">{t('research.saveHint')}</p>
        <FormError message={errorText(save.error)} />
      </section>

      {r.run.projectId && (
        <section>
          <h2 className="flex items-center gap-2 font-medium">
            <Repeat className="size-4 text-accent" aria-hidden />
            {t('research.repeatTitle')}
          </h2>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <label htmlFor={`${id}-every`} className="sr-only">
              {t('research.repeat')}
            </label>
            <select
              id={`${id}-every`}
              className={fieldClass}
              value={every}
              disabled={monitor.isPending}
              onChange={(e) =>
                monitor.mutate(
                  e.target.value === 'off' ? null : (e.target.value as MonitorInterval),
                )
              }
            >
              <option value="off">{t('research.repeat.off')}</option>
              <option value="daily">{t('research.repeat.daily')}</option>
              <option value="weekly">{t('research.repeat.weekly')}</option>
            </select>
            {detail.monitor && (
              <span className="text-xs text-faint" data-testid="research-next-run">
                {t('research.nextRun', {
                  when: relativeTime(detail.monitor.nextRunAt, new Date(), language, 'always'),
                })}
              </span>
            )}
          </div>
          {detail.monitor?.lastError && (
            <p role="alert" className="mt-2 text-sm text-warn">
              {t('research.lastError', { error: detail.monitor.lastError })}
            </p>
          )}
          <p className="mt-2 text-xs text-faint">
            {t('research.repeatHint', { budget: formatUsd(r.run.budgetUsd) })}
          </p>
          <FormError message={errorText(monitor.error)} />
        </section>
      )}
    </Card>
  );
}

/** One research: its report with checked quotes, its sources and its exports. */
export function ResearchDetailPage() {
  const { id = '' } = useParams();
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const research = useResearch(id);
  const stop = useStopRun();
  const again = useStartResearch();
  const { language } = usePreferences();

  if (research.isPending) return <p className="p-8 text-sm text-faint">{t('app.loading')}</p>;
  if (research.isError) {
    return (
      <div className="p-8">
        <FormError message={errorText(research.error)} />
      </div>
    );
  }
  const { research: r, sources } = research.data;
  const running = r.run.status === 'running';

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-10">
      <Link
        to="/research"
        className="inline-flex items-center gap-1 text-sm text-muted hover:text-fg"
      >
        <ArrowLeft className="size-4" aria-hidden />
        {t('research.back')}
      </Link>
      <header className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <h1 className="min-w-0 whitespace-pre-wrap break-words text-xl font-semibold">
            {r.question}
          </h1>
          <RunStatusBadge status={r.run.status} />
        </div>
        <p className="text-xs text-faint">
          {t(KIND_LABEL[r.kind])} · {t('research.sourceCount', { count: sources.length })} ·{' '}
          {formatUsd(r.run.costUsd)} · {r.run.model}
          {' · '}
          <Link to={`/activity/runs/${r.id}`} className="underline hover:text-fg">
            {t('research.steps')}
          </Link>
        </p>
        {r.run.error && (
          <p role="alert" className="text-sm text-warn">
            {r.run.error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {running ? (
            <Button
              variant="ghost"
              className="px-3 py-2"
              onClick={() => stop.mutate(r.id)}
              disabled={stop.isPending}
            >
              <Square className="size-4" aria-hidden />
              {t('research.stop')}
            </Button>
          ) : (
            <>
              <a
                href={`/api/v1/research/${r.id}/export?format=md`}
                download
                className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-medium hover:border-accent/60 hover:bg-raised"
              >
                <Download className="size-4" aria-hidden />
                {t('research.downloadMd')}
              </a>
              <a
                href={`/api/v1/research/${r.id}/export?format=json`}
                download
                className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-medium hover:border-accent/60 hover:bg-raised"
              >
                <Download className="size-4" aria-hidden />
                {t('research.downloadRecord')}
              </a>
              {r.run.projectId && (
                <Button
                  variant="ghost"
                  className="px-3 py-2"
                  disabled={again.isPending}
                  onClick={() =>
                    again.mutate(
                      {
                        projectId: r.run.projectId ?? '',
                        question: r.question,
                        kind: r.kind,
                        budgetUsd: r.run.budgetUsd,
                        maxSteps: r.run.maxSteps,
                      },
                      { onSuccess: (n) => void navigate(`/research/${n.id}`) },
                    )
                  }
                >
                  <RotateCcw className="size-4" aria-hidden />
                  {t('research.again')}
                </Button>
              )}
            </>
          )}
        </div>
        <FormError message={errorText(again.error)} />
      </header>

      {research.data.comparison && (
        <p className="text-sm text-muted" data-testid="research-comparison">
          {t('research.comparison', {
            when: relativeTime(research.data.comparison.previousAt, new Date(), language),
            added: research.data.comparison.newSources,
            changed: research.data.comparison.changedSources,
            gone: research.data.comparison.goneSources,
          })}{' '}
          <Link
            to={`/research/${research.data.comparison.previousId}`}
            className="underline hover:text-fg"
          >
            {t('research.previous')}
          </Link>
        </p>
      )}

      <Report detail={research.data} />

      {!running && <KeepCard detail={research.data} />}

      <section className="flex flex-col gap-3">
        <h2 className="font-medium">{t('research.sources')}</h2>
        {sources.length === 0 ? (
          <p className="text-sm text-faint">
            {running ? t('research.working') : t('research.noSources')}
          </p>
        ) : (
          <ol aria-label={t('research.sources')} className="flex flex-col gap-2">
            {sources.map((s) => (
              <Source key={s.n} s={s} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
