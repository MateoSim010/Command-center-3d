import {
  type ConversationDetail,
  type Message,
  type MessageRetrieval,
  type MessageRouting,
  type MessageSource,
  mayActOnReply,
  type Provider,
} from '@acc/contracts';
import {
  Archive,
  ArchiveRestore,
  Check,
  Globe,
  Pencil,
  RotateCcw,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useConversation, useSendMessage, useUpdateConversation } from '../api/conversations.js';
import { useProject, useProjects } from '../api/projects.js';
import { connectedProvider, useProviders } from '../api/providers.js';
import { useReply } from '../api/reply.js';
import { useUsage } from '../api/usage.js';
import { formatUsd, relativeTime } from '../format.js';
import { CopyReply } from '../components/CopyReply.js';
import { Composer } from '../components/Composer.js';
import { ComputerActions } from '../components/ComputerActions.js';
import { ScreenTaskCard } from '../components/ScreenTaskCard.js';
import { ChangeRequestCard } from '../components/ChangeRequestCard.js';
import { Markdown, plainText } from '../components/Markdown.js';
import { RememberButton } from '../components/RememberButton.js';
import { SaveResult } from '../components/SaveResult.js';
import { SpaceLink } from '../components/spaces/SpaceLink.js';
import type { SpaceSpec } from '../spatial/spaces.js';
import { useSearchSettings } from '../api/research.js';
import { Orb } from '../components/Orb.js';
import { Button, FormError } from '../components/ui.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';
import { candidateNote, routingReason } from '../i18n/routing.js';
import { canSpeak, speak, speechLang, stopSpeaking, useVoicePrefs } from '../voice.js';
import { usePresence } from '../presence.js';
import { notePath } from './KnowledgePage.js';

const linkToSpace = (spec: SpaceSpec) => <SpaceLink spec={spec} />;

function modelName(provider: Provider | undefined, id: string | null): string | null {
  if (!id) return null;
  return provider?.models.find((m) => m.id === id)?.displayName ?? id;
}

