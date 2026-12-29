import { settingsResponseSchema, type UpdateSettingsRequest } from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

export const settingsKeys = { all: ['settings'] as const };

export function useSettings() {
  return useQuery({
    queryKey: settingsKeys.all,
    queryFn: async () =>
      (await apiRequest('/api/v1/settings', { schema: settingsResponseSchema })).settings,
  });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: UpdateSettingsRequest) =>
      (
        await apiRequest('/api/v1/settings', {
          method: 'PATCH',
          body,
          schema: settingsResponseSchema,
        })
      ).settings,
    onSuccess: (settings) => qc.setQueryData(settingsKeys.all, settings),
  });
}
