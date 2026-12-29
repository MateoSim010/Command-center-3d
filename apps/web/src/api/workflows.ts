import {
  type CreateWorkflowTriggerRequest,
  type ImportWorkflowRequest,
  importWorkflowResponseSchema,
  listWorkflowVersionsResponseSchema,
  type DraftWorkflowRequest,
  saveWorkflowResponseSchema,
  type SaveWorkflowRequest,
  listWorkflowRunsResponseSchema,
  listWorkflowTriggersResponseSchema,
  type UpdateWorkflowTriggerRequest,
  workflowTriggerResponseSchema,
  listWorkflowsResponseSchema,
  type StartWorkflowRunRequest,
  workflowRunResponseSchema,
  workflowDraftSchema,
  workflowSourceResponseSchema,
} from '@acc/contracts';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';
import { gitKeys } from './git.js';

export const workflowKeys = {
  all: ['workflows'] as const,
  source: (repositoryId: string, file: string) =>
    ['workflows', 'source', repositoryId, file] as const,
  runs: (query: { repositoryId?: string; file?: string }) => ['workflows', 'runs', query] as const,
  run: (id: string) => ['workflows', 'run', id] as const,
  triggers: (repositoryId: string, file: string) =>
    ['workflows', 'triggers', repositoryId, file] as const,
};

const ACTIVE = ['running', 'awaiting_approval'];

export function useWorkflows() {
  return useQuery({
    queryKey: workflowKeys.all,
    queryFn: () => apiRequest('/api/v1/workflows', { schema: listWorkflowsResponseSchema }),
  });
}

export function useWorkflowSource(repositoryId: string, file: string) {
  return useQuery({
    queryKey: workflowKeys.source(repositoryId, file),
    queryFn: () =>
      apiRequest(`/api/v1/resources/${repositoryId}/workflows/${encodeURIComponent(file)}`, {
        schema: workflowSourceResponseSchema,
      }),
  });
}

export function useWorkflowRuns(query: { repositoryId?: string; file?: string } = {}) {
  const params = new URLSearchParams(
    Object.entries(query).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
  return useQuery({
    queryKey: workflowKeys.runs(query),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/workflow-runs?${params.toString()}`, {
          schema: listWorkflowRunsResponseSchema,
        })
      ).runs,
    refetchInterval: (q) => (q.state.data?.some((r) => ACTIVE.includes(r.status)) ? 1000 : 15_000),
  });
}

export function useWorkflowRun(id: string) {
  return useQuery({
    queryKey: workflowKeys.run(id),
    queryFn: async () =>
      (await apiRequest(`/api/v1/workflow-runs/${id}`, { schema: workflowRunResponseSchema })).run,
    refetchInterval: (q) => (ACTIVE.includes(q.state.data?.status ?? '') ? 1000 : false),
  });
}

export function useStartWorkflowRun(repositoryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: StartWorkflowRunRequest) =>
      (
        await apiRequest(`/api/v1/resources/${repositoryId}/workflows/runs`, {
          method: 'POST',
          body,
          schema: workflowRunResponseSchema,
        })
      ).run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: workflowKeys.all });
      void qc.invalidateQueries({ queryKey: gitKeys.approvals });
    },
  });
}

export function useCancelWorkflowRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      (
        await apiRequest(`/api/v1/workflow-runs/${id}/cancel`, {
          method: 'POST',
          schema: workflowRunResponseSchema,
        })
      ).run,
    onSettled: () => qc.invalidateQueries({ queryKey: workflowKeys.all }),
  });
}

export function useRunWorkflowAgain() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) =>
      (
        await apiRequest(`/api/v1/workflow-runs/${id}/again`, {
          method: 'POST',
          schema: workflowRunResponseSchema,
        })
      ).run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: workflowKeys.all });
      void qc.invalidateQueries({ queryKey: gitKeys.approvals });
    },
  });
}

// ── Triggers (M17) ───────────────────────────────────────────────────────────────────────────
export function useWorkflowTriggers(repositoryId: string, file: string) {
  const params = new URLSearchParams({ repositoryId, file });
  return useQuery({
    queryKey: workflowKeys.triggers(repositoryId, file),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/workflow-triggers?${params.toString()}`, {
          schema: listWorkflowTriggersResponseSchema,
        })
      ).triggers,
    refetchInterval: 30_000,
  });
}

export function useCreateWorkflowTrigger(repositoryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateWorkflowTriggerRequest) =>
      apiRequest(`/api/v1/resources/${repositoryId}/workflows/triggers`, {
        method: 'POST',
        body,
        schema: workflowTriggerResponseSchema,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: workflowKeys.all }),
  });
}

export function useUpdateWorkflowTrigger() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateWorkflowTriggerRequest & { id: string }) =>
      apiRequest(`/api/v1/workflow-triggers/${id}`, {
        method: 'PATCH',
        body,
        schema: workflowTriggerResponseSchema,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: workflowKeys.all }),
  });
}

export function useDeleteWorkflowTrigger() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/workflow-triggers/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: workflowKeys.all }),
  });
}

// ── Studio (M18) ─────────────────────────────────────────────────────────────────────────────
export function useSaveWorkflow(repositoryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ file, ...body }: SaveWorkflowRequest & { file: string }) =>
      apiRequest(`/api/v1/resources/${repositoryId}/workflows/${encodeURIComponent(file)}`, {
        method: 'PUT',
        body,
        schema: saveWorkflowResponseSchema,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: workflowKeys.all }),
  });
}

export function useDraftWorkflow(repositoryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: DraftWorkflowRequest) =>
      (
        await apiRequest(`/api/v1/resources/${repositoryId}/workflows/drafts`, {
          method: 'POST',
          body,
          schema: z.object({ draft: workflowDraftSchema }),
        })
      ).draft,
    onSuccess: () => qc.invalidateQueries({ queryKey: workflowKeys.all }),
  });
}

// ── Library (M19) ────────────────────────────────────────────────────────────────────────────
export const workflowExportUrl = (repositoryId: string, file: string) =>
  `/api/v1/resources/${repositoryId}/workflows/${encodeURIComponent(file)}/export`;

export function useWorkflowVersions(repositoryId: string, file: string) {
  return useQuery({
    queryKey: ['workflows', 'versions', repositoryId, file],
    queryFn: async () =>
      (
        await apiRequest(
          `/api/v1/resources/${repositoryId}/workflows/${encodeURIComponent(file)}/versions`,
          { schema: listWorkflowVersionsResponseSchema },
        )
      ).versions,
  });
}

export function useImportWorkflow(repositoryId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ImportWorkflowRequest) =>
      apiRequest(`/api/v1/resources/${repositoryId}/workflows/import`, {
        method: 'POST',
        body,
        schema: importWorkflowResponseSchema,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: workflowKeys.all }),
  });
}
