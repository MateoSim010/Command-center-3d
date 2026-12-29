import type { Briefing } from '@acc/contracts';
import { Newspaper } from 'lucide-react';
import { Link } from 'react-router';
import { useBriefing, useMarkBriefingSeen } from '../api/briefing.js';
import { formatUsd, relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { TaskStatusBadge } from './tasks.js';
import { Button, Card, FormError } from './ui.js';

const SHOWN = 5;

/** Something finished or ran since the owner last looked: only then is there news. */
export function hasNews(b: Briefing): boolean {
  return b.tasks.completed + b.tasks.failed + b.tasks.cancelled + b.runs.total > 0;
}

/**
 * The summary on return (M59): what finished, failed and waits since the owner last looked,
 * counted from the history. "Got it" starts the next one from now.
 */
export function BriefingCard() {
  const t = useT();
  const { language } = usePreferences();
  const errorText = useErrorText();
  const briefing = useBriefing();
  const seen = useMarkBriefingSeen();
  const b = briefing.data;
  if (!b || !hasNews(b)) return null;

  const parts = [
    b.tasks.completed > 0 && t('briefing.completed', { count: b.tasks.completed }),
    b.tasks.failed > 0 && t('briefing.failed', { count: b.tasks.failed }),
    b.tasks.cancelled > 0 && t('briefing.cancelled', { count: b.tasks.cancelled }),
    b.tasks.waiting > 0 && t('briefing.waiting', { count: b.tasks.waiting }),
    b.tasks.running > 0 && t('briefing.running', { count: b.tasks.running }),
    b.tasks.queued > 0 && t('briefing.queued', { count: b.tasks.queued }),
  ].filter(Boolean);
  const proposals = b.proposals.decisions + b.proposals.memories;

  return (
    <Card>
      <section aria-labelledby="briefing-heading" data-testid="briefing">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="briefing-heading" className="flex items-center gap-2 font-medium">
              <Newspaper className="size-4 text-accent" aria-hidden />
              {b.seenAt ? t('briefing.title') : t('briefing.titleDay')}
            </h2>
            <p className="mt-0.5 text-xs text-faint">
              {t('briefing.since', { when: relativeTime(b.since, new Date(), language) })}
            </p>
          </div>
          <Button
            variant="ghost"
            className="shrink-0 px-3 py-1.5 text-xs"
            disabled={seen.isPending}
            onClick={() => seen.mutate()}
          >
            {t('briefing.seen')}
          </Button>
        </div>
        <p className="mt-3 text-sm" data-testid="briefing-summary">
          {parts.join(' · ')}
        </p>
        <p className="mt-1 text-xs text-muted">
          {t('briefing.runs', { count: b.runs.total, cost: formatUsd(b.runs.costUsd) })}
          {b.runs.failed > 0 && ` · ${t('briefing.runsFailed', { count: b.runs.failed })}`}
        </p>
        {b.items.length > 0 && (
          <ul className="mt-3 flex flex-col gap-1.5">
            {b.items.slice(0, SHOWN).map((item) => (
              <li key={item.taskId} data-testid="briefing-item">
                <Link
                  to={`/activity/tasks/${item.taskId}`}
                  className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-raised"
                >
                  <span className="min-w-0 truncate">{item.title}</span>
                  <TaskStatusBadge status={item.status} />
                </Link>
                {item.error && (
                  <p className="truncate px-2 text-xs text-danger" title={item.error}>
                    {item.error}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {b.items.length > SHOWN && (
            <Link to="/activity" className="text-accent hover:underline">
              {t('briefing.more', { count: b.items.length - SHOWN })}
            </Link>
          )}
          {proposals > 0 && (
            <Link to="/notifications" className="text-accent hover:underline">
              {t('briefing.proposals', { count: proposals })}
            </Link>
          )}
        </div>
        <FormError message={errorText(seen.error)} />
      </section>
    </Card>
  );
}
