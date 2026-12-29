import { Plus } from 'lucide-react';
import { useId, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  type ConversationFilter,
  useConversations,
  useCreateConversation,
} from '../api/conversations.js';
import { useProjects } from '../api/projects.js';
import { FilterField } from '../components/FilterField.js';
import { matchesFilter } from '../filter.js';
import { ConversationList } from '../components/ConversationList.js';
import { TabList, TabPanel } from '../components/Tabs.js';
import { Button, FormError } from '../components/ui.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';

const TABS: { key: string; label: MessageKey; filter: ConversationFilter }[] = [
  { key: 'all', label: 'chats.all', filter: {} },
  { key: 'inbox', label: 'chats.inbox', filter: { inbox: true } },
  { key: 'archived', label: 'chats.archived', filter: { archived: true } },
];

export function ChatsPage() {
  const tabsId = useId();
  const [tab, setTab] = useState('all');
  const [query, setQuery] = useState('');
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

      <TabList
        id={tabsId}
        label={t('chats.filter')}
        tabs={TABS.map((x) => ({ key: x.key, label: t(x.label) }))}
        active={active.key}
        onChange={setTab}
        className="flex gap-1"
        tabClass={(selected) =>
          `rounded-lg px-3 py-1.5 text-sm ${selected ? 'bg-raised text-fg' : 'text-muted hover:text-fg'}`
        }
      />

      <TabPanel id={tabsId} active={active.key} className="flex flex-col gap-3">
        <FilterField label={t('chats.search')} value={query} onChange={setQuery} />
        <ConversationList
          error={errorText(conversations.error)}
          conversations={conversations.data?.filter((c) => matchesFilter(query, c.title))}
          empty={t(
            conversations.data?.length
              ? 'chats.noMatch'
              : tab === 'archived'
                ? 'chats.emptyArchived'
                : 'chats.empty',
          )}
          describe={(c) => projectName(c.projectId)}
        />
      </TabPanel>
    </div>
  );
}