export function MessageBubble({
  message,
  liveText,
  provider,
  onChoose,
  projectId,
  space = linkToSpace,
}: {
  message: Message;
  /** How a reply's space block shows (M48): a link here, a button in the world. */
  space?: ((spec: SpaceSpec) => ReactNode) | undefined;
  /** The conversation's project: a saved result goes there. */
  projectId: string | null;
  /** For the newest reply only: a choice button sends that option as the next message. */
  onChoose?: ((option: string) => void) | undefined;
  /** Text streamed so far, while this message is the reply being generated. */
  liveText?: string | undefined;
  provider: Provider | undefined;
}) {
  const t = useT();
  const isUser = message.role === 'user';
  const streaming = liveText !== undefined || message.status === 'streaming';
  const content = liveText ?? message.content;
  const { language } = usePreferences();
  const voice = useVoicePrefs();
  const [speaking, setSpeaking] = useState(false);
  const wasStreaming = useRef(streaming);
  // Written for the owner in this tab just now (M51): its computer actions may run at once.
  const [streamedHere, setStreamedHere] = useState(streaming);
  if (streaming && !streamedHere) setStreamedHere(true);
  const autoRun =
    streamedHere && !streaming && message.status === 'complete' && mayActOnReply(message);
  usePresence('speaking', speaking);
  usePresence('thinking', streaming && !isUser);
  // A reply that just finished is read aloud when the owner asked for that (on this device).
  useEffect(() => {
    if (wasStreaming.current && !streaming && !isUser && voice.readAloud && message.content) {
      setSpeaking(
        speak(plainText(message.content), speechLang(language), () => setSpeaking(false)),
      );
    }
    wasStreaming.current = streaming;
  }, [streaming, isUser, voice.readAloud, message.content, language]);
  return (
    <li className={`flex flex-col gap-1 ${isUser ? 'items-end' : 'items-start'}`}>
      <div
        className={`min-w-0 rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
          isUser ? 'max-w-[85%] bg-raised text-fg' : 'w-full text-fg'
        }`}
        data-role={message.role}
        data-status={streaming ? 'streaming' : message.status}
        aria-busy={streaming || undefined}
      >
        {content &&
          (isUser ? (
            <div className="whitespace-pre-wrap break-words">{content}</div>
          ) : (
            <Markdown
              text={content}
              streaming={streaming}
              onChoose={streaming ? undefined : onChoose}
              space={streaming ? undefined : space}
              computer={
                streaming
                  ? undefined
                  : (actions, index) => (
                      <ComputerActions
                        actions={actions}
                        runKey={`${message.id}:${index}`}
                        auto={autoRun}
                      />
                    )
              }
              screen={
                streaming
                  ? undefined
                  : (spec, index) => (
                      <ScreenTaskCard
                        spec={spec}
                        runKey={`${message.id}:${index}`}
                        projectId={projectId}
                      />
                    )
              }
              change={
                streaming
                  ? undefined
                  : (spec, index) => (
                      <ChangeRequestCard spec={spec} runKey={`${message.id}:${index}`} />
                    )
              }
            />
          ))}
        {streaming && !content && (
          <span className="flex items-center gap-2 text-faint">
            <Orb size={16} state="thinking" /> {t('conv.thinking')}
          </span>
        )}
        {message.status === 'error' && !streaming && (
          <p
            className={`mt-1 text-xs ${message.error === 'Stopped.' ? 'text-faint' : 'text-danger'}`}
            role="note"
          >
            {message.error === 'Stopped.'
              ? t('conv.stopped')
              : (message.error ?? t('conv.replyFailed'))}
          </p>
        )}
        {!isUser && message.retrieval && <ReplySources retrieval={message.retrieval} />}
        {!isUser && !streaming && message.content && <CopyReply text={message.content} />}
        {!isUser && !streaming && message.content && canSpeak() && (
          <button
            type="button"
            className="mt-1 flex items-center gap-1 text-xs text-faint hover:text-muted"
            onClick={() => {
              if (speaking) {
                stopSpeaking();
                setSpeaking(false);
              } else {
                setSpeaking(
                  speak(plainText(message.content), speechLang(language), () => setSpeaking(false)),
                );
              }
            }}
          >
            {speaking ? (
              <VolumeX className="size-3.5" aria-hidden />
            ) : (
              <Volume2 className="size-3.5" aria-hidden />
            )}
            {speaking ? t('voice.stopReading') : t('voice.readAloud')}
          </button>
        )}
        {!isUser && !streaming && message.content && message.status !== 'error' && (
          <SaveResult
            className="mt-1"
            source={{ type: 'message', id: message.id }}
            projectId={projectId}
          />
        )}
        {!isUser && !streaming && message.model && (
          <ReplyMeta message={message} provider={provider} />
        )}
      </div>
      {/* Below the bubble, so the bubble holds only the message itself (M57). */}
      {!streaming && message.content && message.status !== 'error' && (
        <RememberButton
          className="px-4"
          text={message.content}
          conversationId={message.conversationId}
          projectId={projectId}
        />
      )}
    </li>
  );
}

const RELEVANCE_LABEL: Record<MessageSource['relevance'], MessageKey> = {
  high: 'sources.high',
  medium: 'sources.medium',
  low: 'sources.low',
};

