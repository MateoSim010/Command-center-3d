import type { ConversationDetail, Message, RespondRequest } from '@acc/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError, apiRequest } from './client.js';
import { conversationKeys } from './conversations.js';
import { streamReply } from './stream.js';
import { usageKeys } from './usage.js';

export interface ReplyState {
  /** True from the request until the stream ends. */
  active: boolean;
  /** Text received so far for the reply being streamed. */
  liveText: string;
  liveMessageId: string | null;
  /** Failure that prevented or ended the reply. */
  error: { code: string; message: string } | null;
}

const IDLE: ReplyState = { active: false, liveText: '', liveMessageId: null, error: null };

/**
 * Asks the server to generate the assistant's reply and streams it into the conversation.
 * The stored message (from `start`, `done` or `error`) is written into the query cache,
 * so the page shows exactly what was persisted once the stream ends. stop() asks the server
 * to end the reply, which then arrives as the final event; leaving the page aborts the
 * request and the server stores the partial reply as stopped.
 */
export function useReply(conversationId: string) {
  const qc = useQueryClient();
  const [state, setState] = useState<ReplyState>(IDLE);
  const controller = useRef<AbortController | null>(null);

  const putMessage = useCallback(
    (message: Message) =>
      qc.setQueryData<ConversationDetail>(conversationKeys.detail(conversationId), (prev) => {
        if (!prev) return prev;
        const exists = prev.messages.some((m) => m.id === message.id);
        return {
          ...prev,
          messages: exists
            ? prev.messages.map((m) => (m.id === message.id ? message : m))
            : [...prev.messages, message],
        };
      }),
    [qc, conversationId],
  );

  const start = useCallback(
    async (options: RespondRequest = {}) => {
      if (controller.current) return;
      const abort = new AbortController();
      controller.current = abort;
      setState({ ...IDLE, active: true });
      try {
        for await (const event of streamReply(conversationId, options, abort.signal)) {
          switch (event.type) {
            case 'start':
              // A refresh that started before the reply existed must not overwrite it
              // (it would drop the streaming message from the list).
              await qc.cancelQueries({ queryKey: conversationKeys.detail(conversationId) });
              putMessage(event.message);
              setState((s) => ({ ...s, liveMessageId: event.message.id }));
              break;
            case 'delta':
              setState((s) => ({ ...s, liveText: s.liveText + event.text }));
              break;
            case 'done':
              putMessage(event.message);
              break;
            case 'error':
              if (event.assistantMessage) putMessage(event.assistantMessage);
              if (event.code !== 'aborted') {
                setState((s) => ({ ...s, error: { code: event.code, message: event.message } }));
              }
              break;
          }
        }
      } catch (err) {
        const e =
          err instanceof ApiRequestError
            ? { code: err.code, message: err.message }
            : { code: 'unknown', message: 'Something went wrong' };
        setState((s) => ({ ...s, error: e }));
      } finally {
        controller.current = null;
        setState((s) => ({ ...s, active: false, liveMessageId: null, liveText: '' }));
        // Pick up the stored state (title, usage, a reply stopped on the server).
        void qc.invalidateQueries({ queryKey: conversationKeys.detail(conversationId) });
        void qc.invalidateQueries({ queryKey: ['conversations', 'list'] });
        void qc.invalidateQueries({ queryKey: usageKeys.all });
      }
    },
    [conversationId, putMessage, qc],
  );

  const stop = useCallback(() => {
    const current = controller.current;
    if (!current) return;
    // If the server cannot be told (e.g. it restarted), dropping the connection stops it too.
    apiRequest(`/api/v1/conversations/${conversationId}/respond/stop`, { method: 'POST' }).catch(
      () => current.abort(),
    );
  }, [conversationId]);
  const clearError = useCallback(() => setState((s) => ({ ...s, error: null })), []);

  // Abort when the page unmounts.
  useEffect(() => () => controller.current?.abort(), []);

  return { ...state, start, stop, clearError };
}
