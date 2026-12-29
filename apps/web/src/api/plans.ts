import {
  type CreatePlanRequest,
  listPlansResponseSchema,
  type PlanDetail,
  planDetailResponseSchema,
  planResponseSchema,
  type UpdatePlanStepsRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { agentKeys } from './agents.js';
import { apiRequest } from './client.js';

export const planKeys = {
  plans: ['plans'] as const,
  plan: (id: string) => ['plans', id] as const,
};

const ACTIVE = ['planning', 'running'];

/** All plans, newest first; polled while one is being drafted or running. */
export function usePlans() {
  return useQuery({
    queryKey: planKeys.plans,
    queryFn: async () =>
      (await apiRequest('/api/v1/plans', { schema: listPlansResponseSchema })).plans,
    refetchInterval: (q) => (q.state.data?.some((p) => ACTIVE.includes(p.status)) ? 2000 : 15_000),
  });
}

/** One plan with its steps; polled while it is being drafted or running. */
export function usePlan(id: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: planKeys.plan(id),
    queryFn: async () => {
      const detail = await apiRequest(`/api/v1/plans/${id}`, { schema: planDetailResponseSchema });
      // Steps start and end runs: keep the run list in step.
      if (detail.plan.status === 'running') void qc.invalidateQueries({ queryKey: agentKeys.runs });
      return detail;
    },
    refetchInterval: (q) => (ACTIVE.includes(q.state.data?.plan.status ?? '') ? 1000 : false),
  });
}

export function useCreatePlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreatePlanRequest) =>
      (await apiRequest('/api/v1/plans', { method: 'POST', body, schema: planResponseSchema }))
        .plan,
    onSuccess: () => qc.invalidateQueries({ queryKey: planKeys.plans }),
  });
}

/** Changes on a plan: the detail comes back and replaces what is shown. */
function usePlanAction<T>(request: (id: string, body: T) => Promise<PlanDetail>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: T }) => request(id, body),
    onSuccess: (detail) => {
      qc.setQueryData(planKeys.plan(detail.plan.id), detail);
      void qc.invalidateQueries({ queryKey: planKeys.plans, exact: true });
      void qc.invalidateQueries({ queryKey: agentKeys.runs });
    },
  });
}

export const useUpdatePlanSteps = () =>
  usePlanAction((id, body: UpdatePlanStepsRequest) =>
    apiRequest(`/api/v1/plans/${id}/steps`, {
      method: 'PUT',
      body,
      schema: planDetailResponseSchema,
    }),
  );

const post = (action: 'approve' | 'cancel') => (id: string) =>
  apiRequest(`/api/v1/plans/${id}/${action}`, { method: 'POST', schema: planDetailResponseSchema });

export const useApprovePlan = () => usePlanAction(post('approve'));
/** Gives a step that has not started to another agent (M55). */
export const useReassignStep = () =>
  usePlanAction((id, body: { stepId: string; agentId: string }) =>
    apiRequest(`/api/v1/plans/${id}/steps/${body.stepId}/agent`, {
      method: 'PUT',
      body: { agentId: body.agentId },
      schema: planDetailResponseSchema,
    }),
  );
export const useCancelPlan = () => usePlanAction(post('cancel'));
