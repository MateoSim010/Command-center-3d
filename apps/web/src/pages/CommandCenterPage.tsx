import type { User } from '@acc/contracts';
import { useNavigate } from 'react-router';
import { useConversations, useStartConversation } from '../api/conversations.js';
import { PendingApprovalsCard } from '../components/Approvals.js';
import { BriefingCard } from '../components/BriefingCard.js';
import { Composer } from '../components/Composer.js';
import { ConversationList } from '../components/ConversationList.js';
import { PresenceOrb } from '../components/AiPresence.js';
import { SpatialHome } from '../components/SpatialHome.js';
import { FormError } from '../components/ui.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';
import { useHomeMode, useMediaQuery, WIDE } from '../homePreference.js';
import { usePresence } from '../presence.js';

function greetingKey(date: Date): MessageKey {
  const h = date.getHours();
  if (h < 6) return 'home.night';
  if (h < 12) return 'home.morning';
  if (h < 18) return 'home.afternoon';
  return 'home.evening';
}

/**
 * Clean landing experience (spec §5.2) — deliberately not an analytics dashboard. On a wide
 * screen it is the spatial world (Phase 8 · M47) unless the owner chose the flat page here.
 */
export function CommandCenterPage({ user }: { user: User }) {
  const start = useStartConversation();
  const recent = useConversations();
  const navigate = useNavigate();
  const t = useT();
  const errorText = useErrorText();
  usePresence('thinking', start.isPending);
  const mode = useHomeMode();
  const wide = useMediaQuery(WIDE);

  const onSend = async (content: string) => {
    const conversation = await start.mutateAsync(content);
    void navigate(`/chats/${conversation.id}`, { state: { autoRespond: true } });
  };

  const composer = (
    <>
      <FormError message={errorText(start.error)} />
      <Composer
        autoFocus
        placeholder={t('home.placeholder')}
        onSend={onSend}
        footer={t('home.footer')}
      />
    </>
  );

  // The world holds its own conversation (M48): replies stay in it and can take the owner
  // into a space.
  if (mode === 'spatial' && wide)
    return <SpatialHome user={user} greeting={t(greetingKey(new Date()))} />;

  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col items-center justify-center gap-8 px-6 py-16">
      <PresenceOrb size={96} />
      <h1 className="text-center text-3xl font-semibold tracking-tight">
        {t('home.greeting', { greeting: t(greetingKey(new Date())), name: user.displayName })}
      </h1>

      <div className="w-full">{composer}</div>

      <div className="w-full">
        <BriefingCard />
      </div>

      <div className="w-full">
        <PendingApprovalsCard />
      </div>

      {recent.data && recent.data.length > 0 && (
        <section className="w-full" aria-labelledby="recent-heading">
          <h2
            id="recent-heading"
            className="mb-1 text-xs font-medium uppercase tracking-wide text-faint"
          >
            {t('home.recent')}
          </h2>
          <ConversationList conversations={recent.data.slice(0, 5)} empty="" />
        </section>
      )}
    </div>
  );
}
