import {
  agentMonitorSchema,
  briefingSchema,
  type DailyBriefing,
  dailyBriefingResponseSchema,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

/** The briefing and agent monitoring (M59); live updates refetch them, polling is the fallback. */
export const briefingKeys = { briefing: ['briefing'] as const, monitor: ['monitor'] as const };

export function useBriefing() {
  return useQuery({
    queryKey: briefingKeys.briefing,
    queryFn: async () =>
      (
        await apiRequest('/api/v1/briefing', {
          schema: z.object({ briefing: briefingSchema }),
        })
      ).briefing,
    refetchInterval: 60_000,
  });
}

/** The owner has read the briefing: the next one starts now. */
export function useMarkBriefingSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest('/api/v1/briefing/seen', {
        method: 'POST',
        schema: z.object({ seenAt: z.string() }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: briefingKeys.briefing }),
  });
}

export function useMonitor() {
  return useQuery({
    queryKey: briefingKeys.monitor,
    queryFn: async () =>
      (await apiRequest('/api/v1/monitor', { schema: z.object({ monitor: agentMonitorSchema }) }))
        .monitor,
    refetchInterval: 15_000,
  });
}

/** The daily briefing (M64): its time, time zone and whether voice says it. */
export function useDailyBriefing() {
  return useQuery({
    queryKey: ['briefing', 'daily'],
    queryFn: async () =>
      (await apiRequest('/api/v1/briefing/daily', { schema: dailyBriefingResponseSchema })).daily,
  });
}

export function useUpdateDailyBriefing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<DailyBriefing>) =>
      apiRequest('/api/v1/briefing/daily', {
        method: 'PATCH',
        body,
        schema: dailyBriefingResponseSchema,
      }),
    onSuccess: (res) => qc.setQueryData(['briefing', 'daily'], res.daily),
  });
}
