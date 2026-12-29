import {
  listResearchResponseSchema,
  listRunsResponseSchema,
  listWorkspaceLayoutsResponseSchema,
  type ProjectWorkspace,
  projectWorkspaceResponseSchema,
  type SaveWorkspaceLayoutRequest,
  type SetProjectWorkspaceRequest,
  workspaceLayoutResponseSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

/** Adaptive project workspace (M33). */
export const workspaceKeys = {
  project: (projectId: string) => ['workspace', 'project', projectId] as const,
  layouts: ['workspace', 'layouts'] as const,
};

export function useProjectWorkspace(projectId: string) {
  return useQuery({
    queryKey: workspaceKeys.project(projectId),
    queryFn: () =>
      apiRequest(`/api/v1/projects/${projectId}/workspace`, {
        schema: projectWorkspaceResponseSchema,
      }),
  });
}

/**
 * Changes show at once: the cache is updated before the request, and requests for one project
 * go to the server one at a time, in order. If one fails, the server's state is loaded again.
 */
export function useSetProjectWorkspace(projectId: string) {
  const qc = useQueryClient();
  const key = workspaceKeys.project(projectId);
  const mutation = useMutation({
    mutationKey: key,
    scope: { id: key.join('/') },
    mutationFn: (body: SetProjectWorkspaceRequest) =>
      apiRequest(`/api/v1/projects/${projectId}/workspace`, {
        method: 'PUT',
        body,
        schema: projectWorkspaceResponseSchema,
      }),
    onSuccess: (data) => {
      // A later change is already shown; its own answer comes next.
      if (qc.isMutating({ mutationKey: key }) <= 1) qc.setQueryData(key, data);
    },
    onError: () => qc.invalidateQueries({ queryKey: key }),
  });
  const set = (body: SetProjectWorkspaceRequest) => {
    if ('workspace' in body) {
      qc.setQueryData<ProjectWorkspace>(key, { workspace: body.workspace, layoutId: null });
    }
    mutation.mutate(body);
  };
  return { set, isPending: mutation.isPending, error: mutation.error };
}

export function useWorkspaceLayouts() {
  return useQuery({
    queryKey: workspaceKeys.layouts,
    queryFn: async () =>
      (
        await apiRequest('/api/v1/workspace-layouts', {
          schema: listWorkspaceLayoutsResponseSchema,
        })
      ).layouts,
  });
}

export function useSaveWorkspaceLayout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: SaveWorkspaceLayoutRequest) =>
      (
        await apiRequest('/api/v1/workspace-layouts', {
          method: 'POST',
          body,
          schema: workspaceLayoutResponseSchema,
        })
      ).layout,
    onSuccess: () => qc.invalidateQueries({ queryKey: workspaceKeys.layouts }),
  });
}

export function useDeleteWorkspaceLayout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/workspace-layouts/${id}`, { method: 'DELETE' }),
    // Projects that used it keep their arrangement but no longer name the layout.
    onSuccess: () => qc.invalidateQueries({ queryKey: ['workspace'] }),
  });
}

/** The project's latest agent runs; under ['runs'] so live updates refresh them. */
export function useProjectRuns(projectId: string) {
  return useQuery({
    queryKey: ['runs', 'project', projectId],
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/runs?projectId=${projectId}&limit=6`, {
          schema: listRunsResponseSchema,
        })
      ).runs,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'running') ? 2000 : 30_000),
  });
}

/** The project's latest research; under ['research', 'list'] like the Research page. */
export function useProjectResearch(projectId: string) {
  return useQuery({
    queryKey: ['research', 'list', projectId],
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/research?projectId=${projectId}&limit=6`, {
          schema: listResearchResponseSchema,
        })
      ).research,
    refetchInterval: (q) => (q.state.data?.some((r) => r.run.status === 'running') ? 2000 : 30_000),
  });
}
