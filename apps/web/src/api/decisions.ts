import {
  type CreateDecisionRequest,
  decisionDetailResponseSchema,
  decisionResponseSchema,
  type DecisionStatus,
  listDecisionsResponseSchema,
  type SupersedeDecisionRequest,
  type UpdateDecisionRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

/** Decision Registry (M32). */
export const decisionKeys = {
  all: ['decisions'] as const,
  project: (projectId: string) => ['decisions', 'project', projectId] as const,
  one: (id: string) => ['decisions', 'one', id] as const,
};

export function useDecisions(projectId: string) {
  return useQuery({
    enabled: projectId !== '',
    queryKey: decisionKeys.project(projectId),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/projects/${projectId}/decisions`, {
          schema: listDecisionsResponseSchema,
        })
      ).decisions,
  });
}

export function useDecision(id: string) {
  return useQuery({
    queryKey: decisionKeys.one(id),
    queryFn: () => apiRequest(`/api/v1/decisions/${id}`, { schema: decisionDetailResponseSchema }),
  });
}

/** Every change can move decisions between lists and touches the project overview. */
function useRefresh() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: decisionKeys.all });
    void qc.invalidateQueries({ queryKey: ['runs', 'project-overview'] });
  };
}

export function useCreateDecision(projectId: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (body: CreateDecisionRequest) =>
      (
        await apiRequest(`/api/v1/projects/${projectId}/decisions`, {
          method: 'POST',
          body,
          schema: decisionResponseSchema,
        })
      ).decision,
    onSuccess: refresh,
  });
}

export function useUpdateDecision(id: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (body: UpdateDecisionRequest) =>
      (
        await apiRequest(`/api/v1/decisions/${id}`, {
          method: 'PATCH',
          body,
          schema: decisionResponseSchema,
        })
      ).decision,
    onSuccess: refresh,
  });
}

export function useDecisionStatus(id: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (body: { status: Exclude<DecisionStatus, 'superseded'>; note?: string }) =>
      (
        await apiRequest(`/api/v1/decisions/${id}/status`, {
          method: 'POST',
          body,
          schema: decisionResponseSchema,
        })
      ).decision,
    onSuccess: refresh,
  });
}

export function useSupersedeDecision(id: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (body: SupersedeDecisionRequest) =>
      (
        await apiRequest(`/api/v1/decisions/${id}/supersede`, {
          method: 'POST',
          body,
          schema: decisionResponseSchema,
        })
      ).decision,
    onSuccess: refresh,
  });
}
