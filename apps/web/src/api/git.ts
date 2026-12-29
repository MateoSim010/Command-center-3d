import {
  type ApproveRequest,
  type Approval,
  approvalResponseSchema,
  type GitCommitParams,
  gitCommitDetailSchema,
  gitDiffSchema,
  gitLogSchema,
  type GitPushParams,
  gitStatusSchema,
  type GitSwitchParams,
  type ListApprovalsQuery,
  listApprovalsResponseSchema,
  repositoryTasksResponseSchema,
} from '@acc/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

export const gitKeys = {
  repo: (id: string) => ['git', id] as const,
  status: (id: string) => ['git', id, 'status'] as const,
  log: (id: string, limit: number) => ['git', id, 'log', limit] as const,
  commit: (id: string, commit: string) => ['git', id, 'commit', commit] as const,
  diff: (id: string, file: string, commit: string | null) =>
    ['git', id, 'diff', file, commit] as const,
  tasks: (id: string) => ['git', id, 'tasks'] as const,
  approvals: ['approvals'] as const,
};

const base = (id: string) => `/api/v1/resources/${id}`;

export function useGitStatus(id: string) {
  return useQuery({
    queryKey: gitKeys.status(id),
    queryFn: async () =>
      (
        await apiRequest(`${base(id)}/git/status`, {
          schema: z.object({ status: gitStatusSchema }),
        })
      ).status,
    retry: false,
  });
}

export function useGitLog(id: string, limit: number) {
  return useQuery({
    queryKey: gitKeys.log(id, limit),
    queryFn: () => apiRequest(`${base(id)}/git/log?limit=${limit}`, { schema: gitLogSchema }),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useGitCommit(id: string, commit: string | null) {
  return useQuery({
    queryKey: gitKeys.commit(id, commit ?? ''),
    queryFn: async () =>
      (
        await apiRequest(`${base(id)}/git/commits/${commit ?? ''}`, {
          schema: z.object({ commit: gitCommitDetailSchema }),
        })
      ).commit,
    enabled: commit !== null,
    retry: false,
  });
}

export function useGitDiff(id: string, file: string | null, commit: string | null) {
  return useQuery({
    queryKey: gitKeys.diff(id, file ?? '', commit),
    queryFn: async () =>
      (
        await apiRequest(
          `${base(id)}/git/diff?${new URLSearchParams({ file: file ?? '', ...(commit && { commit }) }).toString()}`,
          { schema: z.object({ diff: gitDiffSchema }) },
        )
      ).diff,
    enabled: file !== null,
    retry: false,
  });
}

export function useRepositoryTasks(id: string) {
  return useQuery({
    queryKey: gitKeys.tasks(id),
    queryFn: () => apiRequest(`${base(id)}/tasks`, { schema: repositoryTasksResponseSchema }),
  });
}

/** Approvals; polled faster while one is running so results appear without a reload. */
export function useApprovals(query: ListApprovalsQuery = {}) {
  const params = new URLSearchParams(
    Object.entries(query).map(([k, v]) => [k, String(v)] as [string, string]),
  );
  return useQuery({
    queryKey: [...gitKeys.approvals, query],
    queryFn: async () =>
      (
        await apiRequest(`/api/v1/approvals?${params.toString()}`, {
          schema: listApprovalsResponseSchema,
        })
      ).approvals,
    refetchInterval: (q) => (q.state.data?.some((a) => a.status === 'running') ? 1000 : 10_000),
  });
}

/** One approval, e.g. a run's merge; polled while its risk may still change. */
export function useApproval(id: string | null) {
  return useQuery({
    queryKey: [...gitKeys.approvals, 'one', id],
    enabled: id !== null,
    queryFn: async () =>
      (await apiRequest(`/api/v1/approvals/${id}`, { schema: approvalResponseSchema })).approval,
    refetchInterval: (q) =>
      q.state.data?.status === 'pending' || q.state.data?.status === 'running' ? 3000 : false,
  });
}

type Request =
  | { kind: 'commit'; body: GitCommitParams }
  | { kind: 'switch'; body: GitSwitchParams }
  | { kind: 'pull' }
  | { kind: 'push'; body: GitPushParams }
  | { kind: 'task'; name: string };

/** Asks for a change on the computer. It only creates a pending approval. */
export function useRequestOperation(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (req: Request): Promise<Approval> => {
      const url =
        req.kind === 'task'
          ? `${base(id)}/tasks/${encodeURIComponent(req.name)}/run`
          : `${base(id)}/git/${req.kind}`;
      return (
        await apiRequest(url, {
          method: 'POST',
          ...('body' in req ? { body: req.body } : {}),
          schema: approvalResponseSchema,
        })
      ).approval;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: gitKeys.approvals }),
  });
}

export function useDecideApproval() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      action,
      body,
    }: {
      id: string;
      action: 'approve' | 'reject' | 'cancel';
      /** Approving high and critical risk needs a confirmation (M15). */
      body?: ApproveRequest;
    }) =>
      (
        await apiRequest(`/api/v1/approvals/${id}/${action}`, {
          method: 'POST',
          ...(body && { body }),
          schema: approvalResponseSchema,
        })
      ).approval,
    onSettled: (approval) => {
      void qc.invalidateQueries({ queryKey: gitKeys.approvals });
      // A Git change alters status and history.
      if (approval?.resourceId)
        void qc.invalidateQueries({ queryKey: gitKeys.repo(approval.resourceId) });
    },
  });
}
