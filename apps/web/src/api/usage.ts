import {
  budgetResponseSchema,
  type SetBudgetRequest,
  usageSummaryResponseSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

export const usageKeys = { all: ['usage'] as const };

/** Month-to-date spend and budgets. */
export function useUsage() {
  return useQuery({
    queryKey: usageKeys.all,
    queryFn: async () =>
      (await apiRequest('/api/v1/usage', { schema: usageSummaryResponseSchema })).usage,
  });
}

const budgetPath = (projectId: string | null) =>
  projectId ? `/api/v1/budgets/projects/${projectId}` : '/api/v1/budgets/global';

export function useSetBudget(projectId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: SetBudgetRequest) =>
      (
        await apiRequest(budgetPath(projectId), {
          method: 'PUT',
          body,
          schema: budgetResponseSchema,
        })
      ).budget,
    onSuccess: () => qc.invalidateQueries({ queryKey: usageKeys.all }),
  });
}

export function useRemoveBudget(projectId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest(budgetPath(projectId), { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: usageKeys.all }),
  });
}
