import type { AgentRun } from '@acc/contracts';
import {
  ArrowLeft,
  Bot,
  CircleDot,
  ListChecks,
  MonitorPlay,
  ShieldQuestion,
  Workflow,
} from 'lucide-react';
import { Link } from 'react-router';
import { useRun, useRuns } from '../api/agents.js';
import { useDesktopSessions } from '../api/desktop.js';
import { useApprovals } from '../api/git.js';
import { usePlans } from '../api/plans.js';
import { useWorkflowRuns } from '../api/workflows.js';
import { AgentMonitor } from '../components/AgentMonitor.js';
import { DesktopPanel } from '../components/DesktopPanel.js';
import { Card } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { usePreferences, useT } from '../i18n/index.js';
import { useLiveStatus } from '../live.js';

/** One running agent run with its latest steps, as they happen. */
function RunningRun({ run }: { run: AgentRun }) {
  const t = useT();
  const detail = useRun(run.id);
  const events = detail.data?.events.slice(-4) ?? [];
  return (
    <li className="rounded-xl border border-line p-3" data-testid="live-run">
      <Link to={`/activity/runs/${run.id}`} className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{run.agentName}</p>
          <p className="truncate text-xs text-muted">{run.task}</p>
        </div>
        <span className="text-xs text-faint">
          {t('live.steps', { steps: run.steps, max: run.maxSteps })}
        </span>
      </Link>
      {events.length > 0 && (
        <ol className="mt-2 flex flex-col gap-1 border-l border-line pl-3 text-xs">
          {events.map((e) => (
            <li key={e.seq} className={e.isError ? 'text-danger' : 'text-muted'}>
              {e.kind === 'tool' ? (
                <span className="font-mono">{e.tool}</span>
              ) : (
                <span className="line-clamp-2">{e.text}</span>
              )}
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

function Section({
  title,
  icon: Icon,
  count,
  children,
}: {
  title: string;
  icon: typeof Bot;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <h2 className="flex items-center gap-2 font-medium">
        <Icon className="size-4 text-accent" aria-hidden /> {title}
        <span className="text-xs text-faint">{count}</span>
      </h2>
      {children}
    </Card>
  );
}

/**
 * Live Agent View (Phase 5 · M20): everything that is working or waiting right now: agent runs
 * with their latest steps, plans, workflow runs, and approvals that wait for the owner.
 */
export function LivePage() {
  const t = useT();
  const { language } = usePreferences();
  const status = useLiveStatus();
  const runs = (useRuns().data ?? []).filter((r) => r.status === 'running');
  const plans = (usePlans().data ?? []).filter((p) => ['planning', 'running'].includes(p.status));
  const workflowRuns = (useWorkflowRuns().data ?? []).filter((r) =>
    ['running', 'awaiting_approval'].includes(r.status),
  );
  const approvals = useApprovals({ status: 'pending' }).data ?? [];
  const desktops = useDesktopSessions().data ?? [];
  const idle =
    desktops.length === 0 &&
    runs.length === 0 &&
    plans.length === 0 &&
    workflowRuns.length === 0 &&
    approvals.length === 0;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <Link to="/activity" className="flex items-center gap-2 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> {t('nav.activity')}
      </Link>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{t('live.title')}</h1>
          <p className="mt-1 text-sm text-muted">{t('live.intro')}</p>
        </div>
        <span
          className="flex items-center gap-1.5 text-xs text-muted"
          data-testid="live-status"
          data-status={status}
        >
          <CircleDot
            className={`size-3.5 ${status === 'live' ? 'text-ok' : status === 'offline' ? 'text-danger' : 'text-warn'}`}
            aria-hidden
          />
          {t(`live.status.${status}`)}
        </span>
      </div>
      {idle && <p className="text-sm text-faint">{t('live.idle')}</p>}
      {desktops.length > 0 && (
        <Section title={t('desktop.title')} icon={MonitorPlay} count={desktops.length}>
          <div className="mt-3 flex flex-col gap-3">
            {desktops.map((s) => (
              <DesktopPanel key={s.runId} session={s} />
            ))}
          </div>
        </Section>
      )}
      {approvals.length > 0 && (
        <Section title={t('live.waiting')} icon={ShieldQuestion} count={approvals.length}>
          <ul className="mt-3 flex flex-col gap-2">
            {approvals.map((a) => (
              <li key={a.id} className="rounded-xl border border-warn/40 p-3 text-sm">
                {a.summary}
                <span className="ml-2 text-xs text-faint">
                  {relativeTime(a.createdAt, new Date(), language)}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {runs.length > 0 && (
        <Section title={t('live.runs')} icon={Bot} count={runs.length}>
          <ul className="mt-3 flex flex-col gap-2">
            {runs.map((r) => (
              <RunningRun key={r.id} run={r} />
            ))}
          </ul>
        </Section>
      )}
      {plans.length > 0 && (
        <Section title={t('live.plans')} icon={ListChecks} count={plans.length}>
          <ul className="mt-3 flex flex-col gap-2">
            {plans.map((p) => (
              <li key={p.id}>
                <Link
                  to={`/activity/plans/${p.id}`}
                  className="block rounded-xl border border-line p-3 text-sm hover:border-accent/60"
                >
                  {p.goal}
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {workflowRuns.length > 0 && (
        <Section title={t('live.workflows')} icon={Workflow} count={workflowRuns.length}>
          <ul className="mt-3 flex flex-col gap-2">
            {workflowRuns.map((r) => (
              <li key={r.id}>
                <Link
                  to={`/workflows/runs/${r.id}`}
                  className="flex justify-between rounded-xl border border-line p-3 text-sm hover:border-accent/60"
                  data-testid="live-workflow-run"
                >
                  <span className="font-mono">{r.file}</span>
                  <span className="text-xs text-faint">{t(`workflows.status.${r.status}`)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <AgentMonitor />
    </div>
  );
}
