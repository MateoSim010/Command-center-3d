import {
  type CreateApiTokenRequest,
  createApiTokenResponseSchema,
  listApiTokensResponseSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

/** Personal access tokens (M40). */
export const tokenKeys = { all: ['tokens'] as const };

export function useApiTokens() {
  return useQuery({
    queryKey: tokenKeys.all,
    queryFn: async () =>
      (await apiRequest('/api/v1/tokens', { schema: listApiTokensResponseSchema })).tokens,
  });
}

export function useCreateApiToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateApiTokenRequest) =>
      apiRequest('/api/v1/tokens', {
        method: 'POST',
        body,
        schema: createApiTokenResponseSchema,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: tokenKeys.all }),
  });
}

export function useDeleteApiToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: tokenKeys.all }),
  });
}
