import {
  type CreateMemoryRequest,
  listMemoriesResponseSchema,
  memoryResponseSchema,
  type UpdateMemoryRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

/** Memory (M57). */
export const memoryKeys = {
  all: ['memories'] as const,
  list: (q: string) => ['memories', 'list', q] as const,
};

export function useMemories(q = '') {
  return useQuery({
    queryKey: memoryKeys.list(q),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/memories${q ? `?q=${encodeURIComponent(q)}` : ''}`, {
          schema: listMemoriesResponseSchema,
        })
      ).memories,
  });
}

function useMemoryMutation<T>(request: (body: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: () => qc.invalidateQueries({ queryKey: memoryKeys.all }),
  });
}

export const useCreateMemory = () =>
  useMemoryMutation(
    async (body: CreateMemoryRequest) =>
      (
        await apiRequest('/api/v1/memories', {
          method: 'POST',
          body,
          schema: memoryResponseSchema,
        })
      ).memory,
  );

export const useUpdateMemory = () =>
  useMemoryMutation(
    async ({ id, body }: { id: string; body: UpdateMemoryRequest }) =>
      (
        await apiRequest(`/api/v1/memories/${id}`, {
          method: 'PATCH',
          body,
          schema: memoryResponseSchema,
        })
      ).memory,
  );

export const useDeleteMemory = () =>
  useMemoryMutation((id: string) => apiRequest(`/api/v1/memories/${id}`, { method: 'DELETE' }));

export const useClearMemories = () =>
  useMemoryMutation(() =>
    apiRequest('/api/v1/memories/clear', {
      method: 'POST',
      body: { confirm: true },
      schema: z.object({ deleted: z.number() }),
    }),
  );
