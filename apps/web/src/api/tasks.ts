import {
  type CreateTaskRequest,
  type CreateTaskScheduleRequest,
  listTaskSchedulesResponseSchema,
  type RetryTaskRequest,
  taskScheduleResponseSchema,
  type UpdateTaskScheduleRequest,
  listTasksResponseSchema,
  type TaskDetail,
  taskDetailResponseSchema,
  taskIsDone,
  taskResponseSchema,
  type UpdateTaskRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';
import { planKeys } from './plans.js';

export const taskKeys = {
  tasks: ['tasks'] as const,
  task: (id: string) => ['tasks', id] as const,
  schedules: ['task-schedules'] as const,
};

/** Tasks, open ones first (M54); live updates refetch them, polling is the fallback. */
export function useTasks() {
  return useQuery({
    queryKey: taskKeys.tasks,
    queryFn: async () =>
      (await apiRequest('/api/v1/tasks?limit=30', { schema: listTasksResponseSchema })).tasks,
    refetchInterval: (q) => (q.state.data?.some((t) => !taskIsDone(t.status)) ? 5000 : 30_000),
  });
}

export function useTask(id: string) {
  return useQuery({
    queryKey: taskKeys.task(id),
    queryFn: () => apiRequest(`/api/v1/tasks/${id}`, { schema: taskDetailResponseSchema }),
    refetchInterval: (q) => (q.state.data && !taskIsDone(q.state.data.task.status) ? 3000 : false),
  });
}

function useTaskAction<T>(request: (id: string, body: T) => Promise<TaskDetail>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: T }) => request(id, body),
    onSuccess: (detail) => {
      qc.setQueryData(taskKeys.task(detail.task.id), detail);
      void qc.invalidateQueries({ queryKey: taskKeys.tasks, exact: true });
      void qc.invalidateQueries({ queryKey: planKeys.plans });
    },
  });
}

export const useUpdateTask = () =>
  useTaskAction((id, body: UpdateTaskRequest) =>
    apiRequest(`/api/v1/tasks/${id}`, { method: 'PATCH', body, schema: taskDetailResponseSchema }),
  );

/** Starts a failed or cancelled task again, as a new task (M55). */
export function useRetryTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: RetryTaskRequest }) =>
      (
        await apiRequest(`/api/v1/tasks/${id}/retry`, {
          method: 'POST',
          body,
          schema: taskResponseSchema,
        })
      ).task,
    onSuccess: () => qc.invalidateQueries({ queryKey: taskKeys.tasks }),
  });
}

export const useCancelTask = () =>
  useTaskAction((id) =>
    apiRequest(`/api/v1/tasks/${id}/cancel`, { method: 'POST', schema: taskDetailResponseSchema }),
  );

/** New work (M56): one agent, queued for a free slot, or a plan by the orchestrator. */
export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateTaskRequest) =>
      (await apiRequest('/api/v1/tasks', { method: 'POST', body, schema: taskResponseSchema }))
        .task,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskKeys.tasks });
      void qc.invalidateQueries({ queryKey: planKeys.plans });
    },
  });
}

/** Work that comes back (M56). */
export function useTaskSchedules() {
  return useQuery({
    queryKey: taskKeys.schedules,
    queryFn: async () =>
      (await apiRequest('/api/v1/task-schedules', { schema: listTaskSchedulesResponseSchema }))
        .schedules,
  });
}

export function useCreateTaskSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateTaskScheduleRequest) =>
      (
        await apiRequest('/api/v1/task-schedules', {
          method: 'POST',
          body,
          schema: taskScheduleResponseSchema,
        })
      ).schedule,
    onSuccess: () => qc.invalidateQueries({ queryKey: taskKeys.schedules }),
  });
}

export function useUpdateTaskSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: UpdateTaskScheduleRequest }) =>
      (
        await apiRequest(`/api/v1/task-schedules/${id}`, {
          method: 'PATCH',
          body,
          schema: taskScheduleResponseSchema,
        })
      ).schedule,
    onSuccess: () => qc.invalidateQueries({ queryKey: taskKeys.schedules }),
  });
}

export function useDeleteTaskSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(`/api/v1/task-schedules/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: taskKeys.schedules }),
  });
}
