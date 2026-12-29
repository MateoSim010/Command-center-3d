import { type AttentionItem, projectOverviewSchema } from '@acc/contracts';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { Link } from 'react-router';
import { z } from 'zod';
import { apiRequest } from '../api/client.js';
import { formatUsd, relativeTime } from '../format.js';
import { type MessageKey, usePreferences, useT } from '../i18n/index.js';
import { Card } from './ui.js';

/** Where an item can be handled. */
const HREF: Record<AttentionItem['kind'], (id: string) => string | null> = {
  approval: () => '/activity/live',
  proposed_decision: (id) => `/decisions/${id}`,
  failed_run: (id) => `/activity/runs/${id}`,
  failed_workflow: (id) => `/workflows/runs/${id}`,
  sync_error: () => null,
  stale_knowledge: () => null,
};

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className="rounded-xl border border-line px-3 py-2">
      <p className={`text-lg font-semibold ${tone ?? ''}`}>{value}</p>
      <p className="text-xs text-faint">{label}</p>
    </div>
  );
}

/**
 * Project intelligence (Phase 5 · M22): what needs you, what is in progress, what the project
 * knows and what AI cost this month. Counted, not generated: no AI is used to make it.
 */
export function useProjectOverview(projectId: string) {
  return useQuery({
    // Under ['runs'] so live updates about runs, plans and workflows refresh it too.
    queryKey: ['runs', 'project-overview', projectId],
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/projects/${projectId}/overview`, {
          schema: z.object({ overview: projectOverviewSchema }),
        })
      ).overview,
    refetchInterval: 30_000,
  });
}

export function ProjectOverview({ projectId }: { projectId: string }) {
  const t = useT();
  const { language } = usePreferences();
  const overview = useProjectOverview(projectId);
  const o = overview.data;
  if (!o) return null;
  return (
    <div data-testid="project-overview">
      <Card>
        <h2 className="font-medium">{t('overview.title')}</h2>
        {o.attention.length === 0 ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-ok">
            <CheckCircle2 className="size-4" aria-hidden /> {t('overview.allClear')}
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-1.5" aria-label={t('overview.attention')}>
            {o.attention.map((a) => {
              const href = HREF[a.kind](a.id);
              const body = (
                <>
                  <AlertTriangle className="size-4 shrink-0 text-warn" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="text-xs text-faint">
                      {t(`overview.kind.${a.kind}` as MessageKey)}
                    </span>{' '}
                    <span className="truncate">{a.title}</span>
                  </span>
                  {a.at && (
                    <span className="shrink-0 text-xs text-faint">
                      {relativeTime(a.at, new Date(), language)}
                    </span>
                  )}
                </>
              );
              return (
                <li key={`${a.kind}/${a.id}`} data-testid="attention-item">
                  {href ? (
                    <Link
                      to={href}
                      className="flex items-center gap-2 rounded-lg border border-warn/40 px-3 py-2 text-sm hover:border-warn"
                    >
                      {body}
                    </Link>
                  ) : (
                    <div className="flex items-center gap-2 rounded-lg border border-warn/40 px-3 py-2 text-sm">
                      {body}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label={t('overview.running')} value={o.work.runsRunning + o.work.plansActive} />
          <Stat
            label={t('overview.runs7d')}
            value={`${o.work.runsSucceeded7d} / ${o.work.runsSucceeded7d + o.work.runsFailed7d}`}
          />
          <Stat
            label={t('overview.workflows7d')}
            value={o.work.workflowRuns7d}
            {...(o.work.workflowFailures7d > 0 && { tone: 'text-warn' })}
          />
          <Stat label={t('overview.notes')} value={o.knowledge.notes} />
        </div>
        <p className="mt-3 text-xs text-faint" data-testid="overview-costs">
          {t('overview.costs', {
            total: formatUsd(o.costs.totalUsd),
            chats: formatUsd(o.costs.chatsUsd),
            agents: formatUsd(o.costs.agentsUsd),
            other: formatUsd(o.costs.otherUsd),
          })}
        </p>
      </Card>
    </div>
  );
}
