import {
  type CreateResourceRequest,
  documentResponseSchema,
  listResourcesResponseSchema,
  resourceSchema,
  searchResponseSchema,
  type SemanticSearch,
  semanticSearchResponseSchema,
  syncResponseSchema,
} from '@acc/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

export const knowledgeKeys = {
  resources: (projectId: string) => ['resources', projectId] as const,
  documents: (resourceId: string) => ['resources', 'documents', resourceId] as const,
  document: (resourceId: string, path: string) =>
    ['resources', 'document', resourceId, path] as const,
  search: (q: string, projectId: string | null) => ['knowledge', 'search', q, projectId] as const,
};

export function useResources(projectId: string) {
  return useQuery({
    enabled: projectId !== '',
    queryKey: knowledgeKeys.resources(projectId),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/projects/${projectId}/resources`, {
          schema: listResourcesResponseSchema,
        })
      ).resources,
  });
}

export function useCreateResource(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateResourceRequest) =>
      (
        await apiRequest(`/api/v1/projects/${projectId}/resources`, {
          method: 'POST',
          body,
          schema: z.object({ resource: resourceSchema }),
        })
      ).resource,
    onSuccess: () => qc.invalidateQueries({ queryKey: knowledgeKeys.resources(projectId) }),
  });
}

export function useRemoveResource(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/resources/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: knowledgeKeys.resources(projectId) });
      void qc.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });
}

export function useSyncResource(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/api/v1/resources/${id}/sync`, { method: 'POST', schema: syncResponseSchema }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: knowledgeKeys.resources(projectId) });
      void qc.invalidateQueries({ queryKey: ['knowledge'] });
      void qc.invalidateQueries({ queryKey: ['resources', 'document'] });
    },
  });
}

/** Full-text search; `projectId` null searches all projects (an explicit choice). */
export function useKnowledgeSearch(q: string, projectId: string | null) {
  return useQuery({
    queryKey: knowledgeKeys.search(q, projectId),
    queryFn: async () =>
      (
        await apiRequest(
          `/api/v1/knowledge/search?${new URLSearchParams({ q, ...(projectId && { projectId }) }).toString()}`,
          { schema: searchResponseSchema },
        )
      ).results,
    enabled: q.trim().length > 0,
    placeholderData: keepPreviousData,
  });
}

export function useDocument(resourceId: string, path: string) {
  return useQuery({
    queryKey: knowledgeKeys.document(resourceId, path),
    queryFn: async () =>
      (
        await apiRequest(
          `/api/v1/resources/${resourceId}/document?${new URLSearchParams({ path }).toString()}`,
          { schema: documentResponseSchema },
        )
      ).document,
    enabled: path.length > 0,
    retry: false,
  });
}

const semanticKey = ['knowledge', 'semantic'] as const;

/** Meaning-based search status; polled while sections are being read or a model is missing. */
export function useSemanticSearch() {
  return useQuery({
    queryKey: semanticKey,
    queryFn: async () =>
      (await apiRequest('/api/v1/knowledge/semantic', { schema: semanticSearchResponseSchema }))
        .semanticSearch,
    refetchInterval: (q) =>
      q.state.data?.state === 'indexing' || q.state.data?.state === 'not_installed' ? 1500 : false,
  });
}

export function useSemanticActions() {
  const qc = useQueryClient();
  const onSuccess = (s: SemanticSearch) => qc.setQueryData(semanticKey, s);
  return {
    setModel: useMutation({
      mutationFn: async (model: string | null) =>
        (
          await apiRequest('/api/v1/knowledge/semantic', {
            method: 'PUT',
            body: { model },
            schema: semanticSearchResponseSchema,
          })
        ).semanticSearch,
      onSuccess,
    }),
    retry: useMutation({
      mutationFn: async () =>
        (
          await apiRequest('/api/v1/knowledge/semantic/retry', {
            method: 'POST',
            schema: semanticSearchResponseSchema,
          })
        ).semanticSearch,
      onSuccess,
    }),
  };
}
