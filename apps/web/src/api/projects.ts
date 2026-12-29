import {
  type CreateProjectRequest,
  listProjectsResponseSchema,
  projectResponseSchema,
  type UpdateProjectRequest,
  workstreamResponseSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

export const projectKeys = {
  all: ['projects'] as const,
  list: (archived: boolean) => ['projects', 'list', { archived }] as const,
  detail: (id: string) => ['projects', 'detail', id] as const,
};

export function useProjects(archived = false) {
  return useQuery({
    queryKey: projectKeys.list(archived),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/projects?archived=${archived}`, {
          schema: listProjectsResponseSchema,
        })
      ).projects,
  });
}

/** Loads a project with its workstreams. An empty id (inbox) disables the query. */
export function useProject(id: string) {
  return useQuery({
    enabled: id !== '',
    queryKey: projectKeys.detail(id),
    queryFn: async () =>
      (await apiRequest(`/api/v1/projects/${id}`, { schema: projectResponseSchema })).project,
  });
}

export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateProjectRequest) =>
      (
        await apiRequest('/api/v1/projects', {
          method: 'POST',
          body,
          schema: projectResponseSchema,
        })
      ).project,
    onSuccess: () => qc.invalidateQueries({ queryKey: projectKeys.all }),
  });
}

export function useUpdateProject(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: UpdateProjectRequest) =>
      (
        await apiRequest(`/api/v1/projects/${id}`, {
          method: 'PATCH',
          body,
          schema: projectResponseSchema,
        })
      ).project,
    onSuccess: (project) => {
      qc.setQueryData(projectKeys.detail(id), project);
      void qc.invalidateQueries({ queryKey: projectKeys.all });
    },
  });
}

export function useCreateWorkstream(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) =>
      (
        await apiRequest(`/api/v1/projects/${projectId}/workstreams`, {
          method: 'POST',
          body: { name },
          schema: workstreamResponseSchema,
        })
      ).workstream,
    onSuccess: () => qc.invalidateQueries({ queryKey: projectKeys.detail(projectId) }),
  });
}
