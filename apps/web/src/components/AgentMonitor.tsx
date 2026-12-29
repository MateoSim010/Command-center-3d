import { AGENT_TOOLS, type AgentTool, type MonitorAgent, type MonitorRun } from '@acc/contracts';
import { Gauge } from 'lucide-react';
import { Link } from 'react-router';
import { useMonitor } from '../api/briefing.js';
import { formatUsd, relativeTime } from '../format.js';
import { usePreferences, useT } from '../i18n/index.js';
import { TOOL_LABEL } from './agents.js';
import { Card } from './ui.js';

const isTool = (name: string): name is AgentTool =>
  (AGENT_TOOLS as readonly string[]).includes(name);

/** A thin bar for how far something is; it warns when it is nearly full. */
function Meter({ label, value, max }: { label: string; value: number; max: number }) {
  const share = max > 0 ? Math.min(1, value / max) : 0;
  const tone = share >= 0.9 ? 'bg-danger' : share >= 0.7 ? 'bg-warn' : 'bg-accent';
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className="h-1.5 w-full overflow-hidden rounded-full bg-line"
    >
      <div className={`h-full rounded-full ${tone}`} style={{ width: `${share * 100}%` }} />
    </div>
  );
}

function RunRow({ run }: { run: MonitorRun }) {
  const t = useT();
  const { language } = usePreferences();
  const steps = t('live.steps', { steps: run.steps, max: run.maxSteps });
  const last = run.lastEvent;
  const what = !last
    ? null
    : last.kind === 'tool' && isTool(last.text)
      ? t(TOOL_LABEL[last.text])
      : last.text;
  const cost = t('monitor.cost', {
    cost: formatUsd(run.costUsd),
    budget: formatUsd(run.budgetUsd),
  });
  return (
    <li className="rounded-lg border border-line p-2.5" data-testid="monitor-run">
      <Link
        to={run.taskId ? `/activity/tasks/${run.taskId}` : `/activity/runs/${run.runId}`}
        className="block"
      >
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 truncate text-sm">{run.task}</p>
          <span className="shrink-0 text-xs text-faint">
            {relativeTime(run.startedAt, new Date(), language)}
          </span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-3 text-[11px] text-muted">
          <div className="flex flex-col gap-1">
            <span>{steps}</span>
            <Meter label={steps} value={run.steps} max={run.maxSteps} />
          </div>
          <div className="flex flex-col gap-1">
            <span>{cost}</span>
            <Meter label={cost} value={run.costUsd} max={run.budgetUsd} />
          </div>
        </div>
        {what && (
          <p className="mt-1.5 truncate text-xs text-faint" data-testid="monitor-last">
            {t('monitor.last', { what })}
          </p>
        )}
      </Link>
    </li>
  );
}

function AgentRow({ agent }: { agent: MonitorAgent }) {
  const t = useT();
  const state = agent.paused
    ? t('monitor.paused')
    : agent.running.length > 0
      ? t('monitor.working', { count: agent.running.length })
      : t('monitor.idle');
  return (
    <li className="py-3" data-testid="monitor-agent" data-agent={agent.name}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Link to={`/activity/agents/${agent.id}`} className="text-sm font-medium hover:underline">
          {agent.name}
        </Link>
        <span className="text-xs text-muted">
          {state}
          {agent.queued > 0 && ` · ${t('monitor.queued', { count: agent.queued })}`}
        </span>
      </div>
      <p className="mt-0.5 text-xs text-faint" data-testid="monitor-day">
        {t('monitor.day', {
          runs: agent.day.runs,
          failed: agent.day.failed,
          cost: formatUsd(agent.day.costUsd),
        })}
      </p>
      {agent.running.length > 0 && (
        <ul className="mt-2 flex flex-col gap-2">
          {agent.running.map((run) => (
            <RunRow key={run.runId} run={run} />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Agent monitoring (M59): each agent, what it does now (steps and cost against its limits,
 * its last step) and its last 24 hours. Agents that did nothing today fold away.
 */
export function AgentMonitor() {
  const t = useT();
  const monitor = useMonitor().data;
  if (!monitor) return null;
  const active = monitor.agents.filter(
    (a) => a.running.length > 0 || a.queued > 0 || a.day.runs > 0 || a.paused,
  );
  const quiet = monitor.agents.length - active.length;
  return (
    <Card>
      <section aria-labelledby="monitor-heading" data-testid="agent-monitor">
        <h2 id="monitor-heading" className="flex items-center gap-2 font-medium">
          <Gauge className="size-4 text-accent" aria-hidden /> {t('monitor.title')}
        </h2>
        <p className="mt-0.5 text-xs text-muted" data-testid="monitor-totals">
          {t('monitor.totals', {
            running: monitor.totals.running,
            queued: monitor.totals.queued,
            cost: formatUsd(monitor.totals.dayCostUsd),
          })}
        </p>
        {active.length > 0 && (
          <ul className="mt-1 divide-y divide-line">
            {active.map((agent) => (
              <AgentRow key={agent.id} agent={agent} />
            ))}
          </ul>
        )}
        {quiet > 0 && (
          <p className="mt-2 text-xs text-faint">{t('monitor.quiet', { count: quiet })}</p>
        )}
      </section>
    </Card>
  );
}