/** The project notes given to the model with a reply (spec §6.5), with location and freshness. */
function ReplySources({ retrieval }: { retrieval: MessageRetrieval }) {
  const t = useT();
  const { language } = usePreferences();
  if (retrieval.outcome === 'no_resources') return null;
  if (retrieval.outcome !== 'used') {
    return (
      <p className="mt-1 text-xs text-faint" data-testid="reply-sources">
        {retrieval.outcome === 'off' ? t('sources.off') : t('sources.noMatches')}
      </p>
    );
  }
  return (
    <details className="mt-1 text-xs text-faint" data-testid="reply-sources">
      <summary className="cursor-pointer list-none hover:text-muted">
        {t('sources.summary', { count: retrieval.sources.length })}
      </summary>
      <div className="mt-1.5 rounded-lg border border-line p-2.5 text-muted">
        <ol aria-label={t('sources.title')} className="flex flex-col gap-2">
          {retrieval.sources.map((s) => (
            <li key={s.n}>
              <Link
                to={notePath(s.resourceId, s.path)}
                className="font-medium text-fg hover:text-accent"
              >
                [{s.n}] {s.title}
              </Link>
              {s.heading && <span className="text-faint"> › {s.heading}</span>}
              <p className="text-faint">
                {s.resourceLabel} · <span className="font-mono">{s.path}</span> · {s.deviceName}
              </p>
              <p className="text-faint">
                {t(RELEVANCE_LABEL[s.relevance])} ·{' '}
                {t('sources.changed', { when: relativeTime(s.modifiedAt, new Date(), language) })}
                {s.syncedAt &&
                  ` · ${t('sources.synced', { when: relativeTime(s.syncedAt, new Date(), language) })}`}
              </p>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-faint">
          {t('sources.meta', {
            folders: retrieval.resourcesSearched,
            ms: retrieval.durationMs,
          })}
          {retrieval.method === 'words_and_meaning' && ` ${t('sources.byMeaning')}`}
        </p>
      </div>
    </details>
  );
}

const MODE_LABEL: Record<MessageRouting['mode'], MessageKey> = {
  auto: 'routing.auto',
  manual: 'routing.manual',
  project: 'routing.project',
};

/** Model, how it was chosen and what it cost, with the full routing explanation on demand. */
function ReplyMeta({ message, provider }: { message: Message; provider: Provider | undefined }) {
  const t = useT();
  const { language } = usePreferences();
  const name = (id: string) => modelName(provider, id) ?? id;
  const routing = message.routing;
  const fellBack = routing !== null && message.model !== null && routing.model !== message.model;
  return (
    <details className="group mt-1 text-xs text-faint">
      <summary className="cursor-pointer list-none hover:text-muted" data-testid="reply-meta">
        {routing && `${t(MODE_LABEL[routing.mode])} · `}
        {modelName(provider, message.model)}
        {message.costUsd !== null && ` · ${formatUsd(message.costUsd)}`}
        <span className="ml-1 opacity-0 group-hover:opacity-100">· {t('conv.why')}</span>
      </summary>
      {routing && (
        <div className="mt-1.5 flex flex-col gap-1 rounded-lg border border-line p-2.5 text-muted">
          <p data-testid="routing-reason">{routingReason(routing, language, name)}</p>
          {fellBack && message.model && (
            <p>
              {t('conv.fellBack', {
                requested: name(routing.model),
                answered: name(message.model),
              })}
            </p>
          )}
          <ul className="mt-1 flex flex-col gap-0.5">
            {routing.candidates.map((c) => (
              <li key={c.model} className={c.selected ? 'text-fg' : ''}>
                {c.selected ? '✓' : '·'} {modelName(provider, c.model)}
                {c.note && !c.selected && (
                  <span className="text-faint"> — {candidateNote(c.note, language)}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}

/** Budgets that apply to this conversation and need attention. */
function BudgetNotice({ projectId }: { projectId: string | null }) {
  const t = useT();
  const usage = useUsage();
  const relevant = (usage.data?.budgets ?? []).filter(
    (b) => (b.projectId === null || b.projectId === projectId) && b.state !== 'ok',
  );
  const blocked = relevant.find((b) => b.state === 'exceeded' && b.hardLimit);
  const shown = blocked ?? relevant[0];
  if (!shown) return null;
  return (
    <p
      role="status"
      className={`mb-2 rounded-lg border px-3 py-2 text-xs ${
        blocked ? 'border-danger/40 text-danger' : 'border-warn/40 text-warn'
      }`}
    >
      {t(shown.projectId ? 'budget.noticeProject' : 'budget.noticeGlobal', {
        spent: formatUsd(shown.spentUsd),
        limit: formatUsd(shown.monthlyLimitUsd),
      })}{' '}
      {blocked
        ? t('budget.paused')
        : shown.state === 'exceeded'
          ? t('budget.softPassed')
          : t('budget.approaching')}{' '}
      <Link
        to={shown.projectId ? `/projects/${shown.projectId}` : '/settings'}
        className="underline"
      >
        {t('budget.adjust')}
      </Link>
    </p>
  );
}

/** Whether the conversation is waiting for an assistant reply. */
export function needsReply(messages: Message[]): boolean {
  const last = messages.at(-1);
  return last !== undefined && (last.role === 'user' || last.status === 'error');
}

function TitleEditor({ conversation }: { conversation: ConversationDetail }) {
  const t = useT();
  const update = useUpdateConversation(conversation.id);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(conversation.title);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (title.trim() && title.trim() !== conversation.title) {
      await update.mutateAsync({ title: title.trim() });
    }
    setEditing(false);
  };

  if (!editing) {
    return (
      <div className="flex min-w-0 items-center gap-2">
        <h1 className="truncate text-lg font-semibold">{conversation.title}</h1>
        <button
          type="button"
          onClick={() => {
            setTitle(conversation.title);
            setEditing(true);
          }}
          className="rounded p-1 text-faint hover:text-fg"
          aria-label={t('conv.rename')}
        >
          <Pencil className="size-3.5" aria-hidden />
        </button>
      </div>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="flex min-w-0 flex-1 items-center gap-2">
      <label htmlFor="title" className="sr-only">
        {t('conv.titleLabel')}
      </label>
      <input
        id="title"
        autoFocus
        maxLength={200}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
        className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 py-1 text-lg font-semibold focus:border-accent focus:outline-none"
      />
      <button
        type="submit"
        className="rounded p-1 text-muted hover:text-fg"
        aria-label={t('conv.saveTitle')}
      >
        <Check className="size-4" aria-hidden />
      </button>
    </form>
  );
}

function LocationPicker({ conversation }: { conversation: ConversationDetail }) {
  const t = useT();
  const errorText = useErrorText();
  const projects = useProjects();
  const project = useProject(conversation.projectId ?? '');
  const update = useUpdateConversation(conversation.id);
  const workstreams = conversation.projectId ? (project.data?.workstreams ?? []) : [];
  const select =
    'rounded-lg border border-line bg-bg px-2 py-1 text-xs text-muted focus:border-accent focus:outline-none';

  return (
    <div className="flex items-center gap-2">
      <label className="sr-only" htmlFor="project-select">
        {t('conv.project')}
      </label>
      <select
        id="project-select"
        className={select}
        value={conversation.projectId ?? ''}
        disabled={update.isPending}
        onChange={(e) => update.mutate({ projectId: e.target.value || null })}
      >
        <option value="">{t('chats.inbox')}</option>
        {projects.data?.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {conversation.projectId && (
        <>
          <label className="sr-only" htmlFor="workstream-select">
            {t('conv.workstream')}
          </label>
          <select
            id="workstream-select"
            className={select}
            value={conversation.workstreamId ?? ''}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ workstreamId: e.target.value || null })}
          >
            <option value="">{t('conv.noWorkstream')}</option>
            {workstreams.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </>
      )}
      <FormError message={errorText(update.error)} />
    </div>
  );
}

/** Keyed by id so drafts and edit state never leak between conversations. */
export function ConversationPage() {
  const { id = '' } = useParams();
  return <ConversationView key={id} id={id} />;
}

function ConversationView({ id }: { id: string }) {
  const t = useT();
  const errorText = useErrorText();
  const conversation = useConversation(id);
  const send = useSendMessage(id);
  const update = useUpdateConversation(id);
  const reply = useReply(id);
  usePresence('thinking', reply.active);
  const startReply = reply.start;
  const providers = useProviders();
  const provider = connectedProvider(providers.data);
  const [model, setModel] = useState<string>('');
  const location = useLocation();
  const navigate = useNavigate();
  const endRef = useRef<HTMLDivElement>(null);
  const count = conversation.data?.messages.length ?? 0;
  // Empty = automatic routing (or the project default).
  const selectedModel = model || undefined;
  const [useNotes, setUseNotes] = useState(true);
  // Web answers (M46): only with a search service; for the next message only.
  const [useWeb, setUseWeb] = useState(false);
  const searchReady = useSearchSettings().data != null;
  const inProject = conversation.data?.projectId != null;
  const replyOptions = {
    ...(selectedModel && { model: selectedModel }),
    ...(inProject && { useNotes }),
  };
  const projectDefault = useProject(conversation.data?.projectId ?? '').data?.defaultModel ?? null;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [count, reply.liveText]);

  // Arriving from the Command Center with a fresh message: answer it once.
  const autoRespond = (location.state as { autoRespond?: boolean } | null)?.autoRespond === true;
  const ready = conversation.isSuccess && providers.isSuccess;
  useEffect(() => {
    if (!autoRespond || !ready) return;
    void navigate(location.pathname, { replace: true, state: null });
    if (provider && needsReply(conversation.data?.messages ?? [])) void startReply();
  }, [autoRespond, ready, provider, conversation.data, navigate, location.pathname, startReply]);

  if (conversation.isPending) return <p className="p-10 text-sm text-faint">{t('app.loading')}</p>;
  if (conversation.isError) {
    return (
      <div className="p-10 text-sm">
        <p className="text-muted">{errorText(conversation.error)}</p>
        <Link to="/chats" className="text-accent">
          {t('conv.backToChats')}
        </Link>
      </div>
    );
  }

  const c = conversation.data;
  const archived = c.archivedAt !== null;
  const canGenerate =
    !archived && !reply.active && provider !== undefined && needsReply(c.messages);
  const lastFailed = c.messages.at(-1)?.status === 'error';

  const onSend = async (content: string) => {
    reply.clearError();
    await send.mutateAsync(content);
    if (provider) void reply.start({ ...replyOptions, ...(useWeb && { web: true }) });
    setUseWeb(false);
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-3">
        <TitleEditor key={c.title} conversation={c} />
        <div className="flex items-center gap-2">
          <LocationPicker conversation={c} />
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            onClick={() => update.mutate({ archived: !archived })}
            disabled={update.isPending}
          >
            {archived ? (
              <ArchiveRestore className="size-3.5" aria-hidden />
            ) : (
              <Archive className="size-3.5" aria-hidden />
            )}
            {archived ? t('conv.restore') : t('conv.archive')}
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-6 py-8">
          {c.messages.length === 0 ? (
            <p className="py-16 text-center text-sm text-faint">{t('conv.empty')}</p>
          ) : (
            <ul className="flex flex-col gap-4" aria-label={t('conv.messages')}>
              {c.messages.map((m, i) => (
                <MessageBubble
                  key={m.id}
                  message={m}
                  provider={provider}
                  projectId={c.projectId}
                  onChoose={
                    i === c.messages.length - 1 &&
                    m.role === 'assistant' &&
                    !archived &&
                    !reply.active &&
                    !send.isPending
                      ? (option) => void onSend(option).catch(() => {})
                      : undefined
                  }
                  liveText={m.id === reply.liveMessageId ? reply.liveText : undefined}
                />
              ))}
              {reply.active && reply.liveMessageId === null && (
                <li className="flex items-center gap-2 text-sm text-faint">
                  <Orb size={16} state="thinking" /> {t('conv.thinking')}
                </li>
              )}
            </ul>
          )}
          {canGenerate && (
            <div className="mt-4 flex justify-start">
              <Button
                variant="ghost"
                className="px-2.5 py-1.5 text-xs"
                onClick={() => {
                  reply.clearError();
                  void reply.start(replyOptions);
                }}
              >
                {lastFailed ? (
                  <RotateCcw className="size-3.5" aria-hidden />
                ) : (
                  <Sparkles className="size-3.5" aria-hidden />
                )}
                {lastFailed ? t('conv.retry') : t('conv.generate')}
              </Button>
            </div>
          )}
          <div ref={endRef} />
        </div>
      </div>

      <div className="mx-auto w-full max-w-3xl px-6 pb-6">
        <BudgetNotice projectId={c.projectId} />
        <FormError message={errorText(send.error) ?? errorText(reply.error)} />
        <Composer
          autoFocus
          disabled={archived || reply.active}
          placeholder={archived ? t('conv.archivedPlaceholder') : undefined}
          onSend={onSend}
          footer={
            <ReplyControls
              provider={provider}
              providersLoading={providers.isPending}
              model={model}
              onModelChange={setModel}
              autoLabel={
                projectDefault
                  ? t('conv.projectDefault', {
                      model: modelName(provider, projectDefault) ?? projectDefault,
                    })
                  : t('conv.auto')
              }
              active={reply.active}
              onStop={reply.stop}
              notes={inProject ? { on: useNotes, onChange: setUseNotes } : null}
              web={searchReady ? { on: useWeb, onChange: setUseWeb } : null}
            />
          }
        />
      </div>
    </div>
  );
}

function ReplyControls({
  provider,
  providersLoading,
  model,
  onModelChange,
  autoLabel,
  active,
  onStop,
  notes,
  web,
}: {
  notes: { on: boolean; onChange: (on: boolean) => void } | null;
  /** Answer the next message from the web (M46); null without a search service. */
  web: { on: boolean; onChange: (on: boolean) => void } | null;
  provider: Provider | undefined;
  providersLoading: boolean;
  model: string;
  onModelChange: (model: string) => void;
  autoLabel: string;
  active: boolean;
  onStop: () => void;
}) {
  const t = useT();
  if (providersLoading) return null;
  if (!provider) {
    const [before, after] = t('conv.noProvider').split('{link}');
    return (
      <span>
        {before}
        <Link to="/settings" className="text-accent hover:underline">
          {t('conv.connectProvider')}
        </Link>
        {after}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2">
      <label htmlFor="model-select" className="sr-only">
        {t('conv.model')}
      </label>
      <select
        id="model-select"
        value={model}
        disabled={active}
        onChange={(e) => onModelChange(e.target.value)}
        className="rounded-lg border border-line bg-bg px-2 py-1 text-xs text-muted focus:border-accent focus:outline-none"
      >
        <option value="">{autoLabel}</option>
        {provider.models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.displayName}
          </option>
        ))}
      </select>
      {notes && (
        <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2 py-1 text-xs text-muted has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
          <input
            type="checkbox"
            checked={notes.on}
            disabled={active}
            onChange={(e) => notes.onChange(e.target.checked)}
            className="accent-accent"
          />
          {t('conv.useNotes')}
        </label>
      )}
      {web && (
        <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2 py-1 text-xs text-muted has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
          <input
            type="checkbox"
            checked={web.on}
            disabled={active}
            onChange={(e) => web.onChange(e.target.checked)}
            className="accent-accent"
          />
          <Globe className="size-3.5" aria-hidden />
          {t('conv.searchWeb')}
        </label>
      )}
      {active && (
        <button
          type="button"
          onClick={onStop}
          className="flex items-center gap-1 rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-fg"
        >
          <Square className="size-3" aria-hidden /> {t('conv.stop')}
        </button>
      )}
    </span>
  );
}
