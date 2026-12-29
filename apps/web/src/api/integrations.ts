import {
  type CreateIntegrationRequest,
  integrationResponseSchema,
  listIntegrationCallsResponseSchema,
  listIntegrationsResponseSchema,
  type UpdateIntegrationRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { agentKeys } from './agents.js';
import { apiRequest } from './client.js';

/** Integrations (M35). */
export const integrationKeys = {
  all: ['integrations'] as const,
  /** Under ['runs'] so live updates about the run refresh them. */
  calls: (runId: string) => ['runs', runId, 'integration-calls'] as const,
};

export function useIntegrations() {
  return useQuery({
    queryKey: integrationKeys.all,
    queryFn: async () =>
      (await apiRequest('/api/v1/integrations', { schema: listIntegrationsResponseSchema }))
        .integrations,
  });
}

function useIntegrationMutation<T>(fn: (body: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: integrationKeys.all }),
        qc.invalidateQueries({ queryKey: agentKeys.agents }),
      ]),
  });
}

export function useCreateIntegration() {
  return useIntegrationMutation((body: CreateIntegrationRequest) =>
    apiRequest('/api/v1/integrations', { method: 'POST', body, schema: integrationResponseSchema }),
  );
}

export function useUpdateIntegration(id: string) {
  return useIntegrationMutation((body: UpdateIntegrationRequest) =>
    apiRequest(`/api/v1/integrations/${id}`, {
      method: 'PATCH',
      body,
      schema: integrationResponseSchema,
    }),
  );
}

export function useRefreshIntegration(id: string) {
  return useIntegrationMutation(() =>
    apiRequest(`/api/v1/integrations/${id}/refresh`, {
      method: 'POST',
      schema: integrationResponseSchema,
    }),
  );
}

export function useDeleteIntegration(id: string) {
  return useIntegrationMutation(() =>
    apiRequest(`/api/v1/integrations/${id}`, { method: 'DELETE' }),
  );
}

/** Calls of a running run that wait for the owner's yes. */
export function useIntegrationCalls(runId: string, running: boolean) {
  return useQuery({
    enabled: running,
    queryKey: integrationKeys.calls(runId),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/runs/${runId}/integration-calls`, {
          schema: listIntegrationCallsResponseSchema,
        })
      ).calls,
    refetchInterval: 3000,
  });
}

export function useDecideIntegrationCall(runId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ callId, allow }: { callId: string; allow: boolean }) =>
      apiRequest(`/api/v1/runs/${runId}/integration-calls/${callId}`, {
        method: 'POST',
        body: { allow },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: integrationKeys.calls(runId) }),
  });
}
