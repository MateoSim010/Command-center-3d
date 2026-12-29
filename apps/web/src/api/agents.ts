import {
  type Agent,
  type CreateAgentRequest,
  listAgentsResponseSchema,
  listRunsResponseSchema,
  oneAgentResponseSchema,
  runDetailResponseSchema,
  runResponseSchema,
  type StartRunRequest,
  type UpdateAgentRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

export const agentKeys = {
  agents: ['agents'] as const,
  runs: ['runs'] as const,
  run: (id: string) => ['runs', id] as const,
};

export function useAgents() {
  return useQuery({
    queryKey: agentKeys.agents,
    queryFn: async () =>
      (await apiRequest('/api/v1/agents', { schema: listAgentsResponseSchema })).agents,
  });
}

export function useSaveAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (
      input: { id: string; body: UpdateAgentRequest } | { id: null; body: CreateAgentRequest },
    ): Promise<Agent> =>
      (
        await apiRequest(input.id ? `/api/v1/agents/${input.id}` : '/api/v1/agents', {
          method: input.id ? 'PATCH' : 'POST',
          body: input.body,
          schema: oneAgentResponseSchema,
        })
      ).agent,
    onSuccess: () => qc.invalidateQueries({ queryKey: agentKeys.agents }),
  });
}

export function useDeleteAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/agents/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: agentKeys.agents }),
  });
}

/** Pause or resume an agent (M55). */
export function useSetAgentPaused() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, paused }: { id: string; paused: boolean }) =>
      apiRequest(`/api/v1/agents/${id}/${paused ? 'pause' : 'resume'}`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: agentKeys.agents });
      void qc.invalidateQueries({ queryKey: ['plans'] });
    },
  });
}

export function useStartRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ agentId, body }: { agentId: string; body: StartRunRequest }) =>
      (
        await apiRequest(`/api/v1/agents/${agentId}/runs`, {
          method: 'POST',
          body,
          schema: runResponseSchema,
        })
      ).run,
    onSuccess: () => qc.invalidateQueries({ queryKey: agentKeys.runs }),
  });
}

/** All runs, newest first; polled every second while one is running. */
export function useRuns() {
  return useQuery({
    queryKey: agentKeys.runs,
    queryFn: async () =>
      (await apiRequest('/api/v1/runs', { schema: listRunsResponseSchema })).runs,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'running') ? 1000 : 15_000),
  });
}

/** One run with its timeline; polled while it is running. */
export function useRun(id: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: agentKeys.run(id),
    queryFn: async () => {
      const detail = await apiRequest(`/api/v1/runs/${id}`, { schema: runDetailResponseSchema });
      // A finished run changes the list and the agent's statistics.
      if (detail.run.status !== 'running') {
        void qc.invalidateQueries({ queryKey: agentKeys.agents });
      }
      return detail;
    },
    // Also while a finished run's changes are collected, or its review is written.
    refetchInterval: (q) =>
      q.state.data?.run.status === 'running' ||
      q.state.data?.run.workspace?.state === 'active' ||
      q.state.data?.review?.status === 'running'
        ? 1000
        : false,
  });
}

export function useStopRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      (await apiRequest(`/api/v1/runs/${id}/stop`, { method: 'POST', schema: runResponseSchema }))
        .run,
    onSettled: (_run, _error, id) => qc.invalidateQueries({ queryKey: agentKeys.run(id) }),
  });
}
