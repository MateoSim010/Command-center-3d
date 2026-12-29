import {
  type ChangeRequest,
  runResponseSchema,
  selfStatusSchema,
  type SelfConfig,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { agentKeys } from './agents.js';
import { apiRequest } from './client.js';

/** Changing the Command Center itself (M53): setup and asking for a change. */
export const selfKeys = { status: ['self'] as const };

export function useSelfStatus() {
  return useQuery({
    queryKey: selfKeys.status,
    queryFn: () => apiRequest('/api/v1/self', { schema: selfStatusSchema }),
  });
}

export function useUpdateSelf() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<SelfConfig>) =>
      apiRequest('/api/v1/self', { method: 'PUT', body, schema: selfStatusSchema }),
    onSuccess: (status) => qc.setQueryData(selfKeys.status, status),
  });
}

export function useStartChange() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: ChangeRequest) =>
      (
        await apiRequest('/api/v1/self/changes', {
          method: 'POST',
          body,
          schema: runResponseSchema,
        })
      ).run,
    onSuccess: () => qc.invalidateQueries({ queryKey: agentKeys.runs }),
  });
}
