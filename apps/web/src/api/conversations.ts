import {
  conversationResponseSchema,
  type ConversationDetail,
  type CreateConversationRequest,
  listConversationsResponseSchema,
  messageResponseSchema,
  type UpdateConversationRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';
import { projectKeys } from './projects.js';

export interface ConversationFilter {
  projectId?: string;
  inbox?: boolean;
  archived?: boolean;
}

export const conversationKeys = {
  all: ['conversations'] as const,
  list: (f: ConversationFilter) => ['conversations', 'list', f] as const,
  detail: (id: string) => ['conversations', 'detail', id] as const,
};

export function useConversations(filter: ConversationFilter = {}) {
  const params = new URLSearchParams();
  if (filter.projectId) params.set('projectId', filter.projectId);
  if (filter.inbox) params.set('inbox', 'true');
  if (filter.archived) params.set('archived', 'true');
  return useQuery({
    queryKey: conversationKeys.list(filter),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/conversations?${params.toString()}`, {
          schema: listConversationsResponseSchema,
        })
      ).conversations,
  });
}

export function useConversation(id: string) {
  return useQuery({
    queryKey: conversationKeys.detail(id),
    queryFn: async () =>
      (await apiRequest(`/api/v1/conversations/${id}`, { schema: conversationResponseSchema }))
        .conversation,
    // A reply generated elsewhere (another tab, or one this page stopped watching):
    // poll until it is stored as complete or failed.
    refetchInterval: (query) =>
      query.state.data?.messages.some((m) => m.status === 'streaming') ? 1500 : false,
  });
}

function useInvalidateLists() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['conversations', 'list'] });
    void qc.invalidateQueries({ queryKey: projectKeys.all });
  };
}

export function useCreateConversation() {
  const invalidate = useInvalidateLists();
  return useMutation({
    mutationFn: async (body: CreateConversationRequest) =>
      (
        await apiRequest('/api/v1/conversations', {
          method: 'POST',
          body,
          schema: conversationResponseSchema,
        })
      ).conversation,
    onSuccess: invalidate,
  });
}

export function useUpdateConversation(id: string) {
  const qc = useQueryClient();
  const invalidate = useInvalidateLists();
  return useMutation({
    mutationFn: async (body: UpdateConversationRequest) =>
      (
        await apiRequest(`/api/v1/conversations/${id}`, {
          method: 'PATCH',
          body,
          schema: conversationResponseSchema,
        })
      ).conversation,
    onSuccess: (conversation) => {
      qc.setQueryData(conversationKeys.detail(id), conversation);
      invalidate();
    },
  });
}

export function useSendMessage(conversationId: string) {
  const qc = useQueryClient();
  const invalidate = useInvalidateLists();
  return useMutation({
    mutationFn: async (content: string) =>
      (
        await apiRequest(`/api/v1/conversations/${conversationId}/messages`, {
          method: 'POST',
          body: { content },
          schema: messageResponseSchema,
        })
      ).message,
    onSuccess: (message) => {
      qc.setQueryData<ConversationDetail>(conversationKeys.detail(conversationId), (prev) =>
        prev ? { ...prev, messages: [...prev.messages, message] } : prev,
      );
      // Title and ordering may change after a message.
      void qc.invalidateQueries({ queryKey: conversationKeys.detail(conversationId) });
      invalidate();
    },
  });
}

/** Command Center flow: new inbox conversation with a first message. */
export function useStartConversation() {
  const qc = useQueryClient();
  const invalidate = useInvalidateLists();
  return useMutation({
    mutationFn: async (content: string) => {
      const { conversation } = await apiRequest('/api/v1/conversations', {
        method: 'POST',
        body: {},
        schema: conversationResponseSchema,
      });
      await apiRequest(`/api/v1/conversations/${conversation.id}/messages`, {
        method: 'POST',
        body: { content },
        schema: messageResponseSchema,
      });
      return conversation;
    },
    onSuccess: (conversation) => {
      void qc.invalidateQueries({ queryKey: conversationKeys.detail(conversation.id) });
      invalidate();
    },
  });
}
