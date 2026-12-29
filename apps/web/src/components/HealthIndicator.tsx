import { useQuery } from '@tanstack/react-query';
import { fetchHealth } from '../api/health.js';
import { useT } from '../i18n/index.js';

/** Real API + database status, polled every 30 s. */
export function useHealth() {
  return useQuery({ queryKey: ['health'], queryFn: () => fetchHealth(), refetchInterval: 30_000 });
}

export function HealthIndicator({ compact = false }: { compact?: boolean }) {
  const { data } = useHealth();
  const t = useT();
  const state =
    data === undefined
      ? 'pending'
      : data.kind === 'ok' && data.health.status === 'ok'
        ? 'ok'
        : 'error';
  const label =
    state === 'pending'
      ? t('health.checking')
      : state === 'ok'
        ? t('health.ok')
        : data?.kind === 'ok'
          ? t('health.dbDown')
          : t('health.unreachable');
  const color = state === 'ok' ? 'bg-ok' : state === 'error' ? 'bg-danger' : 'bg-faint';

  return (
    <div
      className="flex items-center gap-2 text-xs text-muted"
      data-testid="health-indicator"
      data-status={state}
      title={label}
    >
      <span className={`size-2 shrink-0 rounded-full ${color}`} aria-hidden />
      {compact ? (
        <span className="sr-only">{label}</span>
      ) : (
        <span className="truncate">{label}</span>
      )}
    </div>
  );
}
