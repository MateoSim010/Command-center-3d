import { useQuietHours, useUpdateQuietHours } from '../api/notifications.js';
import { browserTimeZone } from '../format.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';
import { Card, FormError } from './ui.js';

const ENDS: ['from' | 'until', MessageKey][] = [
  ['from', 'quiet.from'],
  ['until', 'quiet.until'],
];

/**
 * Quiet hours (Phase 11 · M65, TDR 0071): from one time to another only urgent alerts go to the
 * owner's devices; the rest waits in the inbox and comes as one afterwards.
 */
export function QuietHoursCard() {
  const t = useT();
  const errorText = useErrorText();
  const quiet = useQuietHours();
  const update = useUpdateQuietHours();
  const q = quiet.data;
  return (
    <Card>
      <div data-testid="quiet-hours">
        <h2 className="font-medium">{t('quiet.title')}</h2>
        <p className="mt-1 text-xs text-muted">{t('quiet.intro')}</p>
        {q && (
          <div className="mt-4 flex flex-col gap-3 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={q.from !== null}
                disabled={update.isPending}
                onChange={(e) =>
                  update.mutate(
                    e.target.checked
                      ? { from: '22:00', until: '07:00', timeZone: browserTimeZone() }
                      : { from: null },
                  )
                }
              />
              {t('quiet.on')}
            </label>
            {q.from !== null && (
              <>
                {ENDS.map(([end, label]) => (
                  <label key={end} className="flex flex-wrap items-center justify-between gap-2">
                    <span>{t(label)}</span>
                    <input
                      type="time"
                      aria-label={t(label)}
                      className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm"
                      value={q[end] ?? ''}
                      disabled={update.isPending}
                      onChange={(e) =>
                        e.target.value &&
                        update.mutate({ [end]: e.target.value, timeZone: browserTimeZone() })
                      }
                    />
                  </label>
                ))}
                <p className="text-xs text-faint">{t('daily.timeZone', { zone: q.timeZone })}</p>
              </>
            )}
          </div>
        )}
        <FormError message={errorText(quiet.error ?? update.error)} />
      </div>
    </Card>
  );
}
