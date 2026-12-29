import {
  listMonitorsResponseSchema,
  listResearchResponseSchema,
  type MonitorInterval,
  monitorResponseSchema,
  researchDetailResponseSchema,
  researchResponseSchema,
  searchSettingsResponseSchema,
  type SetSearchSettingsRequest,
  type StartResearchRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { agentKeys } from './agents.js';
import { apiRequest } from './client.js';

export const researchKeys = {
  all: ['research'] as const,
  settings: ['research', 'settings'] as const,
  list: ['research', 'list'] as const,
  one: (id: string) => ['research', 'one', id] as const,
  monitors: ['research', 'monitors'] as const,
};

export function useSearchSettings() {
  return useQuery({
    queryKey: researchKeys.settings,
    queryFn: async () =>
      (
        await apiRequest('/api/v1/research/search-settings', {
          schema: searchSettingsResponseSchema,
        })
      ).settings,
  });
}

export function useSetSearchSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: SetSearchSettingsRequest) =>
      (
        await apiRequest('/api/v1/research/search-settings', {
          method: 'PUT',
          body,
          schema: searchSettingsResponseSchema,
        })
      ).settings,
    onSuccess: (settings) => qc.setQueryData(researchKeys.settings, settings),
  });
}

export function useRemoveSearchSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest('/api/v1/research/search-settings', { method: 'DELETE' }),
    onSuccess: () => qc.setQueryData(researchKeys.settings, null),
  });
}

export function useResearchList() {
  return useQuery({
    queryKey: researchKeys.list,
    queryFn: async () =>
      (await apiRequest('/api/v1/research', { schema: listResearchResponseSchema })).research,
    refetchInterval: (q) => (q.state.data?.some((r) => r.run.status === 'running') ? 2000 : 30_000),
  });
}

/** One research with its sources; polled while it is running. */
export function useResearch(id: string) {
  return useQuery({
    queryKey: researchKeys.one(id),
    queryFn: () => apiRequest(`/api/v1/research/${id}`, { schema: researchDetailResponseSchema }),
    refetchInterval: (q) => (q.state.data?.research.run.status === 'running' ? 1500 : false),
  });
}

export function useStartResearch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: StartResearchRequest) =>
      (
        await apiRequest('/api/v1/research', {
          method: 'POST',
          body,
          schema: researchResponseSchema,
        })
      ).research,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: researchKeys.list });
      void qc.invalidateQueries({ queryKey: agentKeys.runs });
    },
  });
}

export function useSaveNote(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (resourceId: string) =>
      (
        await apiRequest(`/api/v1/research/${id}/note`, {
          method: 'POST',
          body: { resourceId },
          schema: researchResponseSchema,
        })
      ).research,
    onSuccess: () => void qc.invalidateQueries({ queryKey: researchKeys.one(id) }),
  });
}

export function useMonitors() {
  return useQuery({
    queryKey: researchKeys.monitors,
    queryFn: async () =>
      (await apiRequest('/api/v1/research-monitors', { schema: listMonitorsResponseSchema }))
        .monitors,
  });
}

/** Repeat a research on a schedule ("daily", "weekly"), or stop (null). */
export function useSetMonitor(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (every: MonitorInterval | null) =>
      (
        await apiRequest(`/api/v1/research/${id}/monitor`, {
          method: 'PUT',
          body: { every },
          schema: monitorResponseSchema,
        })
      ).monitor,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: researchKeys.one(id) });
      void qc.invalidateQueries({ queryKey: researchKeys.monitors });
    },
  });
}

export function useStopMonitor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (monitorId: string) =>
      apiRequest(`/api/v1/research-monitors/${monitorId}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: researchKeys.all }),
  });
}
