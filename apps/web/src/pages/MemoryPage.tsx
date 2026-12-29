import { MAX_MEMORY_TEXT, MEMORY_KINDS, type Memory, type MemoryKind } from '@acc/contracts';
import { Brain, Check, Pencil, Pin, PinOff, Trash2, X } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Link } from 'react-router';
import {
  useClearMemories,
  useCreateMemory,
  useDeleteMemory,
  useMemories,
  useUpdateMemory,
} from '../api/memories.js';
import { useProjects } from '../api/projects.js';
import { Button, Card, FormError } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const fieldClass =
  'rounded-lg border border-line bg-bg px-3 py-2.5 text-sm text-fg focus:border-accent focus:outline-none';

const KIND: Record<MemoryKind, MessageKey> = {
  fact: 'memory.kind.fact',
  preference: 'memory.kind.preference',
  lesson: 'memory.kind.lesson',
  conversation: 'memory.kind.conversation',
};

function AddMemoryCard() {
  const t = useT();
  const errorText = useErrorText();
  const projects = useProjects();
  const create = useCreateMemory();
  const id = useId();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<MemoryKind>('fact');
  const [projectId, setProjectId] = useState('');
  const [pinned, setPinned] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate(
      { text, kind, projectId: projectId || null, pinned },
      {
        onSuccess: () => {
          setText('');
          setPinned(false);
        },
      },
    );
  }

  return (
    <Card>
      <h2 className="font-medium">{t('memory.add')}</h2>
      <form onSubmit={submit} className="mt-3 flex flex-col gap-3" aria-label={t('memory.add')}>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-text`} className="text-sm text-muted">
            {t('memory.text')}
          </label>
          <textarea
            id={`${id}-text`}
            rows={2}
            maxLength={MAX_MEMORY_TEXT}
            className={fieldClass}
            value={text}
            placeholder={t('memory.textPlaceholder')}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-kind`} className="text-sm text-muted">
              {t('memory.kind')}
            </label>
            <select
              id={`${id}-kind`}
              className={fieldClass}
              value={kind}
              onChange={(e) => setKind(e.target.value as MemoryKind)}
            >
              {MEMORY_KINDS.filter((k) => k !== 'conversation').map((k) => (
                <option key={k} value={k}>
                  {t(KIND[k])}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-scope`} className="text-sm text-muted">
              {t('memory.scope')}
            </label>
            <select
              id={`${id}-scope`}
              className={fieldClass}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">{t('memory.everywhere')}</option>
              {projects.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={pinned}
            onChange={(e) => setPinned(e.target.checked)}
          />
          <span>
            {t('memory.pinned')}
            <span className="block text-xs text-faint">{t('memory.pinnedHint')}</span>
          </span>
        </label>
        <div>
          <Button type="submit" disabled={!text.trim() || create.isPending}>
            <Brain className="size-4" aria-hidden /> {t('memory.save')}
          </Button>
        </div>
        <FormError message={errorText(create.error)} />
      </form>
    </Card>
  );
}

function MemoryItem({ memory }: { memory: Memory }) {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const update = useUpdateMemory();
  const remove = useDeleteMemory();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(memory.text);
  const proposed = memory.status === 'proposed';
  const busy = update.isPending || remove.isPending;

  return (
    <li className="rounded-xl border border-line p-3" data-testid="memory-item">
      <div className="flex flex-wrap items-center gap-2 text-xs text-faint">
        <span className="rounded-full border border-line px-2 py-0.5">{t(KIND[memory.kind])}</span>
        <span>{memory.projectName ?? t('memory.everywhere')}</span>
        {memory.pinned && (
          <span className="flex items-center gap-1 text-accent">
            <Pin className="size-3" aria-hidden /> {t('memory.pinnedShort')}
          </span>
        )}
        {proposed && (
          <span className="rounded-full bg-warn/15 px-2 py-0.5 text-warn">
            {t('memory.proposed')}
          </span>
        )}
      </div>
      {editing ? (
        <div className="mt-2 flex flex-col gap-2">
          <label className="sr-only" htmlFor={`edit-${memory.id}`}>
            {t('memory.text')}
          </label>
          <textarea
            id={`edit-${memory.id}`}
            rows={3}
            maxLength={MAX_MEMORY_TEXT}
            className={fieldClass}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="flex gap-2">
            <Button
              disabled={!draft.trim() || busy}
              onClick={() =>
                update.mutate(
                  { id: memory.id, body: { text: draft } },
                  { onSuccess: () => setEditing(false) },
                )
              }
            >
              <Check className="size-4" aria-hidden /> {t('memory.saveChange')}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(memory.text);
                setEditing(false);
              }}
            >
              {t('memory.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <p className="mt-2 whitespace-pre-wrap text-sm">{memory.text}</p>
      )}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-faint">
          {memory.sourceKind === 'agent_run' && memory.sourceId ? (
            <Link to={`/activity/runs/${memory.sourceId}`} className="underline hover:text-fg">
              {t('memory.fromRun')}
            </Link>
          ) : memory.sourceKind === 'conversation' && memory.sourceId ? (
            <Link to={`/chats/${memory.sourceId}`} className="underline hover:text-fg">
              {t('memory.fromConversation')}
            </Link>
          ) : (
            t('memory.fromYou')
          )}{' '}
          · {relativeTime(memory.createdAt, new Date(), language)} ·{' '}
          {memory.lastUsedAt
            ? t('memory.used', {
                count: memory.uses,
                when: relativeTime(memory.lastUsedAt, new Date(), language),
              })
            : t('memory.notUsed')}
        </p>
        <div className="flex items-center gap-1">
          {proposed ? (
            <>
              <Button
                disabled={busy}
                onClick={() => update.mutate({ id: memory.id, body: { status: 'approved' } })}
              >
                <Check className="size-4" aria-hidden /> {t('memory.keep')}
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => remove.mutate(memory.id)}>
                <X className="size-4" aria-hidden /> {t('memory.discard')}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="ghost"
                aria-label={t('memory.edit')}
                disabled={busy || editing}
                onClick={() => setEditing(true)}
              >
                <Pencil className="size-4" aria-hidden />
              </Button>
              <Button
                variant="ghost"
                aria-label={t(memory.pinned ? 'memory.unpin' : 'memory.pin')}
                disabled={busy}
                onClick={() => update.mutate({ id: memory.id, body: { pinned: !memory.pinned } })}
              >
                {memory.pinned ? (
                  <PinOff className="size-4" aria-hidden />
                ) : (
                  <Pin className="size-4" aria-hidden />
                )}
              </Button>
              <Button
                variant="ghost"
                aria-label={t('memory.delete')}
                disabled={busy}
                onClick={() => remove.mutate(memory.id)}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </>
          )}
        </div>
      </div>
      <FormError message={errorText(update.error ?? remove.error)} />
    </li>
  );
}

/** Memory (M57): everything the assistant and the agents may remember, to see, change or delete. */
export function MemoryPage() {
  const t = useT();
  const errorText = useErrorText();
  const searchId = useId();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const memories = useMemories(query);
  const clear = useClearMemories();
  const [confirmClear, setConfirmClear] = useState(false);
  const proposed = memories.data?.filter((m) => m.status === 'proposed') ?? [];
  const kept = memories.data?.filter((m) => m.status === 'approved') ?? [];

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-semibold">{t('nav.memory')}</h1>
        <p className="mt-1 text-sm text-muted">{t('memory.intro')}</p>
      </div>
      <AddMemoryCard />
      {proposed.length > 0 && (
        <Card>
          <h2 className="font-medium">{t('memory.proposals')}</h2>
          <p className="mt-1 text-xs text-faint">{t('memory.proposalsHint')}</p>
          <ul className="mt-3 flex flex-col gap-2" aria-label={t('memory.proposals')}>
            {proposed.map((m) => (
              <MemoryItem key={m.id} memory={m} />
            ))}
          </ul>
        </Card>
      )}
      <Card>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="font-medium">{t('memory.kept')}</h2>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(search.trim());
            }}
          >
            <label htmlFor={searchId} className="sr-only">
              {t('memory.search')}
            </label>
            <input
              id={searchId}
              type="search"
              className={fieldClass}
              placeholder={t('memory.search')}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                if (!e.target.value) setQuery('');
              }}
            />
          </form>
        </div>
        <FormError message={errorText(memories.error)} />
        {memories.data && kept.length === 0 ? (
          <p className="mt-3 text-sm text-faint">{t(query ? 'memory.noneFound' : 'memory.none')}</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2" aria-label={t('memory.kept')}>
            {kept.map((m) => (
              <MemoryItem key={m.id} memory={m} />
            ))}
          </ul>
        )}
      </Card>
      {(memories.data?.length ?? 0) > 0 && !query && (
        <div className="flex flex-wrap items-center gap-3">
          {confirmClear ? (
            <>
              <p className="text-sm text-danger">{t('memory.clearConfirm')}</p>
              <Button
                disabled={clear.isPending}
                onClick={() => clear.mutate(undefined, { onSuccess: () => setConfirmClear(false) })}
              >
                {t('memory.clearYes')}
              </Button>
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                {t('memory.cancel')}
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setConfirmClear(true)}>
              <Trash2 className="size-4" aria-hidden /> {t('memory.clear')}
            </Button>
          )}
          <FormError message={errorText(clear.error)} />
        </div>
      )}
    </div>
  );
}
