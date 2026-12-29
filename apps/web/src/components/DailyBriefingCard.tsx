import { useDailyBriefing, useUpdateDailyBriefing } from '../api/briefing.js';
import { browserTimeZone } from '../format.js';
import { useErrorText, useT } from '../i18n/index.js';
import { Card, FormError } from './ui.js';

/**
 * The daily briefing (Phase 11 · M64, TDR 0070): a notification at a time the owner chooses with
 * what happened since yesterday, and spoken by a voice satellite that runs.
 */
export function DailyBriefingCard() {
  const t = useT();
  const errorText = useErrorText();
  const daily = useDailyBriefing();
  const update = useUpdateDailyBriefing();
  const d = daily.data;
  return (
    <Card>
      <div data-testid="daily-briefing">
        <h2 className="font-medium">{t('daily.title')}</h2>
        <p className="mt-1 text-xs text-muted">{t('daily.intro')}</p>
        {d && (
          <div className="mt-4 flex flex-col gap-3 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={d.time !== null}
                disabled={update.isPending}
                onChange={(e) =>
                  update.mutate({
                    time: e.target.checked ? '08:00' : null,
                    timeZone: browserTimeZone(),
                  })
                }
              />
              {t('daily.on')}
            </label>
            {d.time !== null && (
              <>
                <label className="flex flex-wrap items-center justify-between gap-2">
                  <span>{t('daily.time')}</span>
                  <input
                    type="time"
                    aria-label={t('daily.time')}
                    className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm"
                    value={d.time}
                    disabled={update.isPending}
                    onChange={(e) =>
                      e.target.value &&
                      update.mutate({ time: e.target.value, timeZone: browserTimeZone() })
                    }
                  />
                </label>
                <p className="text-xs text-faint">{t('daily.timeZone', { zone: d.timeZone })}</p>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={d.speak}
                    disabled={update.isPending}
                    onChange={(e) => update.mutate({ speak: e.target.checked })}
                  />
                  {t('daily.speak')}
                </label>
              </>
            )}
          </div>
        )}
        <FormError message={update.error ? errorText(update.error) : null} />
      </div>
    </Card>
  );
}
