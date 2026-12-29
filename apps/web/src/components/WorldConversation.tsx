import { MessageSquare, Plus } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { useConversation, useSendMessage } from '../api/conversations.js';
import { connectedProvider, useProviders } from '../api/providers.js';
import { useReply } from '../api/reply.js';
import { useErrorText, useT } from '../i18n/index.js';
import { MessageBubble, needsReply } from '../pages/ConversationPage.js';
import { usePresence } from '../presence.js';
import { findSpace, spaceFor, type SpaceSpec } from '../spatial/spaces.js';
import { Composer } from './Composer.js';
import { Orb } from './Orb.js';
import { SpaceButton } from './spaces/SpaceLink.js';
import { FormError } from './ui.js';

/**
 * A conversation that stays in the world (Phase 8 · M48): the newest question and its reply
 * under the orb, and the message box to go on. When a reply that just arrived holds a space
 * block, or explains something in parts or with a picture, the world flies the owner there; the
 * reply keeps a button to go there again. A choice made there is sent from here.
 */
export function WorldConversation({
  id,
  autoStart,
  maxHeight,
  onSpace,
  onNew,
}: {
  id: string;
  /** Answer the first message as soon as the conversation is loaded. */
  autoStart: boolean;
  maxHeight: number;
  onSpace: (spec: SpaceSpec, reply: string, onChoose?: (option: string) => void) => void;
  onNew: () => void;
}) {
  const t = useT();
  const errorText = useErrorText();
  const conversation = useConversation(id);
  const send = useSendMessage(id);
  const reply = useReply(id);
  usePresence('thinking', reply.active);
  const providers = useProviders();
  const provider = connectedProvider(providers.data);
  const started = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);
  const startReply = reply.start;
  const messages = conversation.data?.messages ?? [];

  useEffect(() => {
    if (!autoStart || started.current || !conversation.isSuccess || !providers.isSuccess) return;
    started.current = true;
    if (provider && needsReply(conversation.data.messages)) void startReply();
  }, [
    autoStart,
    conversation.isSuccess,
    conversation.data,
    providers.isSuccess,
    provider,
    startReply,
  ]);

  // A reply that has just been written may take the owner somewhere (only then: not when an
  // older conversation is opened again).
  const wasActive = useRef(false);
  const arrived = useRef(false);
  useEffect(() => {
    if (wasActive.current && !reply.active) arrived.current = true;
    wasActive.current = reply.active;
  }, [reply.active]);
  const last = messages.at(-1);
  // Always the newest way to send, for a choice made later in a space.
  const sendRef = useRef<(content: string) => void>(() => {});
  const choose = useRef((option: string) => sendRef.current(option));
  useEffect(() => {
    if (!arrived.current || reply.active || !last) return;
    if (last.role !== 'assistant' || last.status === 'streaming') return;
    arrived.current = false;
    if (last.status !== 'complete') return;
    const spec = spaceFor(last.content);
    if (spec) onSpace(spec, last.content, choose.current);
  }, [last, reply.active, onSpace]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: 'instant' as ScrollBehavior });
  }, [messages.length, reply.liveText]);

  // Only the newest exchange: earlier turns are one click away, in Conversations.
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  const shown = lastUser >= 0 ? messages.slice(lastUser) : messages.slice(-1);
  const busy = reply.active || send.isPending;

  const onSend = async (content: string) => {
    reply.clearError();
    await send.mutateAsync(content);
    if (provider) void reply.start();
  };
  useEffect(() => {
    sendRef.current = (content) => {
      if (!busy) void onSend(content).catch(() => {});
    };
  });
  // An explanation without a space block gets its button under the reply.
  const shownLast = shown.at(-1);
  const explained =
    shownLast?.role === 'assistant' &&
    shownLast.status === 'complete' &&
    !findSpace(shownLast.content)
      ? spaceFor(shownLast.content)
      : null;

  return (
    <div className="flex w-full max-w-2xl flex-col gap-3" data-testid="world-conversation">
      <div
        className="overflow-y-auto rounded-2xl border border-white/10 bg-black/45 px-2 py-2 backdrop-blur-sm"
        style={{ maxHeight }}
      >
        <ul className="flex flex-col gap-2" aria-label={t('conv.messages')}>
          {shown.map((m, i) => (
            <MessageBubble
              key={m.id}
              message={m}
              provider={provider}
              projectId={conversation.data?.projectId ?? null}
              onChoose={
                i === shown.length - 1 && m.role === 'assistant' && !busy
                  ? (option) => void onSend(option).catch(() => {})
                  : undefined
              }
              liveText={m.id === reply.liveMessageId ? reply.liveText : undefined}
              space={(spec) => (
                <SpaceButton spec={spec} onGo={(s) => onSpace(s, m.content, choose.current)} />
              )}
            />
          ))}
          {explained && shownLast && !busy && (
            <li className="px-4">
              <SpaceButton
                spec={explained}
                onGo={(s) => onSpace(s, shownLast.content, choose.current)}
              />
            </li>
          )}
          {reply.active && reply.liveMessageId === null && (
            <li className="flex items-center gap-2 px-4 py-2 text-sm text-faint">
              <Orb size={16} state="thinking" /> {t('conv.thinking')}
            </li>
          )}
        </ul>
        {providers.isSuccess && !provider && (
          <p className="px-4 py-2 text-sm text-muted">
            {t('spatial.noProvider')}{' '}
            <Link to="/settings" className="text-fg underline underline-offset-2">
              {t('spatial.toSettings')}
            </Link>
          </p>
        )}
        <div ref={endRef} />
      </div>
      <FormError message={errorText(send.error) ?? errorText(reply.error)} />
      <Composer
        autoFocus
        disabled={busy}
        placeholder={t('spatial.goOn')}
        onSend={onSend}
        footer={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Link
              to={`/chats/${id}`}
              className="inline-flex min-h-8 items-center gap-1.5 hover:text-fg"
            >
              <MessageSquare className="size-3.5" aria-hidden />
              {t('spatial.openChat')}
            </Link>
            <button
              type="button"
              onClick={onNew}
              disabled={busy}
              className="inline-flex min-h-8 items-center gap-1.5 hover:text-fg disabled:opacity-40"
            >
              <Plus className="size-3.5" aria-hidden />
              {t('spatial.newChat')}
            </button>
          </span>
        }
      />
    </div>
  );
}
