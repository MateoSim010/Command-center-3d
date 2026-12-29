import {
  type EditResultRequest,
  listResultsResponseSchema,
  type ResultDetail,
  resultResponseSchema,
  type SaveResultRequest,
  type UpdateResultRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError, apiRequest } from './client.js';

/** Result workspace (M45). */
export const resultKeys = {
  all: ['results'] as const,
  list: (q: { projectId?: string; kind?: string }) => ['results', 'list', q] as const,
  detail: (id: string) => ['results', id] as const,
};

export function useResults(q: { projectId?: string; kind?: string } = {}) {
  const params = new URLSearchParams(
    Object.entries(q).filter((e): e is [string, string] => !!e[1]),
  ).toString();
  return useQuery({
    queryKey: resultKeys.list(q),
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/results${params ? `?${params}` : ''}`, {
          schema: listResultsResponseSchema,
        })
      ).results,
  });
}

export function useResult(id: string) {
  return useQuery({
    queryKey: resultKeys.detail(id),
    queryFn: async () =>
      (await apiRequest(`/api/v1/results/${id}`, { schema: resultResponseSchema })).result,
  });
}

function useResultMutation<T>(fn: (body: T) => Promise<{ result: ResultDetail }>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: T) => (await fn(body)).result,
    onSuccess: (result) => {
      qc.setQueryData(resultKeys.detail(result.id), result);
      void qc.invalidateQueries({ queryKey: resultKeys.all });
    },
  });
}

export const useSaveResult = () =>
  useResultMutation((body: SaveResultRequest) =>
    apiRequest('/api/v1/results', { method: 'POST', body, schema: resultResponseSchema }),
  );

export const useEditResult = (id: string) =>
  useResultMutation((body: EditResultRequest) =>
    apiRequest(`/api/v1/results/${id}/versions`, {
      method: 'POST',
      body,
      schema: resultResponseSchema,
    }),
  );

export const useUpdateResult = (id: string) =>
  useResultMutation((body: UpdateResultRequest) =>
    apiRequest(`/api/v1/results/${id}`, { method: 'PATCH', body, schema: resultResponseSchema }),
  );

export const useApproveResult = (id: string) =>
  useResultMutation(({ version, approved }: { version: number; approved: boolean }) =>
    apiRequest(`/api/v1/results/${id}/versions/${version}/approval`, {
      method: approved ? 'PUT' : 'DELETE',
      schema: resultResponseSchema,
    }),
  );

export function useDeleteResult() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/results/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: resultKeys.all }),
  });
}

export const contentUrl = (id: string, version: number) =>
  `/api/v1/results/${id}/versions/${version}/content`;

/** A version's bytes for a preview, and whether the file changed since it was saved. */
export async function fetchResultContent(id: string, version: number) {
  const res = await fetch(`${contentUrl(id, version)}?preview=1`, { credentials: 'same-origin' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: { code: string; message: string };
    } | null;
    throw new ApiRequestError(
      res.status,
      body?.error?.code ?? 'http_error',
      body?.error?.message ?? `Request failed (${res.status})`,
    );
  }
  return { bytes: await res.arrayBuffer(), changed: res.headers.get('x-acc-changed') === '1' };
}
