import type { SystemCheck, SystemStatus } from '@acc/contracts';
import { RefreshCw, Wrench } from 'lucide-react';
import { Link } from 'react-router';
import { useRunMaintenance, useSystemHealth } from '../api/system.js';
import { Button, Card, FormError } from '../components/ui.js';
import { formatUsd, relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const STATUS: Record<SystemStatus, { key: MessageKey; className: string }> = {
  ok: { key: 'system.status.ok', className: 'border-ok/40 text-ok' },
  warning: { key: 'system.status.warning', className: 'border-warn/40 text-warn' },
  error: { key: 'system.status.error', className: 'border-danger/40 text-danger' },
};

const bytes = (n: unknown) => {
  if (typeof n !== 'number') return '?';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
};

const duration = (s: number) => {
  if (s >= 86400) return `${Math.floor(s / 86400)} d`;
  if (s >= 3600) return `${Math.floor(s / 3600)} h`;
  return `${Math.max(1, Math.floor(s / 60))} min`;
};

/** One line of plain facts per check, and advice when it needs the owner. */
function useWording() {
  const t = useT();
  const { language } = usePreferences();
  return (c: SystemCheck): { facts: string; advice: string | null; to?: string } => {
    const f = c.facts;
    switch (c.id) {
      case 'server':
        return {
          facts: t('system.server.facts', {
            version: String(f.version),
            node: String(f.node),
            uptime: duration(Number(f.uptimeS)),
            memory: bytes(f.memoryBytes),
          }),
          advice: null,
        };
      case 'database':
        return c.status === 'error'
          ? { facts: t('system.database.down'), advice: t('system.database.advice') }
          : {
              facts: t('system.database.facts', {
                ms: Number(f.latencyMs),
                size: bytes(f.sizeBytes),
                connections: Number(f.connections),
              }),
              advice: c.status === 'warning' ? t('system.database.slow') : null,
            };
      case 'disk':
        return {
          facts:
            f.freeBytes === null
              ? t('system.disk.unknown')
              : t('system.disk.facts', { free: bytes(f.freeBytes), total: bytes(f.totalBytes) }),
          advice: c.status === 'ok' ? null : t('system.disk.advice'),
        };
      case 'backups':
        if (f.available === false) {
          return { facts: t('system.backups.unavailable'), advice: null, to: '/settings' };
        }
        return {
          facts: f.lastVerifiedAt
            ? t('system.backups.facts', {
                when: relativeTime(String(f.lastVerifiedAt), new Date(), language),
              })
            : t('system.backups.none'),
          advice:
            c.status === 'ok'
              ? null
              : f.lastFailed
                ? t('system.backups.failed')
                : f.schedule === 'off'
                  ? t('system.backups.off')
                  : f.lastVerifiedAt
                    ? t('system.backups.old')
                    : t('system.backups.make'),
          to: '/settings',
        };
      case 'computers':
        return {
          facts: t('system.computers.facts', { online: Number(f.online), total: Number(f.total) }),
          advice: c.status === 'ok' ? null : t('system.computers.advice'),
          to: '/settings',
        };
      case 'providers':
        return {
          facts: t('system.providers.facts', { count: Number(f.connected) }),
          advice: f.invalid ? t('system.providers.advice', { names: String(f.invalid) }) : null,
          to: '/settings',
        };
      case 'failures':
        return {
          facts: t('system.failures.facts', {
            agents: Number(f.agentRuns),
            workflows: Number(f.workflowRuns),
          }),
          advice: c.status === 'ok' ? null : t('system.failures.advice'),
          to: '/activity',
        };
      case 'budget':
        return {
          facts: t('system.budget.facts', { spent: formatUsd(Number(f.spentUsd)) }),
          advice:
            c.status === 'error'
              ? t('system.budget.exceeded')
              : c.status === 'warning'
                ? t('system.budget.warning')
                : null,
          to: '/settings',
        };
    }
  };
}

const TITLE: Record<SystemCheck['id'], MessageKey> = {
  server: 'system.server',
  database: 'system.database',
  disk: 'system.disk',
  backups: 'system.backups',
  computers: 'system.computers',
  providers: 'system.providers',
  failures: 'system.failures',
  budget: 'system.budget',
};

/** System health and maintenance (Phase 6 · M38, spec §13.6, §21). */
export function SystemPage() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const health = useSystemHealth();
  const maintain = useRunMaintenance();
  const word = useWording();
  const data = health.data;
  const last = data?.maintenance.last;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <Link to="/settings" className="text-xs text-faint hover:text-fg">
        {t('system.back')}
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('system.title')}</h1>
          <p className="mt-1 text-sm text-muted">{t('system.intro')}</p>
        </div>
        {data && (
          <span
            data-testid="system-overall"
            className={`rounded-full border px-3 py-1 text-sm ${STATUS[data.overall].className}`}
          >
            {t(
              data.overall === 'ok'
                ? 'system.overall.ok'
                : data.overall === 'warning'
                  ? 'system.overall.warning'
                  : 'system.overall.error',
            )}
          </span>
        )}
      </div>
      <FormError message={errorText(health.error)} />

      {data && (
        <Card>
          <ul className="flex flex-col divide-y divide-line" aria-label={t('system.checks')}>
            {data.checks.map((c) => {
              const w = word(c);
              return (
                <li
                  key={c.id}
                  data-check={c.id}
                  data-status={c.status}
                  className="flex flex-wrap items-start justify-between gap-2 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1">
                    <h2 className="text-sm font-medium">{t(TITLE[c.id])}</h2>
                    <p className="text-sm text-muted">{w.facts}</p>
                    {w.advice && (
                      <p className="mt-1 text-sm">
                        {w.advice}{' '}
                        {w.to && (
                          <Link to={w.to} className="text-accent hover:underline">
                            {t('system.open')}
                          </Link>
                        )}
                      </p>
                    )}
                  </div>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-xs ${STATUS[c.status].className}`}
                  >
                    {t(STATUS[c.status].key)}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-faint">
            <span>
              {t('system.checked', { when: relativeTime(data.checkedAt, new Date(), language) })}
            </span>
            <Button variant="ghost" onClick={() => void health.refetch()}>
              <RefreshCw className="size-4" aria-hidden /> {t('system.checkAgain')}
            </Button>
          </div>
        </Card>
      )}

      <Card>
        <h2 className="font-medium">{t('system.maintenance')}</h2>
        <p className="mt-1 text-sm text-muted">{t('system.maintenanceHint')}</p>
        <p className="mt-2 text-sm" data-testid="maintenance-last">
          {last
            ? t('system.maintenanceLast', {
                when: relativeTime(last.at, new Date(), language),
                sessions: last.done.expired_sessions ?? 0,
                codes: last.done.old_pairing_codes ?? 0,
              })
            : t('system.maintenanceNever')}
        </p>
        <FormError message={errorText(maintain.error)} />
        <div className="mt-3">
          <Button variant="ghost" disabled={maintain.isPending} onClick={() => maintain.mutate()}>
            <Wrench className="size-4" aria-hidden /> {t('system.maintainNow')}
          </Button>
        </div>
      </Card>
    </div>
  );
}
