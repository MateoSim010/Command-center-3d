import { NOTIFICATION_KINDS, NOTIFY_LEVELS, type NotifyLevel } from '@acc/contracts';
import { useNotifySettings, useUpdateNotifySettings } from '../api/notifications.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';
import { KIND_SETTING } from './notifications.js';
import { Card, FormError } from './ui.js';

const LEVEL: Record<NotifyLevel, MessageKey> = {
  off: 'inbox.level.off',
  inbox: 'inbox.level.inbox',
  alert: 'inbox.level.alert',
};

/** What each kind of notification does (M58): off, only the inbox, or also this device. */
export function NotifyKindsCard() {
  const t = useT();
  const errorText = useErrorText();
  const settings = useNotifySettings();
  const update = useUpdateNotifySettings();
  return (
    <Card>
      <h2 className="font-medium" id="notifications">
        {t('inbox.settingsTitle')}
      </h2>
      <p className="mt-1 text-xs text-muted">{t('inbox.settingsIntro')}</p>
      {settings.data && (
        <div className="mt-4 flex flex-col gap-3">
          {NOTIFICATION_KINDS.map((kind) => (
            <label
              key={kind}
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
              htmlFor={`notify-${kind}`}
            >
              <span>{t(KIND_SETTING[kind])}</span>
              <select
                id={`notify-${kind}`}
                className="rounded-lg border border-line bg-bg px-2 py-1.5 text-sm"
                value={settings.data[kind]}
                disabled={update.isPending}
                onChange={(e) => update.mutate({ [kind]: e.target.value as NotifyLevel })}
              >
                {NOTIFY_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {t(LEVEL[level])}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      <FormError message={errorText(settings.error ?? update.error)} />
    </Card>
  );
}
