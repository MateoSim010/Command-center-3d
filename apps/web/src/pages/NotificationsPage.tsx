import type { Notification } from '@acc/contracts';
import { CheckCheck, Circle, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  useActOnNotification,
  useDeleteNotification,
  useNotifications,
  useReadAll,
  useSetRead,
} from '../api/notifications.js';
import { PRIORITY } from '../components/tasks.js';
import { ACTION_LABEL, PRIORITY_CLASS, useNotificationText } from '../components/notifications.js';
import { Button, Card, FormError } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';

function Item({ n }: { n: Notification }) {
  const t = useT();
  const { language } = usePreferences();
  const text = useNotificationText();
  const setRead = useSetRead();
  const remove = useDeleteNotification();
  const act = useActOnNotification();
  const errorText = useErrorText();
  const [heading, body] = text(n);
  const open = () => {
    if (!n.read) setRead.mutate({ id: n.id, read: true });
  };
  return (
    <li
      className={`flex items-start gap-3 rounded-xl border p-3 ${
        n.read ? 'border-line' : 'border-accent/50 bg-raised/40'
      }`}
      data-testid="notification-item"
      data-read={n.read}
    >
      <Circle
        className={`mt-1.5 size-2.5 shrink-0 ${n.read ? 'text-transparent' : 'fill-accent text-accent'}`}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        {n.link ? (
          <Link to={n.link} onClick={open} className="text-sm font-medium hover:underline">
            {heading}
          </Link>
        ) : (
          <p className="text-sm font-medium">{heading}</p>
        )}
        {body && <p className="mt-0.5 line-clamp-3 text-sm text-muted">{body}</p>}
        <p className="mt-1 text-xs text-faint">
          <span className={PRIORITY_CLASS[n.priority]}>{t(PRIORITY[n.priority])}</span> ·{' '}
          {relativeTime(n.createdAt, new Date(), language)}
          {!n.read && <span className="sr-only"> · {t('inbox.unread')}</span>}
        </p>
        {n.actions.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2" data-testid="notification-actions">
            {n.actions.map((action) => (
              <Button
                key={action}
                variant={action === 'decline' ? 'ghost' : 'primary'}
                className="px-2.5 py-1.5 text-xs"
                disabled={act.isPending}
                onClick={() => act.mutate({ id: n.id, action })}
              >
                {t(ACTION_LABEL[action])}
              </Button>
            ))}
          </div>
        )}
        <FormError message={act.error ? errorText(act.error) : null} />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          className="text-xs"
          disabled={setRead.isPending}
          onClick={() => setRead.mutate({ id: n.id, read: !n.read })}
        >
          {t(n.read ? 'inbox.markUnread' : 'inbox.markRead')}
        </Button>
        <Button
          variant="ghost"
          aria-label={t('inbox.delete')}
          disabled={remove.isPending}
          onClick={() => remove.mutate(n.id)}
        >
          <Trash2 className="size-4" aria-hidden />
        </Button>
      </div>
    </li>
  );
}

/** Notifications (M58): what happened and what needs the owner, newest first. */
export function NotificationsPage() {
  const t = useT();
  const errorText = useErrorText();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const inbox = useNotifications(unreadOnly);
  const readAll = useReadAll();
  const items = inbox.data?.notifications ?? [];
  const unread = inbox.data?.unread ?? 0;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('nav.notifications')}</h1>
          <p className="mt-1 text-sm text-muted">{t('inbox.intro')}</p>
        </div>
        <Link to="/settings#notifications" className="text-sm text-accent hover:underline">
          {t('inbox.settingsLink')}
        </Link>
      </div>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={unreadOnly}
              onChange={(e) => setUnreadOnly(e.target.checked)}
            />
            {t('inbox.onlyUnread')}
          </label>
          <Button
            variant="ghost"
            disabled={unread === 0 || readAll.isPending}
            onClick={() => readAll.mutate(undefined)}
          >
            <CheckCheck className="size-4" aria-hidden /> {t('inbox.readAll')}
          </Button>
        </div>
        <FormError message={errorText(inbox.error ?? readAll.error)} />
        {inbox.data && items.length === 0 ? (
          <p className="mt-4 text-sm text-faint">
            {t(unreadOnly ? 'inbox.noneUnread' : 'inbox.none')}
          </p>
        ) : (
          <ul className="mt-4 flex flex-col gap-2" aria-label={t('nav.notifications')}>
            {items.map((n) => (
              <Item key={n.id} n={n} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
