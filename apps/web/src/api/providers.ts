import {
  type ConnectProviderRequest,
  listModelPullsResponseSchema,
  listProvidersResponseSchema,
  modelPullSchema,
  type Provider,
  providerResponseSchema,
} from '@acc/contracts';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

export const providerKeys = { all: ['providers'] as const };

export function useProviders() {
  return useQuery({
    queryKey: providerKeys.all,
    queryFn: async () =>
      (await apiRequest('/api/v1/providers', { schema: listProvidersResponseSchema })).providers,
  });
}

/**
 * The providers with a usable connection, merged into one: their models together (cloud and
 * local), for model pickers and names. Undefined when nothing is connected.
 */
export function connectedProvider(providers: Provider[] | undefined): Provider | undefined {
  const active = providers?.filter((p) => p.connection?.status === 'active') ?? [];
  const [first] = active;
  if (!first) return undefined;
  return active.length === 1 ? first : { ...first, models: active.flatMap((p) => p.models) };
}

function useReplaceProvider() {
  const qc = useQueryClient();
  return (provider: Provider) =>
    qc.setQueryData<Provider[]>(providerKeys.all, (prev) =>
      prev?.map((p) => (p.id === provider.id ? provider : p)),
    );
}

export function useConnectProvider(providerId: string) {
  const replace = useReplaceProvider();
  return useMutation({
    mutationFn: async (body: ConnectProviderRequest) =>
      (
        await apiRequest(`/api/v1/providers/${providerId}/connection`, {
          method: 'PUT',
          body,
          schema: providerResponseSchema,
        })
      ).provider,
    onSuccess: replace,
  });
}

export function useTestProvider(providerId: string) {
  const replace = useReplaceProvider();
  return useMutation({
    mutationFn: async () =>
      (
        await apiRequest(`/api/v1/providers/${providerId}/connection/test`, {
          method: 'POST',
          schema: providerResponseSchema,
        })
      ).provider,
    onSuccess: replace,
  });
}

export function useDisconnectProvider(providerId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest(`/api/v1/providers/${providerId}/connection`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: providerKeys.all }),
  });
}

/** Model downloads of a local provider; polled while one is running. */
export function useModelPulls(providerId: string, enabled: boolean) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: [...providerKeys.all, providerId, 'pulls'],
    queryFn: async () => {
      const { pulls } = await apiRequest(`/api/v1/providers/${providerId}/models/pulls`, {
        schema: listModelPullsResponseSchema,
      });
      // A finished download adds a model.
      if (pulls.some((p) => p.status === 'done')) {
        void qc.invalidateQueries({ queryKey: providerKeys.all, exact: true });
      }
      return pulls;
    },
    enabled,
    refetchInterval: (q) => (q.state.data?.some((p) => p.status === 'downloading') ? 1000 : false),
  });
}

export function useModelActions(providerId: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: providerKeys.all });
  const pull = useMutation({
    mutationFn: (name: string) =>
      apiRequest(`/api/v1/providers/${providerId}/models/pull`, {
        method: 'POST',
        body: { name, confirmed: true },
        schema: z.object({ pull: modelPullSchema }),
      }),
    onSuccess: refresh,
  });
  const cancel = useMutation({
    mutationFn: (name: string) =>
      apiRequest(`/api/v1/providers/${providerId}/models/pull/cancel`, {
        method: 'POST',
        body: { name },
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (name: string) =>
      apiRequest(
        `/api/v1/providers/${providerId}/models?${new URLSearchParams({ name }).toString()}`,
        { method: 'DELETE' },
      ),
    onSuccess: refresh,
  });
  return { pull, cancel, remove };
}
