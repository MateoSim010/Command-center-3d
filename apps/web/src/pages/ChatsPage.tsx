import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  type ConversationFilter,
  useConversations,
  useCreateConversation,
} from '../api/conversations.js';
import { useProjects } from '../api/projects.js';
import { ConversationList } from '../components/ConversationList.js';
import { Button, FormError } from '../components/ui.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';

const TABS: { key: string; label: MessageKey; filter: ConversationFilter }[] = [
  { key: 'all', label: 'chats.all', filter: {} },
  { key: 'inbox', label: 'chats.inbox', filter: { inbox: true } },
  { key: 'archived', label: 'chats.archived', filter: { archived: true } },
];

export function ChatsPage() {
  const [tab, setTab] = useState('all');
  const active = TABS.find((x) => x.key === tab) ?? TABS[0]!;
  const conversations = useConversations(active.filter);
  const projects = useProjects();
  const create = useCreateConversation();
  const navigate = useNavigate();
  const t = useT();
  const errorText = useErrorText();

  const projectName = (id: string | null) =>
    id ? (projects.data?.find((p) => p.id === id)?.name ?? t('chats.project')) : t('chats.inbox');

  const newChat = async () => {
    const c = await create.mutateAsync({});
    void navigate(`/chats/${c.id}`);
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{t('chats.title')}</h1>
        <Button onClick={() => void newChat()} disabled={create.isPending}>
          <Plus className="size-4" aria-hidden /> {t('chats.new')}
        </Button>
      </div>
      <FormError message={errorText(create.error)} />

      <div role="tablist" aria-label={t('chats.filter')} className="flex gap-1">
        {TABS.map((tab_) => (
          <button
            key={tab_.key}
            role="tab"
            type="button"
            aria-selected={tab_.key === tab}
            onClick={() => setTab(tab_.key)}
            className={`rounded-lg px-3 py-1.5 text-sm ${tab_.key === tab ? 'bg-raised text-fg' : 'text-muted hover:text-fg'}`}
          >
            {t(tab_.label)}
          </button>
        ))}
      </div>

      <ConversationList
        error={errorText(conversations.error)}
        conversations={conversations.data}
        empty={tab === 'archived' ? t('chats.emptyArchived') : t('chats.empty')}
        describe={(c) => projectName(c.projectId)}
      />
    </div>
  );
}
