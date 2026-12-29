import {
  actOnNotificationResponseSchema,
  listNotificationsResponseSchema,
  type NotificationAction,
  type NotifySettings,
  type QuietHours,
  quietHoursResponseSchema,
  notifySettingsResponseSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

/** Notifications (M58): the inbox; live updates refetch it, polling is the fallback. */
export const notificationKeys = {
  all: ['notifications'] as const,
  list: (unread: boolean) => ['notifications', 'list', unread] as const,
  settings: ['notifications', 'settings'] as const,
  quiet: ['notifications', 'quiet'] as const,
};

export function useNotifications(unread = false) {
  return useQuery({
    queryKey: notificationKeys.list(unread),
    queryFn: () =>
      apiRequest(`/api/v1/notifications?limit=100${unread ? '&unread=true' : ''}`, {
        schema: listNotificationsResponseSchema,
      }),
    refetchInterval: 30_000,
  });
}

function useInboxMutation<T>(request: (body: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: () => qc.invalidateQueries({ queryKey: notificationKeys.all }),
  });
}

export const useSetRead = () =>
  useInboxMutation(({ id, read }: { id: string; read: boolean }) =>
    apiRequest(`/api/v1/notifications/${id}`, { method: 'PATCH', body: { read } }),
  );

export const useReadAll = () =>
  useInboxMutation(() =>
    apiRequest('/api/v1/notifications/read-all', {
      method: 'POST',
      schema: z.object({ read: z.number() }),
    }),
  );

/** Approve, decline or try again from a notification (M63); what it changes is refetched. */
export function useActOnNotification() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: NotificationAction }) =>
      apiRequest(`/api/v1/notifications/${id}/act`, {
        method: 'POST',
        body: { action },
        schema: actOnNotificationResponseSchema,
      }),
    onSettled: () => qc.invalidateQueries(),
  });
}

export const useDeleteNotification = () =>
  useInboxMutation((id: string) => apiRequest(`/api/v1/notifications/${id}`, { method: 'DELETE' }));

export function useNotifySettings() {
  return useQuery({
    queryKey: notificationKeys.settings,
    queryFn: async () =>
      (await apiRequest('/api/v1/notifications/settings', { schema: notifySettingsResponseSchema }))
        .settings,
  });
}

export function useUpdateNotifySettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: Partial<NotifySettings>) =>
      (
        await apiRequest('/api/v1/notifications/settings', {
          method: 'PATCH',
          body,
          schema: notifySettingsResponseSchema,
        })
      ).settings,
    onSuccess: (settings) => qc.setQueryData(notificationKeys.settings, settings),
  });
}

/** Quiet hours (M65): only urgent alerts go to devices then. */
export function useQuietHours() {
  return useQuery({
    queryKey: notificationKeys.quiet,
    queryFn: async () =>
      (await apiRequest('/api/v1/notifications/quiet', { schema: quietHoursResponseSchema })).quiet,
  });
}

export function useUpdateQuietHours() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: Partial<QuietHours>) =>
      (
        await apiRequest('/api/v1/notifications/quiet', {
          method: 'PATCH',
          body,
          schema: quietHoursResponseSchema,
        })
      ).quiet,
    onSuccess: (quiet) => qc.setQueryData(notificationKeys.quiet, quiet),
  });
}
