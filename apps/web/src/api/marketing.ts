import {
  type CreateMarketingItemRequest,
  listMarketingItemsResponseSchema,
  marketingItemResponseSchema,
  marketingSettingsResponseSchema,
  marketingStatsResponseSchema,
  type UpdateMarketingItemRequest,
  type UpdateMarketingSettingsRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';
import { projectKeys } from './projects.js';

export const marketingKeys = {
  all: ['marketing'] as const,
  settings: ['marketing', 'settings'] as const,
  stats: ['marketing', 'stats'] as const,
  items: ['marketing', 'items'] as const,
};

export function useMarketingSettings() {
  return useQuery({
    queryKey: marketingKeys.settings,
    queryFn: async () =>
      (await apiRequest('/api/v1/marketing/settings', { schema: marketingSettingsResponseSchema }))
        .settings,
  });
}

export function useMarketingStats(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: marketingKeys.stats,
    queryFn: () => apiRequest('/api/v1/marketing/stats', { schema: marketingStatsResponseSchema }),
    refetchInterval: 5 * 60_000,
  });
}

export function useRefreshMarketingStats() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest('/api/v1/marketing/stats?refresh=1', { schema: marketingStatsResponseSchema }),
    onSuccess: (data) => qc.setQueryData(marketingKeys.stats, data),
  });
}

function useSettingsMutation<A>(call: (arg: A) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (arg: A) => marketingSettingsResponseSchema.parse(await call(arg)).settings,
    onSuccess: (settings) => {
      qc.setQueryData(marketingKeys.settings, settings);
      void qc.invalidateQueries({ queryKey: marketingKeys.stats });
    },
  });
}

export function useUpdateMarketingSettings() {
  return useSettingsMutation((body: UpdateMarketingSettingsRequest) =>
    apiRequest('/api/v1/marketing/settings', {
      method: 'PATCH',
      body,
      schema: marketingSettingsResponseSchema,
    }),
  );
}

export function useConnectMarketing() {
  return useSettingsMutation(() =>
    apiRequest('/api/v1/marketing/connection', {
      method: 'POST',
      schema: marketingSettingsResponseSchema,
    }),
  );
}

export function useDisconnectMarketing() {
  return useSettingsMutation(() =>
    apiRequest('/api/v1/marketing/connection', {
      method: 'DELETE',
      schema: marketingSettingsResponseSchema,
    }),
  );
}

/** Pauses or resumes the marketing project (its agents and workflows). */
export function usePauseMarketing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, paused }: { projectId: string; paused: boolean }) =>
      apiRequest(`/api/v1/projects/${projectId}`, { method: 'PATCH', body: { paused } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: marketingKeys.settings });
      void qc.invalidateQueries({ queryKey: projectKeys.all });
    },
  });
}

export function useMarketingItems() {
  return useQuery({
    queryKey: marketingKeys.items,
    queryFn: async () =>
      (await apiRequest('/api/v1/marketing/items', { schema: listMarketingItemsResponseSchema }))
        .items,
  });
}

export function useCreateMarketingItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateMarketingItemRequest) =>
      (
        await apiRequest('/api/v1/marketing/items', {
          method: 'POST',
          body,
          schema: marketingItemResponseSchema,
        })
      ).item,
    onSuccess: () => void qc.invalidateQueries({ queryKey: marketingKeys.items }),
  });
}

export function useUpdateMarketingItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: UpdateMarketingItemRequest & { id: string }) =>
      (
        await apiRequest(`/api/v1/marketing/items/${id}`, {
          method: 'PATCH',
          body,
          schema: marketingItemResponseSchema,
        })
      ).item,
    onSuccess: () => void qc.invalidateQueries({ queryKey: marketingKeys.items }),
  });
}

export function useDeleteMarketingItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/marketing/items/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: marketingKeys.items }),
  });
}
