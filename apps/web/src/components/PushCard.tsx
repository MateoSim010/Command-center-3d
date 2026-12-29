import type { PushSubscription } from '@acc/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  createPushSubscription,
  deletePushSubscription,
  fetchPushKey,
  pushKeys,
  usePushDevices,
  useRemovePushDevice,
  useTestPush,
} from '../api/push.js';
import { relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { disablePush, enablePush, pushSupported, usePushEnabled } from '../notify.js';
import { Button, Card, FormError } from './ui.js';

function PushDeviceRow({ device, mine }: { device: PushSubscription; mine: boolean }) {
  const t = useT();
  const { language } = usePreferences();
  const errorText = useErrorText();
  const remove = useRemovePushDevice();
  const test = useTestPush();
  const result = test.data;
  return (
    <li className="border-t border-line py-3 first:border-t-0" data-testid="push-device">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <BellRing className="size-5 shrink-0 text-muted" aria-hidden />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">
              {device.label || device.service}
              {mine && (
                <span className="ml-2 text-xs font-normal text-muted">{t('push.thisDevice')}</span>
              )}
            </p>
            <p className="mt-0.5 text-xs text-muted">
              {t('push.via', { service: device.service })} ·{' '}
              {device.lastSentAt
                ? t('push.lastSent', {
                    when: relativeTime(device.lastSentAt, new Date(), language),
                  })
                : t('push.neverSent')}
              {device.failures > 0 && (
                <span className="text-warn">
                  {' '}
                  · {t('push.failing', { count: device.failures })}
                </span>
              )}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            disabled={test.isPending}
            onClick={() => test.mutate(device.id)}
          >
            {t('push.test')}
          </Button>
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            disabled={remove.isPending}
            onClick={() => remove.mutate(device.id)}
          >
            {t('push.remove')}
          </Button>
        </div>
      </div>
      {result && (
        <p role="status" className="mt-2 text-xs text-muted">
          {result.sent > 0 ? t('push.testSent') : t('push.testFailed')}
        </p>
      )}
      <FormError message={remove.error ? errorText(remove.error) : null} />
    </li>
  );
}

/**
 * Web Push (Phase 11 · M62, TDR 0068): alerts on this device while the app is closed, through
 * the browser's push service, encrypted for this device; and every device that gets them.
 */
export function PushCard() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const qc = useQueryClient();
  const devices = usePushDevices();
  const mine = usePushEnabled();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<'denied' | 'unavailable' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const supported = pushSupported();
  const list = devices.data ?? [];
  const on = mine !== null && list.some((d) => d.id === mine);

  // The server removed this device (the push service no longer knew it): it is off here too.
  useEffect(() => {
    if (mine && devices.data && !devices.data.some((d) => d.id === mine)) {
      void disablePush(() => Promise.resolve());
    }
  }, [mine, devices.data]);

  async function toggle() {
    setBusy(true);
    setProblem(null);
    setError(null);
    try {
      if (on) {
        await disablePush(deletePushSubscription);
      } else {
        const result = await enablePush({
          publicKey: fetchPushKey,
          save: createPushSubscription,
          lang: language,
        });
        if (result !== 'on') setProblem(result);
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: pushKeys.devices });
    }
  }

  return (
    <Card>
      <div data-testid="push-card">
        <h2 className="font-medium">{t('push.title')}</h2>
        <p className="mt-1 text-xs text-muted">{t('push.intro')}</p>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm">{t('push.thisDeviceTitle')}</p>
            <p className="text-xs text-faint">
              {supported ? t('push.hint') : t('push.unsupported')}
            </p>
            {problem && (
              <p role="alert" className="mt-1 text-xs text-warn">
                {problem === 'denied' ? t('device.notificationsDenied') : t('push.unavailable')}
              </p>
            )}
          </div>
          <Button
            variant={on ? 'ghost' : 'primary'}
            disabled={!supported || busy}
            data-testid="push-toggle"
            onClick={() => void toggle()}
          >
            {on ? t('push.off') : t('push.on')}
          </Button>
        </div>
        <FormError message={error ? errorText(error) : null} />
        <h3 className="mt-5 text-sm font-medium">{t('push.devices')}</h3>
        {list.length === 0 ? (
          <p className="mt-1 text-xs text-muted">{t('push.none')}</p>
        ) : (
          <ul className="mt-1" data-testid="push-devices">
            {list.map((d) => (
              <PushDeviceRow key={d.id} device={d} mine={d.id === mine} />
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
