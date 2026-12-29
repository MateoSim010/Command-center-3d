import type { Conversation } from '@acc/contracts';
import { MessageSquare } from 'lucide-react';
import { Link } from 'react-router';
import { relativeTime } from '../format.js';
import { usePreferences, useT } from '../i18n/index.js';

export function ConversationList({
  conversations,
  empty,
  describe,
  error,
}: {
  conversations: Conversation[] | undefined;
  empty: string;
  /** Shown instead of the list when loading failed. */
  error?: string | null;
  /** Optional secondary label, e.g. the project or workstream name. */
  describe?: (c: Conversation) => string | null;
}) {
  const t = useT();
  const { language } = usePreferences();
  if (error)
    return (
      <p className="py-6 text-sm text-danger" role="alert">
        {error}
      </p>
    );
  if (!conversations) return <p className="py-6 text-sm text-faint">{t('app.loading')}</p>;
  if (conversations.length === 0) return <p className="py-6 text-sm text-faint">{empty}</p>;
  return (
    <ul className="divide-y divide-line" aria-label={t('chats.listLabel')}>
      {conversations.map((c) => {
        const label = describe?.(c);
        return (
          <li key={c.id}>
            <Link
              to={`/chats/${c.id}`}
              className="flex items-center gap-3 rounded-lg px-2 py-3 hover:bg-raised"
            >
              <MessageSquare className="size-4 shrink-0 text-faint" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm">{c.title}</span>
              {label && <span className="truncate text-xs text-faint">{label}</span>}
              <time dateTime={c.updatedAt} className="shrink-0 text-xs text-faint">
                {relativeTime(c.updatedAt, new Date(), language)}
              </time>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
